// Camera worker: sample the same centered square shown by the receiver guide.
import {GRID} from "./encoder.js";
const RGB=[[8,11,18],[245,247,251],[237,75,75],[40,120,237]];
function nearest(r,g,b){let best=0,dist=1e9;for(let i=0;i<4;i++){const p=RGB[i],d=(r-p[0])**2+(g-p[1])**2+(b-p[2])**2;if(d<dist){dist=d;best=i}}return best}
function decode(data){
 const bytes=[];let v=0,n=0;
 for(let y=4;y<28;y++)for(let x=4;x<28;x++){
  if((x<8&&y<8)||(x>23&&y<8)||(x<8&&y>23))continue;
  v=(v<<2)|data[y*GRID+x];n+=2;
  if(n===8){bytes.push(v);v=0;n=0}
 }
 const b=Uint8Array.from(bytes);
 if(b[0]!==79||b[1]!==70||b[2]!==83||b[3]!==49||b[4]!==1)return null;
 const u16=i=>(b[i]<<8)|b[i+1],u32=i=>(b[i]*0x1000000+b[i+1]*0x10000+b[i+2]*256+b[i+3])>>>0;
 const count=u16(5),seed=u32(7),blockSize=u16(11),length=u32(13),checksum=u32(17);
 if(!count||count>3000||!blockSize||blockSize>220||length>262144||21+blockSize>b.length)return null;
 return{count,seed,blockSize,length,checksum,data:b.slice(21,21+blockSize)};
}
self.onmessage=e=>{
 const{image,width,height}=e.data,pixels=image.data;
 // A 4:3 camera frame is 320x240. The square guide is the centered 75%-wide region.
 const side=Math.min(width,height),left=(width-side)/2,top=(height-side)/2,step=side/GRID,cells=[];
 for(let y=0;y<GRID;y++)for(let x=0;x<GRID;x++){
  const px=Math.min(width-1,Math.floor(left+(x+.5)*step)),py=Math.min(height-1,Math.floor(top+(y+.5)*step)),i=(py*width+px)*4;
  cells.push(nearest(pixels[i],pixels[i+1],pixels[i+2]));
 }
 const packet=decode(cells);
 self.postMessage(packet?{packet}:{status:"no-valid-header"});
};
