// Dependency-free ZIP STORE writer. Streams one file at a time; ZIP32 bounded by quota.
import fs from 'node:fs';
const table=Array.from({length:256},(_,i)=>{let n=i;for(let j=0;j<8;j++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
export function crc32(bytes, crc=0){let n=(crc^0xffffffff)>>>0;for(const b of bytes)n=table[(n^b)&255]^(n>>>8);return (n^0xffffffff)>>>0;}
export async function writeZip(target, entries) {
  const out=fs.createWriteStream(target,{flags:'wx'});let offset=0;const directory=[];
  let failure;out.on('error',e=>{failure=e;});
  const write=async b=>{if(failure)throw failure; if(!out.write(b))await new Promise((ok,no)=>{const done=()=>{out.off('error',bad);ok();};const bad=e=>{out.off('drain',done);no(e);};out.once('drain',done);out.once('error',bad);});offset+=b.length;};
  try {
    for(const {name,file} of entries){
      if(name.includes('..')||name.startsWith('/')||name.includes('\\'))throw Error('Unsafe ZIP name');
      const path=Buffer.from(name), start=offset;
      const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(0x808,6);local.writeUInt16LE(path.length,26);
      await write(local);await write(path);let crc=0,size=0;
      for await(const bytes of fs.createReadStream(file)){crc=crc32(bytes,crc);size+=bytes.length;await write(bytes);}
      const desc=Buffer.alloc(16);desc.writeUInt32LE(0x08074b50);desc.writeUInt32LE(crc,4);desc.writeUInt32LE(size,8);desc.writeUInt32LE(size,12);await write(desc);
      const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(0x808,8);central.writeUInt32LE(crc,16);central.writeUInt32LE(size,20);central.writeUInt32LE(size,24);central.writeUInt16LE(path.length,28);central.writeUInt32LE(start,42);directory.push(Buffer.concat([central,path]));
    }
    const begin=offset;for(const row of directory)await write(row);
    const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(directory.length,8);end.writeUInt16LE(directory.length,10);end.writeUInt32LE(offset-begin,12);end.writeUInt32LE(begin,16);await write(end);
    await new Promise((ok,no)=>{out.once('error',no);out.end(ok);});
  }catch(e){out.destroy();throw e;}
}
