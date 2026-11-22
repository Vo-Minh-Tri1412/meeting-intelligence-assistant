import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {zstdDecompress,zstdDecompressSync} from 'node:zlib';

const decompress=promisify(zstdDecompress);
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Only server-owned index records may select a file, confined to this epoch.
export function location(directory, track, chunk) {
  const name = chunk.segment ?? chunk.file?.split('/')[1];
  if (!/^[0-9a-f-]{36}$/.test(track.track_id) ||
      !(chunk.segment ? /^seg-\d+\.pcm$/.test(name) : /^\d+\.f32le$/.test(name) && chunk.file === track.track_id+'/'+name))
    throw Error('Invalid source location');
  if(!Number.isSafeInteger(chunk.offset??0)||(chunk.offset??0)<0||!Number.isSafeInteger(chunk.sample_count)||
    chunk.sample_count<1||chunk.sample_count>track.sample_rate||chunk.byte_count!==chunk.sample_count*4*track.channels)
    throw Error('Invalid committed source extent');
  return {file:path.join(directory,track.track_id,name),offset:chunk.offset??0,length:chunk.byte_count,sha256:chunk.sha256,standalone:!chunk.segment};
}

export function readAt(file, offset, size, standalone=false) {
  const fd=fs.openSync(file,'r');
  try {
    if(standalone&&fs.fstatSync(fd).size!==size)throw Error('Original chunk length changed');
    const bytes=Buffer.allocUnsafe(size);
    for(let done=0;done<size;){
      const n=fs.readSync(fd,bytes,done,size-done,offset+done);
      if(!n)throw Error('Truncated source range');
      done+=n;
    }
    return bytes;
  } finally { fs.closeSync(fd); }
}

function validateFrame(frame,chunk){
  if(!frame||!Number.isSafeInteger(frame.start)||frame.start<0||!Number.isSafeInteger(frame.length)||frame.length<1||frame.length>chunk.byte_count+1024)throw Error('Invalid compressed source frame');
}

export function decodeFrame(file,frame,chunk){
  validateFrame(frame,chunk);
  const packed=readAt(file,frame.start,frame.length);
  const raw=zstdDecompressSync(packed,{maxOutputLength:chunk.byte_count});
  if(raw.length!==chunk.byte_count||digest(raw)!==chunk.sha256)throw Error('Archive source integrity failure');
  return raw;
}

const cachedFrames=new WeakMap();
function selectedFrame(directory,track,chunk,generation){
  const archive=generation?.segments?.[chunk.segment];
  if(!archive)return null;
  if(!/^archive-[0-9a-f-]{36}\.zst$/.test(archive.name))throw Error('Invalid archive identity');
  if(!/^frames-[a-f0-9-]{36}\.json$/.test(archive.index))throw Error('Invalid archive index identity');
  let frames=cachedFrames.get(generation);
  if(frames?.segment!==chunk.segment){
    frames={segment:chunk.segment,rows:JSON.parse(fs.readFileSync(path.join(directory,track.track_id,archive.index)))};
    cachedFrames.set(generation,frames);
  }
  return {file:path.join(directory,track.track_id,archive.name),frame:frames.rows[chunk.sequence]};
}

export function loadGeneration(directory,track){
  const file=path.join(directory,track.track_id,'archive-v1.json');
  if(!fs.existsSync(file))return;
  try{
    const g=JSON.parse(fs.readFileSync(file));
    if(g.generation!==1||g.meeting_id!==path.basename(directory)||g.track_id!==track.track_id||g.recording_epoch!==track.recording_epoch||
      g.sample_rate!==track.sample_rate||g.channels!==track.channels||g.format!==track.format||!g.segments)throw Error('Invalid archive manifest');
    Object.defineProperty(track,'archive_generation',{value:g,configurable:true});
  }catch(error){warnFallback(track,error);}
}
function warnFallback(track,error){
  if(track.archive_health==='DEGRADED_RAW_FALLBACK')return;
  track.archive_health='DEGRADED_RAW_FALLBACK';
  process.emitWarning('Archive damaged; verifying retained raw: '+error.name);
}

export function readArchiveChunk(directory,track,chunk,generation){
  const selected=selectedFrame(directory,track,chunk,generation);
  if(!selected)throw Error('Unpublished archive range');
  return decodeFrame(selected.file,selected.frame,chunk);
}

export function readChunk(directory, track, chunk, generation=track.archive_generation) {
  const src=location(directory,track,chunk);
  try{
    const selected=selectedFrame(directory,track,chunk,generation);
    if(selected)return decodeFrame(selected.file,selected.frame,chunk);
  }catch(error){warnFallback(track,error);}
  const data=readAt(src.file,src.offset,src.length,src.standalone);
  if(digest(data)!==src.sha256)throw Error('Source hash mismatch at sequence '+chunk.sequence);
  return data;
}

async function readAtAsync(file,offset,size,standalone=false){
  const fd=await fs.promises.open(file,'r');
  try{
    if(standalone&&(await fd.stat()).size!==size)throw Error('Original chunk length changed');
    const buf=Buffer.allocUnsafe(size);
    for(let done=0;done<size;){
      const {bytesRead}=await fd.read(buf,done,size-done,offset+done);
      if(!bytesRead)throw Error('Truncated source range');
      done+=bytesRead;
    }
    return buf;
  }finally{await fd.close();}
}

export async function readChunkAsync(dir,track,chunk,generation=track.archive_generation){
  const source=location(dir,track,chunk);
  try{
    const selected=selectedFrame(dir,track,chunk,generation);
    if(selected){
      validateFrame(selected.frame,chunk);
      const encoded=await readAtAsync(selected.file,selected.frame.start,selected.frame.length);
      const bytes=await decompress(encoded,{maxOutputLength:chunk.byte_count});
      if(bytes.length!==chunk.byte_count||digest(bytes)!==chunk.sha256)throw Error('Archive source hash mismatch');
      return bytes;
    }
  }catch(error){warnFallback(track,error);}
  const bytes=await readAtAsync(source.file,source.offset,source.length,source.standalone);
  if(digest(bytes)!==chunk.sha256)throw Error('Source hash mismatch at sequence '+chunk.sequence);
  return bytes;
}

function* slices(track,start,end) {
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start)throw Error('Invalid source range');
  let cursor=start;
  const chunks=track.chunks.range ? track.chunks.range(start,end) : [...track.chunks].sort((a,b)=>a.first_sample-b.first_sample);
  for(const chunk of chunks){
    if(cursor===end)break;
    const stop=chunk.first_sample+chunk.sample_count;
    if(stop<=cursor)continue;
    if(chunk.first_sample>cursor)break;
    const next=Math.min(stop,end),stride=4*track.channels;
    yield {chunk,first:(cursor-chunk.first_sample)*stride,last:(next-chunk.first_sample)*stride};
    cursor=next;
  }
  if(cursor!==end)throw Error((track.closed||track.failure?'Missing':'Uncommitted')+' source range at '+cursor);
}

function* historicalWav(directory,track,start,end){
  const a=track.audio;
  if(track.integrity?.status!=='COMPLETE'||!a||a.virtual||!/^([a-f0-9-]{36})$/.test(track.track_id)||
    a.file!==track.track_id+'/original.wav'||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>a.sample_count)
    throw Error('Unavailable historical source range');
  const h=wavHeader(track,a.sample_count),stride=track.channels*4,fd=fs.openSync(path.join(directory,a.file),'r');
  try{
    const block=Buffer.alloc(65536),fileSize=h.length+a.sample_count*stride,hash=createHash('sha256');
    if(fs.fstatSync(fd).size!==fileSize)throw Error('Historical WAV length mismatch');
    const header=Buffer.alloc(h.length);
    if(fs.readSync(fd,header,0,header.length,0)!==h.length||!header.equals(h))throw Error('Historical WAV format mismatch');
    for(let pos=0;pos<fileSize;){
      const n=fs.readSync(fd,block,0,Math.min(block.length,fileSize-pos),pos);
      if(!n)throw Error('Historical WAV truncated');
      hash.update(block.subarray(0,n));pos+=n;
    }
    if(hash.digest('hex')!==a.sha256)throw Error('Historical WAV digest mismatch');
    for(let pos=start*stride;pos<end*stride;){
      const n=fs.readSync(fd,block,0,Math.min(block.length,end*stride-pos),h.length+pos);
      if(!n)throw Error('Historical WAV range truncated');
      yield Buffer.from(block.subarray(0,n));pos+=n;
    }
  }finally{fs.closeSync(fd);}
}

export function* readRange(directory,track,start,end,generation=track.archive_generation){
  if(!track.storage&&!track.chunks?.length&&track.audio){yield* historicalWav(directory,track,start,end);return;}
  for(const {chunk,first,last} of slices(track,start,end))yield readChunk(directory,track,chunk,generation).subarray(first,last);
}

export function wavHeader(track, frames) {
  const size=frames*4*track.channels,wide=size>0xffffffff-36;
  const h=Buffer.alloc(wide?80:44);
  h.write(wide?'RF64':'RIFF');h.writeUInt32LE(wide?0xffffffff:size+36,4);h.write('WAVE',8);
  if(wide){h.write('ds64',12);h.writeUInt32LE(28,16);h.writeBigUInt64LE(BigInt(size+72),20);h.writeBigUInt64LE(BigInt(size),28);h.writeBigUInt64LE(BigInt(frames),36);}
  const p=wide?48:12;
  h.write('fmt ',p);h.writeUInt32LE(16,p+4);h.writeUInt16LE(3,p+8);h.writeUInt16LE(track.channels,p+10);
  h.writeUInt32LE(track.sample_rate,p+12);h.writeUInt32LE(track.sample_rate*4*track.channels,p+16);
  h.writeUInt16LE(4*track.channels,p+20);h.writeUInt16LE(32,p+22);h.write('data',p+24);h.writeUInt32LE(wide?0xffffffff:size,p+28);
  return h;
}

// Byte ranges include the header and may begin in the middle of a sample.
function* wavParts(track,first,last) {
  const n=track.audio.sample_count,h=wavHeader(track,n),stride=track.channels*4;
  last??=h.length+n*stride;
  if(!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||first<0||last<first||last>h.length+n*stride)throw Error('Invalid WAV byte range');
  if(first<h.length)yield {header:h.subarray(first,Math.min(last,h.length))};
  if(last<=h.length)return;
  const a=Math.max(0,first-h.length),b=last-h.length;
  for(const part of slices(track,Math.floor(a/stride),Math.ceil(b/stride))){
    const pos=part.chunk.first_sample*stride;
    yield {...part,first:Math.max(part.first,a-pos),last:Math.min(part.last,b-pos)};
  }
}

export function* wavBytes(dir,track,first=0,last,generation=track.archive_generation){
  for(const p of wavParts(track,first,last))yield p.header??readChunk(dir,track,p.chunk,generation).subarray(p.first,p.last);
}

export async function* wavStream(dir,track,first=0,last,generation=track.archive_generation){
  for(const p of wavParts(track,first,last))yield p.header??(await readChunkAsync(dir,track,p.chunk,generation)).subarray(p.first,p.last);
}
