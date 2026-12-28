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

function packetToQrText(packet) {
  const bytes = new Uint8Array(21 + packet.data.length);
  bytes.set([70, 81, 82, 49, 1], 0); // FQR1 + protocol version
  bytes[5] = packet.count >>> 8;
  bytes[6] = packet.count & 255;
  bytes[7] = packet.seed >>> 24;
  bytes[8] = packet.seed >>> 16;
  bytes[9] = packet.seed >>> 8;
  bytes[10] = packet.seed;
  bytes[11] = packet.blockSize >>> 8;
  bytes[12] = packet.blockSize & 255;
  bytes[13] = packet.length >>> 24;
  bytes[14] = packet.length >>> 16;
  bytes[15] = packet.length >>> 8;
  bytes[16] = packet.length;
  bytes[17] = packet.checksum >>> 24;
  bytes[18] = packet.checksum >>> 16;
  bytes[19] = packet.checksum >>> 8;
  bytes[20] = packet.checksum;
  bytes.set(packet.data, 21);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return "OFSW1:" + btoa(binary);
}

function packetFromQrText(text) {
  if (typeof text !== "string" || !text.startsWith("OFSW1:")) return null;
  let binary;
  try { binary = atob(text.slice(6)); } catch { return null; }
  if (binary.length !== 121) return null;
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  if (bytes[0] !== 70 || bytes[1] !== 81 || bytes[2] !== 82 ||
      bytes[3] !== 49 || bytes[4] !== 1) return null;
  const read16 = index => (bytes[index] << 8) | bytes[index + 1];
  const read32 = index => (
    bytes[index] * 0x1000000 + bytes[index + 1] * 0x10000 +
    bytes[index + 2] * 256 + bytes[index + 3]
  ) >>> 0;
  const packet = {
    count: read16(5),
    seed: read32(7),
    blockSize: read16(11),
    length: read32(13),
    checksum: read32(17),
    data: bytes.slice(21)
  };
  if (!packet.count || packet.count > 3000 || packet.blockSize !== 100 ||
      packet.length > MAX_TRANSFER_BYTES ||
      packet.count !== Math.max(1, Math.ceil(packet.length / packet.blockSize))) return null;
  return packet;
}

async function startSending(mode) {
  const buttons = [$("startSend"), $("startFountainSend")];
  buttons.forEach(button => button.disabled = true);
  try {
    if (mode === "fountainQr" && typeof window.QRCode !== "function") {
      throw new Error("The QR generator library did not load. Check your internet connection and reload.");
    }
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
    $("startFountainSend").classList.add("hidden");
    $("barcode").classList.toggle("hidden", mode !== "ofsw");
    $("fountainQrCanvas").classList.toggle("hidden", mode !== "fountainQr");
    $("sendHint").textContent = mode === "fountainQr"
      ? "Keep the QR code fully visible, bright, and steady enough for the receiver camera to read each changing frame."
      : "Keep the screen bright. Hold the receiver camera parallel to this screen and fit the entire square barcode inside its guide.";
    await holdAwake();

    const draw = () => {
      if (!packetSource) return;
      const packet = packetSource.next();
      if (mode === "ofsw") {
        drawPacket($("barcode"), packet);
      } else {
        const target = $("fountainQrCanvas");
        target.replaceChildren();
        new window.QRCode(target, {
          text: packetToQrText(packet),
          width: 640,
          height: 640,
          colorDark: "#000000",
          colorLight: "#ffffff",
          correctLevel: window.QRCode.CorrectLevel.M
        });
      }
      $("sendInfo").textContent = "Fountain packet " + packetSource.sent + " · " +
        packetSource.count + " source blocks · " + $("fps").value + " FPS";
      timer = setTimeout(draw, 1000 / Number($("fps").value));
    };
    draw();
  } catch (error) {
    alert("Could not prepare the transfer: " + error.message);
  } finally {
    buttons.forEach(button => button.disabled = false);
  }
}
$("startSend").addEventListener("click", () => startSending("ofsw"));
$("startFountainSend").addEventListener("click", () => startSending("fountainQr"));
$("stopSend").addEventListener("click", () => {
  clearTimeout(timer);
  packetSource = null;
  $("senderView").classList.add("hidden");
  $("startSend").classList.remove("hidden");
  $("startFountainSend").classList.remove("hidden");
  $("fountainQrCanvas").replaceChildren();
  releaseWake();
});

async function startCamera(mode = "ofsw") {
  scanMode = mode;
  qrPaused = false;
  const startButton = mode === "qr" ? $("startQrCamera")
    : mode === "fountainQr" ? $("startFountainQrCamera") : $("startCamera");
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
    $("startCamera").classList.add("hidden");
    $("startFountainQrCamera").classList.add("hidden");
    $("startQrCamera").classList.add("hidden");
    $("stopCamera").classList.remove("hidden");
    const isSingleQr = mode === "qr";
    const isFountainQr = mode === "fountainQr";
    document.querySelector(".metrics").classList.toggle("hidden", isSingleQr);
    document.querySelector(".progress").classList.toggle("hidden", isSingleQr);
    document.querySelector(".aim-label").textContent = (isSingleQr || isFountainQr)
      ? "FIT THE QR CODE INSIDE THIS GUIDE"
      : "FIT THE ENTIRE SQUARE BARCODE INSIDE THIS GUIDE";
    if (isSingleQr || isFountainQr) {
      setReceiveStatus(isFountainQr
        ? "Fountain QR receiver active. Keep the changing QR code inside the guide; packets will accumulate automatically."
        : "Single QR mode active. Hold one standard QR code inside the camera view.");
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
$("startFountainQrCamera").addEventListener("click", () => startCamera("fountainQr"));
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
  // Keep as much of the camera's native detail as practical for QR decoding.
  // The OFSW colour decoder uses its own smaller, fixed 480×360 sampling frame.
  const nativeCropWidth = video.videoHeight
    ? Math.min(video.videoWidth || 960, video.videoHeight * CAMERA_WIDTH / CAMERA_HEIGHT)
    : 960;
  canvas.width = Math.max(1, Math.min(1280, Math.round(nativeCropWidth)));
  canvas.height = Math.round(canvas.width * CAMERA_HEIGHT / CAMERA_WIDTH);
  const context = canvas.getContext("2d", {willReadFrequently: true});
  const minimumDecodeInterval = 50; // 20 decode attempts/second; sender tops out at 12 FPS.
  let lastDecodeAt = 0;

  if (typeof window.jsQR !== "function") {
    setReceiveStatus("The QR decoder library did not load. Check your internet connection and refresh the page.");
    return;
  }

  const scan = () => {
    if (!stream || qrPaused || (scanMode !== "qr" && scanMode !== "fountainQr") || finished) return;
    const now = performance.now();
    if (now - lastDecodeAt >= minimumDecodeInterval &&
        video.readyState >= 2 && drawVideoAsPreview(video, context, canvas)) {
      lastDecodeAt = now;
      try {
        const frame = context.getImageData(0, 0, canvas.width, canvas.height);
        const code = window.jsQR(frame.data, frame.width, frame.height, {inversionAttempts: "attemptBoth"});
        if (code && code.data) {
          if (scanMode === "fountainQr") {
            const packet = packetFromQrText(code.data);
            if (packet) {
              scanCount++;
              const output = decoder.add(packet);
              setProgress();
              const now = performance.now();
              if (now - lastRateUpdate >= 1000) {
                $("scanRate").textContent = Math.round(scanCount * 1000 / (now - lastRateUpdate)) + " fps";
                scanCount = 0;
                lastRateUpdate = now;
              }
              if (output && !finished) {
                finish(output);
                return;
              }
              if (!finished && now - lastStatusAt > 650) {
                lastStatusAt = now;
                setReceiveStatus("Fountain QR packet received. " + decoder.progress + "% recovered; keep scanning the changing QR frames.");
              }
            }
          } else {
            qrPaused = true;
            cancelAnimationFrame(raf);
            $("qrText").textContent = code.data;
            $("qrResult").classList.remove("hidden");
            $("refreshScan").classList.remove("hidden");
            setReceiveStatus("QR code read successfully. Press Refresh scanner to read another code.");
            if (navigator.vibrate) navigator.vibrate(80);
            return;
          }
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
    } else if (scanMode === "fountainQr") {
      setReceiveStatus("Ready for a new Fountain QR transfer. Keep the changing QR frames in view.");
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
  $("startCamera").classList.remove("hidden");
  $("startFountainQrCamera").classList.remove("hidden");
  $("startQrCamera").classList.remove("hidden");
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
