import {createPacketGenerator,FountainDecoder} from "./fountain.js";
import {drawPacket} from "./encoder.js";

const $ = id => document.getElementById(id);
const MAX_TRANSFER_BYTES = 262144;
const CAMERA_WIDTH = 480;
const CAMERA_HEIGHT = 360;
let file = null;
let stream = null;
let worker = null;
let raf = 0;
let timer = 0;
let wake = null;
let packetSource = null;
let decoder = new FountainDecoder();
let scanCount = 0;
let lastRateUpdate = performance.now();
let finished = false;
let lastStatusAt = 0;
let scanMode = "ofsw";
let qrPaused = false;

document.querySelectorAll(".tab").forEach(button => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(item => item.classList.toggle("active", item === button));
    $("sendPanel").classList.toggle("hidden", button.dataset.tab !== "send");
    $("receivePanel").classList.toggle("hidden", button.dataset.tab !== "receive");
  });
});

$("fileInput").addEventListener("change", event => {
  file = event.target.files[0] || null;
  $("fileName").textContent = file
    ? file.name + " · " + Math.ceil(file.size / 1024) + " KB"
    : "No file selected · 256 KB total transfer limit";
});
$("fps").addEventListener("input", event => {
  $("fpsValue").textContent = event.target.value;
});

async function holdAwake() {
  try {
    if ("wakeLock" in navigator) wake = await navigator.wakeLock.request("screen");
  } catch {}
}
async function releaseWake() {
  try { await wake?.release(); } catch {}
  wake = null;
}
function setReceiveStatus(message) {
  $("receiveStatus").textContent = message;
}
function setProgress() {
  $("packetCount").textContent = decoder.seen.size;
  $("progress").textContent = decoder.progress + "%";
  $("progressBar").style.width = decoder.progress + "%";
}

$("startSend").addEventListener("click", async () => {
  $("startSend").disabled = true;
  try {
    let bytes;
    let name = "message.txt";
    let mime = "text/plain";
    if (file) {
      bytes = new Uint8Array(await file.arrayBuffer());
      name = file.name;
      mime = file.type || "application/octet-stream";
    } else {
      const message = $("message").value;
      if (!message) {
        alert("Enter a message or choose a file.");
        return;
      }
      bytes = new TextEncoder().encode(message);
    }

    const metadata = new TextEncoder().encode(JSON.stringify({name, mime}));
    const payload = new Uint8Array(2 + metadata.length + bytes.length);
    if (payload.length > MAX_TRANSFER_BYTES) {
      alert("The complete transfer, including file information, must be 256 KB or smaller.");
      return;
    }
    payload[0] = metadata.length >> 8;
    payload[1] = metadata.length & 255;
    payload.set(metadata, 2);
    payload.set(bytes, 2 + metadata.length);

    packetSource = createPacketGenerator(payload);
    $("senderView").classList.remove("hidden");
    $("startSend").classList.add("hidden");
    await holdAwake();

    const canvas = $("barcode");
    const draw = () => {
      if (!packetSource) return;
      drawPacket(canvas, packetSource.next());
      $("sendInfo").textContent = "Packet " + packetSource.sent + " · " +
        packetSource.count + " source blocks · " + $("fps").value + " FPS";
      timer = setTimeout(draw, 1000 / Number($("fps").value));
    };
    draw();
  } catch (error) {
    alert("Could not prepare the transfer: " + error.message);
  } finally {
    $("startSend").disabled = false;
  }
});
$("stopSend").addEventListener("click", () => {
  clearTimeout(timer);
  packetSource = null;
  $("senderView").classList.add("hidden");
  $("startSend").classList.remove("hidden");
  releaseWake();
});

async function startCamera(mode = "ofsw") {
  scanMode = mode;
  qrPaused = false;
  const startButton = mode === "qr" ? $("startQrCamera") : $("startCamera");
  startButton.disabled = true;
  setReceiveStatus("Requesting camera access…");
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: {ideal: "environment"},
        width: {ideal: 1280},
        height: {ideal: 960},
        aspectRatio: {ideal: 4 / 3}
      }
    });
    const video = $("camera");
    video.srcObject = stream;
    await video.play();
    decoder = new FountainDecoder();
    finished = false;
    scanCount = 0;
    lastRateUpdate = performance.now();
    lastStatusAt = 0;
    $("result").classList.add("hidden");
    $("qrResult").classList.add("hidden");
    $("refreshScan").classList.add("hidden");
    $("copyText").classList.add("hidden");
    $("downloadFile").classList.add("hidden");
    $("packetCount").textContent = "0";
    $("progress").textContent = "0%";
    $("progressBar").style.width = "0%";
    $("startCamera").classList.toggle("hidden", mode === "ofsw");
    $("startQrCamera").classList.toggle("hidden", mode === "qr");
    $("stopCamera").classList.remove("hidden");
    document.querySelector(".metrics").classList.toggle("hidden", mode === "qr");
    document.querySelector(".progress").classList.toggle("hidden", mode === "qr");
    document.querySelector(".aim-label").textContent = mode === "qr"
      ? "FIT THE QR CODE INSIDE THIS GUIDE"
      : "FIT THE ENTIRE SQUARE BARCODE INSIDE THIS GUIDE";
    if (mode === "qr") {
      setReceiveStatus("Normal QR mode active. Hold a standard QR code inside the camera view.");
      startQrScan();
    } else {
      setReceiveStatus("OFSW mode active. Center the full optical barcode inside the square guide.");
      startScan();
    }
  } catch (error) {
    setReceiveStatus("Camera unavailable: " + error.message + ". Check camera permission and use the HTTPS site.");
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
  } finally {
    startButton.disabled = false;
  }
}
$("startCamera").addEventListener("click", () => startCamera("ofsw"));
$("startQrCamera").addEventListener("click", () => startCamera("qr"));

function drawVideoAsPreview(video, context, canvas) {
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (!sourceWidth || !sourceHeight) return false;

  const targetRatio = CAMERA_WIDTH / CAMERA_HEIGHT;
  const sourceRatio = sourceWidth / sourceHeight;
  let sx = 0;
  let sy = 0;
  let sw = sourceWidth;
  let sh = sourceHeight;
  if (sourceRatio > targetRatio) {
    sw = sourceHeight * targetRatio;
    sx = (sourceWidth - sw) / 2;
  } else if (sourceRatio < targetRatio) {
    sh = sourceWidth / targetRatio;
    sy = (sourceHeight - sh) / 2;
  }
  context.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return true;
}

function startQrScan() {
  worker?.terminate();
  worker = null;
  const video = $("camera");
  const canvas = document.createElement("canvas");
  canvas.width = CAMERA_WIDTH;
  canvas.height = CAMERA_HEIGHT;
  const context = canvas.getContext("2d", {willReadFrequently: true});

  if (typeof window.jsQR !== "function") {
    setReceiveStatus("The QR decoder library did not load. Check your internet connection and refresh the page.");
    return;
  }

  const scan = () => {
    if (!stream || qrPaused || scanMode !== "qr") return;
    if (video.readyState >= 2 && drawVideoAsPreview(video, context, canvas)) {
      try {
        const frame = context.getImageData(0, 0, canvas.width, canvas.height);
        const code = window.jsQR(frame.data, frame.width, frame.height, {inversionAttempts: "attemptBoth"});
        if (code && code.data) {
          qrPaused = true;
          cancelAnimationFrame(raf);
          $("qrText").textContent = code.data;
          $("qrResult").classList.remove("hidden");
          $("refreshScan").classList.remove("hidden");
          setReceiveStatus("QR code read successfully. Press Refresh scanner to read another code.");
          if (navigator.vibrate) navigator.vibrate(80);
          return;
        }
      } catch (error) {
        setReceiveStatus("QR scan error: " + error.message);
      }
    }
    raf = requestAnimationFrame(scan);
  };
  scan();
}

function startScan() {
  worker?.terminate();
  worker = new Worker("./decoder.js", {type: "module"});
  worker.onerror = event => {
    cancelAnimationFrame(raf);
    workerBusy = false;
    setReceiveStatus("Decoder worker error: " + (event.message || "unknown error") + ". Stop and restart the camera to try again.");
    worker?.terminate();
    worker = null;
  };
  worker.onmessage = event => {
    scanCount++;
    const now = performance.now();
    if (now - lastRateUpdate >= 1000) {
      $("scanRate").textContent = Math.round(scanCount * 1000 / (now - lastRateUpdate)) + " fps";
      scanCount = 0;
      lastRateUpdate = now;
    }

    const result = event.data || {};
    if (result.packet) {
      try {
        const output = decoder.add(result.packet);
        setProgress();
        if (output && !finished) finish(output);
        else if (!finished) setReceiveStatus("Barcode detected. Receiving packets… " + decoder.progress + "% recovered.");
      } catch (error) {
        setReceiveStatus("Packet processing error: " + error.message);
      }
    } else if (!finished && now - lastStatusAt > 800) {
      lastStatusAt = now;
      if (result.status === "bad-calibration") {
        setReceiveStatus("Barcode colors are not clear enough. Increase screen brightness, reduce glare, and hold steady.");
      } else if (result.status === "bad-header") {
        setReceiveStatus("Barcode pattern found, but its packet header is unreadable. Center the full barcode and improve focus.");
      } else {
        setReceiveStatus("No barcode detected yet. Fit the entire square barcode inside the guide and keep both screens parallel.");
      }
    }
  };

  const video = $("camera");
  const canvas = document.createElement("canvas");
  canvas.width = CAMERA_WIDTH;
  canvas.height = CAMERA_HEIGHT;
  const context = canvas.getContext("2d", {willReadFrequently: true});
  let workerBusy = false;

  const scan = () => {
    if (!stream || finished) return;
    if (!workerBusy && video.readyState >= 2 && drawVideoAsPreview(video, context, canvas)) {
      try {
        const frame = context.getImageData(0, 0, canvas.width, canvas.height);
        workerBusy = true;
        worker.postMessage({pixels: frame.data.buffer, width: canvas.width, height: canvas.height}, [frame.data.buffer]);
      } catch {
        workerBusy = false;
      }
    }
    raf = requestAnimationFrame(scan);
  };

  const originalOnMessage = worker.onmessage;
  worker.onmessage = event => {
    workerBusy = false;
    originalOnMessage(event);
  };
  scan();
}

function finish(bytes) {
  finished = true;
  cancelAnimationFrame(raf);
  worker?.terminate();
  worker = null;

  if (bytes.length < 2) {
    setReceiveStatus("Transfer data was incomplete. Restart the scan and try again.");
    return;
  }
  const metadataLength = (bytes[0] << 8) | bytes[1];
  if (!metadataLength || metadataLength > bytes.length - 2) {
    setReceiveStatus("Transfer metadata is invalid. Restart the scan.");
    return;
  }

  let metadata;
  try {
    metadata = JSON.parse(new TextDecoder().decode(bytes.slice(2, 2 + metadataLength)));
  } catch {
    setReceiveStatus("Transfer metadata could not be read. Restart the scan.");
    return;
  }
  if (!metadata || typeof metadata.name !== "string" || typeof metadata.mime !== "string") {
    setReceiveStatus("Transfer metadata is incomplete. Restart the scan.");
    return;
  }

  const data = bytes.slice(2 + metadataLength);
  const safeName = metadata.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 180) || "received-file";
  $("result").classList.remove("hidden");
  if (metadata.mime === "text/plain" || safeName.toLowerCase().endsWith(".txt")) {
    $("textResult").textContent = new TextDecoder().decode(data);
    $("copyText").classList.remove("hidden");
  } else {
    $("textResult").textContent = safeName + " · " + data.length + " bytes";
    $("downloadFile").classList.remove("hidden");
    $("downloadFile").onclick = () => {
      const url = URL.createObjectURL(new Blob([data], {type: metadata.mime || "application/octet-stream"}));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = safeName;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    };
  }
  $("refreshScan").classList.remove("hidden");
  setReceiveStatus("All source blocks recovered and CRC32 verified. Press Refresh scanner to receive another file.");
  if (navigator.vibrate) navigator.vibrate([100, 60, 100]);
}

$("copyQr").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("qrText").textContent);
    $("copyQr").textContent = "Copied";
  } catch {
    setReceiveStatus("Clipboard access was unavailable. Select and copy the QR content manually.");
  }
});

$("refreshScan").addEventListener("click", () => {
  cancelAnimationFrame(raf);
  worker?.terminate();
  worker = null;
  decoder = new FountainDecoder();
  finished = false;
  qrPaused = false;
  $("result").classList.add("hidden");
  $("qrResult").classList.add("hidden");
  $("refreshScan").classList.add("hidden");
  $("copyText").classList.add("hidden");
  $("copyText").textContent = "Copy text";
  $("copyQr").textContent = "Copy QR content";
  $("downloadFile").classList.add("hidden");
  $("progress").textContent = "0%";
  $("packetCount").textContent = "0";
  $("progressBar").style.width = "0%";
  if (stream) {
    if (scanMode === "qr") {
      setReceiveStatus("Ready for the next normal QR code.");
      startQrScan();
    } else {
      setReceiveStatus("Ready for the next OFSW transfer. Align the sender barcode.");
      startScan();
    }
  }
});

$("copyText").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("textResult").textContent);
    $("copyText").textContent = "Copied";
  } catch {
    setReceiveStatus("Clipboard access was unavailable. Select and copy the text manually.");
  }
});

$("stopCamera").addEventListener("click", () => {
  cancelAnimationFrame(raf);
  worker?.terminate();
  worker = null;
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  $("camera").srcObject = null;
  $("stopCamera").classList.add("hidden");
  $("startCamera").classList.toggle("hidden", scanMode === "qr");
  $("startQrCamera").classList.toggle("hidden", scanMode !== "qr");
  $("refreshScan").classList.add("hidden");
  document.querySelector(".metrics").classList.remove("hidden");
  document.querySelector(".progress").classList.remove("hidden");
  document.querySelector(".aim-label").textContent = "FIT THE ENTIRE SQUARE BARCODE INSIDE THIS GUIDE";
  $("qrResult").classList.add("hidden");
  decoder = new FountainDecoder();
  finished = false;
  qrPaused = false;
  $("scanRate").textContent = "—";
  setReceiveStatus("Camera stopped. Start the camera to begin a new scan.");
});
