import {createHash} from 'node:crypto';
import {readChunkAsync} from './sourceReader.js';

// Evidence coordinates always refer to the original epoch. The operator hears precisely these bytes.
export async function clockWindow(store,id,track,first,last) {
  if(!Number.isSafeInteger(first)||first<0||!Number.isSafeInteger(last)||last<first||last-first>=600)
    throw Error('Select 1..600 committed chunks');
  const index=store.chunkIndex(track).bySeq;
  const chunks=[];
  let size=0;
  for(let seq=first;seq<=last;seq++){
    const chunk=index.get(seq);
    if(!chunk||chunks.length&&chunk.first_sample!==chunks.at(-1).first_sample+chunks.at(-1).sample_count)
      throw Error('Clock window crosses missing audio');
    size+=chunk.byte_count;
    if(size>16*1024**2)throw Error('Clock window exceeds 16 MiB');
    chunks.push(chunk);
  }
  const wav=Buffer.alloc(44+size);
  wav.write('RIFF');wav.writeUInt32LE(size+36,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(3,20);wav.writeUInt16LE(track.channels,22);wav.writeUInt32LE(track.sample_rate,24);
  wav.writeUInt32LE(track.sample_rate*4*track.channels,28);wav.writeUInt16LE(4*track.channels,32);
  wav.writeUInt16LE(32,34);wav.write('data',36);wav.writeUInt32LE(size,40);
  let offset=44;
  const lease=store.pin(id,track.track_id);
  try{for(const chunk of chunks){
    const bytes=await readChunkAsync(store.dir(id),track,chunk,lease.generation);
    if(bytes.length!==chunk.byte_count||createHash('sha256').update(bytes).digest('hex')!==chunk.sha256)
      throw Error('Clock audio integrity check failed');
    bytes.copy(wav,offset);offset+=bytes.length;
  }
  }finally{lease.release();}
  return {wav,sha256:createHash('sha256').update(wav).digest('hex'),start:chunks[0].first_sample,
    end:chunks.at(-1).first_sample+chunks.at(-1).sample_count};
}
