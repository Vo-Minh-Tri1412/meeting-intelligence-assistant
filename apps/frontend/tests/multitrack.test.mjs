import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {MultiTrackCapture, PCM_ACK_TIMEOUT} from '../src/hooks/multiTrackCapture.js';
test('multi-track room requests browser noise suppression and echo cancellation',()=>{
  const room=fs.readFileSync(new URL('../src/components/meeting/MultiTrackRoom.jsx',import.meta.url),'utf8');
  assert.match(room,/const AUDIO_CONSTRAINTS=\{echoCancellation:true,noiseSuppression:true/);
  assert.match(room,/getUserMedia\(\{audio:AUDIO_CONSTRAINTS\}\)/);
});
function worklet(channels=1,rate=48000,backlogChunks=0){let Class;const messages=[];const env={Float32Array,Number,sampleRate:rate,currentFrame:100,currentTime:.2,AudioWorkletProcessor:class{constructor(){this.port={postMessage:m=>messages.push(m)};}},registerProcessor:(n,c)=>{Class=c;}};vm.runInNewContext(fs.readFileSync(new URL('../public/audio/multitrack-capture-worklet.js',import.meta.url),'utf8'),env);const p=new Class({processorOptions:{channels,backlogChunks}}),process=p.process.bind(p);p.process=inputs=>{const result=process(inputs);env.currentFrame+=inputs[0]?.[0]?.length||128;return result;};return {p,messages};}
test('delayed credits drain bounded backlog before EOF with exact sample coverage',()=>{
  const {p,messages}=worklet(1,8000,4);
  const frames=new Float32Array(800).fill(.25);
  for(let i=0;i<20;i++)p.process([[frames]]);
  p.port.onmessage({data:{type:'stop'}});
  assert.equal(messages.filter(m=>m.type==='pcm').length,16);
  assert.equal(messages.some(m=>m.type==='stopped'),false);
  for(let n=0;n<4;n++)p.port.onmessage({data:{type:'credit'}});
  assert.deepEqual(messages.filter(m=>m.type==='pcm').map(m=>m.first_sample),Array.from({length:20},(_,i)=>i*800));
  assert.equal(messages.at(-1).samples,16000);
});
test('preserve stereo as two original interleaved channels; no downmix/resampling',()=>{const {p,messages}=worklet(2,44100),a=Float32Array.from({length:4410},()=>.25),b=Float32Array.from({length:4410},()=>-.5);p.process([[a,b]]);const pcm=messages.find(m=>m.type==='pcm');assert.equal(pcm.pcm.length,8820);assert.equal(pcm.pcm[0],.25);assert.equal(pcm.pcm[1],-.5);assert.equal(pcm.first_sample,0);});
test('final short tail preserved once and shared source positions contiguous',()=>{const {p,messages}=worklet();p.process([[new Float32Array(4850)]]);p.port.onmessage({data:{type:'stop'}});const pcm=messages.filter(m=>m.type==='pcm');assert.deepEqual(pcm.map(m=>[m.first_sample,m.pcm.length]),[[0,4800],[4800,50]]);assert.equal(messages.at(-1).samples,4850);});
test('bounded worklet credit exhaustion fails explicitly without fabricated silence',()=>{const {p,messages}=worklet();for(let i=0;i<17;i++)p.process([[new Float32Array(4800)]]);assert.equal(messages.filter(m=>m.type==='pcm').length,16);assert.match(messages.at(-1).message,/overrun/);assert.equal(p.active,false);});
test('missing graph callback preserves buffered samples and reports unknown tail',()=>{
  const {p,messages}=worklet(1,8000);p.process([[new Float32Array(97).fill(.125)]]);p.process([[]]);
  const saved=messages.find(m=>m.type==='pcm');
  assert.equal(saved.pcm.length,97);assert.equal(saved.graph_frame,100);assert.equal(p.active,true);
  p.process([[new Float32Array(11).fill(.5)]]);p.port.onmessage({data:{type:'stop'}});
  const pieces=messages.filter(m=>m.type==='pcm');assert.equal(pieces.length,2);assert.equal(pieces[1].first_sample,225);
  assert.equal(pieces[1].pcm.length,11);assert.equal(messages.at(-1).samples,236);
  const eof=worklet(1,8000);eof.p.process([[new Float32Array(17)]]);eof.p.process([[]]);eof.p.port.onmessage({data:{type:'stop'}});
  assert.equal(eof.messages.find(m=>m.type==='error').graph_gap.source_start,17);
});
test('format change fails instead of silently mixing/downmixing',()=>{const {p,messages}=worklet(2);p.process([[new Float32Array(128)]]);assert.match(messages.at(-1).message,/format/);});
test('controller retry reuses identical sequence/PCM; flush awaits acknowledgements',async()=>{let tries=0,flushed;const socket={timeout(){return this;},emit(event,p,cb){if(event==='pilot:chunk'){tries++;if(tries===1)cb(Error('timeout'));else cb(null,{type:'OK',sequence:p.sequence,first_sample:p.first_sample,sample_count:3});}if(event==='pilot:flush'){flushed=p;cb(null,{type:'OK'});}}};const capture=new MultiTrackCapture(socket,'m',()=>{});capture.trackId='t';capture.sequence=1;capture.finalSample=3;capture.node={port:{postMessage(){}},disconnect(){}};capture.context={state:'closed'};capture.phase='RECORDING';const payload={meeting_id:'m',track_id:'t',sequence:0,first_sample:0,pcm:new Float32Array(3).buffer};const {request}=await import('../src/hooks/multiTrackCapture.js');let failed=false;try{await request(socket,'pilot:chunk',payload);}catch{failed=true;}assert.equal(failed,true);await request(socket,'pilot:chunk',payload);await capture.stop();assert.equal(tries,2);assert.equal(flushed.final_sample,3);assert.equal(capture.phase,'STOPPED');});
test('failure is latched, no repeated stop/error loop or automatic epoch replay',()=>{let stops=0;const c=new MultiTrackCapture({},'m',()=>{});c.node={port:{postMessage(){stops++;}}};c.fail('failure');c.fail('again');assert.equal(stops,1);assert.equal(c.failure,'failure');});

test('only a PCM ACK timeout requests recovery and retries with the same track', async () => {
  const requests = [];
  const socket = {
    timeout() { return this; },
    emit(event, payload, reply) {
      requests.push({ event, payload });
      if (requests.length === 1) reply(Error('timeout'));
      else reply(null, { type: 'OK', turn_id: 'replacement', approved: true });
    },
  };
  const capture = new MultiTrackCapture(socket, 'meeting', () => {});
  capture.trackId = 'failed-track';
  capture.failure = 'Capture storage quota';
  assert.equal(await capture.recoverAfterAckTimeout(() => true), null);
  assert.equal(requests.length, 0);

  capture.failure = PCM_ACK_TIMEOUT;
  assert.equal((await capture.recoverAfterAckTimeout(() => true)).turn_id, 'replacement');
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], { event: 'pilot:recover-capture', payload: { meeting_id: 'meeting', track_id: 'failed-track' } });
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(await capture.recoverAfterAckTimeout(() => false), null);
  assert.equal(requests.length, 2);
});
