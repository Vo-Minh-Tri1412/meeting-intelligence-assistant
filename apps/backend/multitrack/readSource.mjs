// Local Batch transport. The authorized job resolves a frozen track, never a client pathname.
import fs from 'node:fs';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createHash} from 'node:crypto';
import {SegmentIndex} from './segmentIndex.js';
import {loadGeneration,readRange,wavHeader} from './sourceReader.js';

const [folder,tid]=process.argv.slice(2);
const manifest=JSON.parse(fs.readFileSync(path.join(folder,'input_manifest.json')));
const track=manifest.tracks.find(t=>t.track_id===tid);
if(!/^[a-f0-9-]{36}$/.test(tid)||!track?.audio?.virtual||track.integrity.status!=='COMPLETE')throw Error('Invalid frozen Batch source');
track.chunks=new SegmentIndex(folder,track,true);
loadGeneration(folder,track);
const n=track.audio.sample_count,hash=createHash('sha256').update(wavHeader(track,n));
try {
  function* verified(){
    for(const block of readRange(folder,track,0,n)){hash.update(block);yield block;}
    if(hash.digest('hex')!==track.audio.sha256)throw Error('Frozen WAV digest mismatch');
  }
  await pipeline(Readable.from(verified()),process.stdout);
} finally {track.chunks.close();}
