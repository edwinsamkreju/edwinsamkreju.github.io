import {makePackets,FountainDecoder} from "./fountain.js";
import {drawPacket} from "./encoder.js";
const $=id=>document.getElementById(id);let file=null,stream=null,worker=null,raf=0,timer=0,wake=null,packets=[],index=0,decoder=new FountainDecoder(),lastScan=performance.now(),scans=0;
document.querySelectorAll(".tab").forEach(b=>b.onclick=()=>{document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x===b));$("sendPanel").classList.toggle("hidden",b.dataset.tab!=="send");$("receivePanel").classList.toggle("hidden",b.dataset.tab!=="receive")});
$("fileInput").onchange=e=>{file=e.target.files[0]||null;$("fileName").textContent=file?file.name+" · "+Math.ceil(file.size/1024)+" KB":"No file selected · prototype limit 256 KB"};
$("fps").oninput=e=>$("fpsValue").textContent=e.target.value;
async function holdAwake(){try{if("wakeLock"in navigator)wake=await navigator.wakeLock.request("screen")}catch{}}
async function releaseWake(){try{await wake?.release()}catch{}wake=null}
function asBytes(buf){return new Uint8Array(buf)}
$("startSend").onclick=async()=>{let bytes,name="message.txt",mime="text/plain";if(file){if(file.size>262144){alert("Prototype file limit is 256 KB.");return}bytes=asBytes(await file.arrayBuffer());name=file.name;mime=file.type||"application/octet-stream"}else{const t=$("message").value;if(!t){alert("Enter text or choose a file.");return}bytes=new TextEncoder().encode(t)}const meta=new TextEncoder().encode(JSON.stringify({name,mime}));const payload=new Uint8Array(2+meta.length+bytes.length);payload[0]=meta.length>>8;payload[1]=meta.length;payload.set(meta,2);payload.set(bytes,2+meta.length);packets=makePackets(payload);index=0;$("senderView").classList.remove("hidden");$("startSend").classList.add("hidden");await holdAwake();const canvas=$("barcode");const fps=()=>Number($("fps").value);const draw=()=>{if(!packets.length)return;drawPacket(canvas,packets[index++%packets.length]);$("sendInfo").textContent="Packet "+index+" · "+packets.length+" generated · "+fps()+" FPS";timer=setTimeout(draw,1000/fps())};draw()};
$("stopSend").onclick=()=>{clearTimeout(timer);packets=[];$("senderView").classList.add("hidden");$("startSend").classList.remove("hidden");releaseWake()};
$("startCamera").onclick=async()=>{try{stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:"environment"},width:{ideal:1280},height:{ideal:960},aspectRatio:{ideal:4/3}}});$("camera").srcObject=stream;await $("camera").play();$("startCamera").classList.add("hidden");$("stopCamera").classList.remove("hidden");$("receiveStatus").textContent="Camera active. Fit the entire barcode inside the square guide.";startScan()}catch(e){$("receiveStatus").textContent="Camera unavailable: "+e.message+" · Use HTTPS and allow camera access."}};
function startScan(){
 worker=new Worker("./decoder.js",{type:"module"});
 worker.onmessage=e=>{
  if(!e.data.packet){$("receiveStatus").textContent="Camera is scanning, but no valid OFSW packet is being recognized. Center the full square barcode in the guide.";return}
  const out=decoder.add(e.data.packet);$("packetCount").textContent=decoder.seen.size;$("progress").textContent=decoder.progress+"%";$("progressBar").style.width=decoder.progress+"%";$("receiveStatus").textContent="OFSW packet detected. Reconstructing transfer…";if(out)finish(out);
 };
 const video=$("camera"),c=document.createElement("canvas"),ctx=c.getContext("2d",{willReadFrequently:true});
 const scan=()=>{if(!stream)return;if(video.readyState>=2&&video.videoWidth){c.width=320;c.height=240;ctx.drawImage(video,0,0,c.width,c.height);try{worker.postMessage({image:ctx.getImageData(0,0,c.width,c.height),width:c.width,height:c.height})}catch(e){$("receiveStatus").textContent="Frame processing error: "+e.message}scans++}
  const now=performance.now();if(now-lastScan>1000){$("scanRate").textContent=scans+" fps";scans=0;lastScan=now}raf=requestAnimationFrame(scan)};
 scan();
}
function finish(bytes){cancelAnimationFrame(raf);navigator.vibrate?.([100,60,100]);const metaLen=(bytes[0]<<8)|bytes[1],meta=JSON.parse(new TextDecoder().decode(bytes.slice(2,2+metaLen))),data=bytes.slice(2+metaLen);$("result").classList.remove("hidden");if(meta.mime==="text/plain"||meta.name.endsWith(".txt")){$("textResult").textContent=new TextDecoder().decode(data);$("copyText").classList.remove("hidden")}else{$("textResult").textContent=meta.name+" · "+data.length+" bytes";$("downloadFile").classList.remove("hidden");$("downloadFile").onclick=()=>{const url=URL.createObjectURL(new Blob([data],{type:meta.mime})),a=document.createElement("a");a.href=url;a.download=meta.name;a.click();URL.revokeObjectURL(url)}}$("receiveStatus").textContent="All blocks recovered and CRC32 verified."}
$("copyText").onclick=async()=>{await navigator.clipboard.writeText($("textResult").textContent);$("copyText").textContent="Copied"};
$("stopCamera").onclick=()=>{cancelAnimationFrame(raf);worker?.terminate();worker=null;stream?.getTracks().forEach(t=>t.stop());stream=null;$("camera").srcObject=null;$("stopCamera").classList.add("hidden");$("startCamera").classList.remove("hidden");$("receiveStatus").textContent="Camera stopped."};
