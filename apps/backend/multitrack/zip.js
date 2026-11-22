// ZIP STORE with ZIP64 offsets, sizes and entry counts when the archive exceeds classic limits.
import fs from 'node:fs';
const table=Array.from({length:256},(_,i)=>{let n=i;for(let j=0;j<8;j++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
export function crc32(bytes, crc=0){let n=(crc^0xffffffff)>>>0;for(const b of bytes)n=table[(n^b)&255]^(n>>>8);return (n^0xffffffff)>>>0;}
export async function writeZip(target, entries, pace) {
  const out=fs.createWriteStream(target,{flags:'wx'});let offset=0;const directory=[];
  let failure;out.on('error',e=>{failure=e;});
  const write=async b=>{if(failure)throw failure; if(!out.write(b))await new Promise((ok,no)=>{const done=()=>{out.off('error',bad);ok();};const bad=e=>{out.off('drain',done);no(e);};out.once('drain',done);out.once('error',bad);});offset+=b.length;};
  try {
    for(const {name,file,open,size:expected} of entries){
      if(name.includes('..')||name.startsWith('/')||name.includes('\\'))throw Error('Unsafe ZIP name');
      const path=Buffer.from(name), start=offset;
      const large=(expected??fs.statSync(file).size)>=0xffffffff,wideOffset=start>=0xffffffff;
      const zip64=values=>{if(!values.length)return Buffer.alloc(0);const extra=Buffer.alloc(4+8*values.length);extra.writeUInt16LE(1);extra.writeUInt16LE(8*values.length,2);values.forEach((v,i)=>extra.writeBigUInt64LE(BigInt(v),4+i*8));return extra;};
      const localExtra=zip64(large?[0,0]:[]);
      const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(large?45:20,4);local.writeUInt16LE(0x808,6);local.writeUInt16LE(path.length,26);
      if(large){local.writeUInt32LE(0xffffffff,18);local.writeUInt32LE(0xffffffff,22);local.writeUInt16LE(localExtra.length,28);}
      await write(local);await write(path);if(large)await write(localExtra);let crc=0,size=0;
      for await(const bytes of (open?open():fs.createReadStream(file))){crc=crc32(bytes,crc);size+=bytes.length;await write(bytes);if(pace)await pace(bytes.length);}
      const desc=Buffer.alloc(large?24:16);desc.writeUInt32LE(0x08074b50);desc.writeUInt32LE(crc,4);if(large){desc.writeBigUInt64LE(BigInt(size),8);desc.writeBigUInt64LE(BigInt(size),16);}else{desc.writeUInt32LE(size,8);desc.writeUInt32LE(size,12);}await write(desc);
      const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);central.writeUInt16LE(large||wideOffset?45:20,6);central.writeUInt16LE(0x808,8);central.writeUInt32LE(crc,16);central.writeUInt32LE(large?0xffffffff:size,20);central.writeUInt32LE(large?0xffffffff:size,24);central.writeUInt16LE(path.length,28);central.writeUInt32LE(wideOffset?0xffffffff:start,42);const extra=zip64([...(large?[size,size]:[]),...(wideOffset?[start]:[])]);central.writeUInt16LE(extra.length,30);directory.push(Buffer.concat([central,path,extra]));
    }
    const begin=offset;for(const row of directory)await write(row);
    const size=offset-begin;
    if(directory.length>=65535||begin>=0xffffffff||size>=0xffffffff){
      const record=Buffer.alloc(56),locator=Buffer.alloc(20);record.writeUInt32LE(0x06064b50);record.writeBigUInt64LE(44n,4);record.writeUInt16LE(45,12);record.writeUInt16LE(45,14);
      for(const [at,n] of [[24,directory.length],[32,directory.length],[40,size],[48,begin]])record.writeBigUInt64LE(BigInt(n),at);
      locator.writeUInt32LE(0x07064b50);locator.writeBigUInt64LE(BigInt(offset),8);locator.writeUInt32LE(1,16);await write(record);await write(locator);
    }
    const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Math.min(directory.length,65535),8);end.writeUInt16LE(Math.min(directory.length,65535),10);end.writeUInt32LE(Math.min(size,0xffffffff),12);end.writeUInt32LE(Math.min(begin,0xffffffff),16);await write(end);
    await new Promise((ok,no)=>{out.once('error',no);out.end(ok);});
  }catch(e){out.destroy();throw e;}
}
