// Generate multi-resolution Windows icon bitmaps for the original wave mark.
const fs=require('node:fs');
const path=require('node:path');
const sizes=[16,24,32,48,64,128,256];
const header=Buffer.alloc(6+16*sizes.length);
header.writeUInt16LE(1,2);header.writeUInt16LE(sizes.length,4);
let offset=header.length;
const blocks=sizes.map((n,k)=>{
  const bmp=Buffer.alloc(40+n*n*4+Math.ceil(n/32)*4*n);
  bmp.writeUInt32LE(40);bmp.writeInt32LE(n,4);bmp.writeInt32LE(n*2,8);
  bmp.writeUInt16LE(1,12);bmp.writeUInt16LE(32,14);bmp.writeUInt32LE(n*n*4,20);
  for(let i=0;i<n*n;i++){
    let hits=0,ink=0;
    for(let j=0;j<16;j++){
      const x=((i%n)+(j%4+.5)/4)*64/n-32,y=(n-(i/n|0)-(Math.floor(j/4)+.5)/4)*64/n-32;
      if(Math.hypot(Math.max(0,Math.abs(x)-17),Math.max(0,Math.abs(y)-17))>14)continue;
      hits++;
      if([4,12,19,10,4].some((h,b)=>Math.hypot(x+.16*y-9.5*(b-2),Math.max(0,Math.abs(y)-h))<3.2))ink++;
    }
    const a=ink/Math.max(1,hits);
    [38+217*a,25+131*a,24+160*a,255*hits/16].forEach((v,j)=>bmp[40+i*4+j]=Math.round(v));
  }
  const p=6+k*16;header[p]=header[p+1]=n%256;
  header.writeUInt16LE(1,p+4);header.writeUInt16LE(32,p+6);
  header.writeUInt32LE(bmp.length,p+8);header.writeUInt32LE(offset,p+12);offset+=bmp.length;
  return bmp;
});
const dir=path.join(__dirname,'../assets');
fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'Phonalyze.ico'),Buffer.concat([header,...blocks]));
