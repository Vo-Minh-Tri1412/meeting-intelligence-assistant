// Controlled six Socket.IO streams, actual native worker. NO microphones/browser consent.
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createServer} from 'node:http';import {randomUUID,createHash} from 'node:crypto';
import express from '../../apps/backend/node_modules/express/index.js';
import {Server} from '../../apps/backend/node_modules/socket.io/wrapper.mjs';
import {io as client} from '../../apps/frontend/node_modules/socket.io-client/build/esm-debug/index.js';
import {installMultiTrack} from '../../apps/backend/multitrack/service.js';
import {CaptureStore} from '../../apps/backend/multitrack/store.js';
const dir=path.dirname(fileURLToPath(import.meta.url)),root=path.resolve(dir,'../..'),evidence=path.join(dir,'private_evidence',`native_socket_smoke-${Date.now()}`);fs.mkdirSync(evidence,{recursive:false});
const fixture=JSON.parse(fs.readFileSync(process.env.MIA_TECHNICAL_INPUT_MANIFEST||path.join(dir,'private_evidence/technical_inputs/inputs.json'))),id=randomUUID(),emails=fixture.tracks.map((_,i)=>`technical-native-${i}@example.test`),app=express(),server=createServer(app),io=new Server(server),clients=[];
const req=(s,event,payload)=>new Promise((ok,no)=>s.timeout(15000).emit(event,payload,(e,r)=>e||r?.type!=='OK'?no(Error(r?.message||String(e))):ok(r)));
app.use((r,_,next)=>{r.session={user:{emailId:r.headers['x-technical-operator']==='owner'?emails[0]:null}};next();});
io.use((s,next)=>{const n=s.handshake.auth.technical_identity;if(!Number.isInteger(n)||n<0||n>5)return next(Error('Technical identity required'));s.request.session={user:{emailId:emails[n]}};next();});
const store=new CaptureStore(path.join(evidence,'capture'));const pilot=installMultiTrack(app,io,{enabled:true,serverMicCapacity:6,root,store,getMeeting:async()=>({captureMode:'MULTITRACK',micCapacity:6,participants:emails,owner:{emailId:emails[0]}})});io.on('connection',pilot.register);await new Promise(ok=>server.listen(0,'127.0.0.1',ok));const origin=`http://127.0.0.1:${server.address().port}`;
try{
  for(let i=0;i<6;i++){const s=client(origin,{auth:{technical_identity:i},transports:['websocket'],forceNew:true});clients.push(s);await new Promise((ok,no)=>{s.once('connect',ok);s.once('connect_error',no);});}
  for(const s of clients) await req(s,'pilot:join',{meeting_id:id});
  const turns=await Promise.all(clients.map(s=>req(s,'pilot:request-turn',{meeting_id:id})));
  for(const turn of turns) await req(clients[0],'pilot:approve-turn',{meeting_id:id,turn_id:turn.turn_id});
  const tids=await Promise.all(clients.map((s,i)=>req(s,'pilot:start',{meeting_id:id,turn_id:turns[i].turn_id,consent:true,sample_rate:fixture.tracks[i].sample_rate,channels:1,format:'f32le-interleaved',source_settings:{evidence_class:'SIMULATED_NATIVE_SOCKET_FIXTURE_NOT_REAL_CONSENT',input_sha256:fixture.tracks[i].sha256}})));
  const pcm=fixture.tracks.map(t=>fs.readFileSync(t.file)),seq=Array(6).fill(0),cursor=Array(6).fill(0);
  for(let offset=0;offset<Math.max(...pcm.map(b=>b.length));offset+=6400)await Promise.all(clients.map(async(s,i)=>{const b=pcm[i].subarray(offset,offset+6400);if(!b.length)return;await req(s,'pilot:chunk',{meeting_id:id,track_id:tids[i].track_id,sequence:seq[i]++,first_sample:cursor[i],pcm:b});cursor[i]+=b.length/4;}));
  for(const [i,s]of clients.entries())s.on('pilot:flush-request',()=>void req(s,'pilot:flush',{meeting_id:id,track_id:tids[i].track_id,final_sample:cursor[i],final_sequence:seq[i]}).catch(e=>console.error(e.message)));
  console.log('Six technical streams persisted; ending meeting',id);await req(clients[0],'pilot:end',{meeting_id:id});
  const begin=Date.now();while(store.required(id).phase!=='FINALIZED'||['NOT_STARTED','QUEUED','RUNNING'].includes(store.required(id).job.status)){if(Date.now()-begin>900000)throw Error('Native smoke timeout');await new Promise(ok=>setTimeout(ok,1000));}
  let streaming=null;
  if(process.env.MULTITRACK_PRIMARY_ENABLED==='true'){
    const stream=store.streaming,journal=stream.journal(id),deadline=Date.now()+120000;
    while(stream.running&&Date.now()<deadline)await new Promise(ok=>setTimeout(ok,100));
    const marks=tids.map(t=>journal.mark(t.track_id));
    if(marks.some((m,i)=>m?.status!=='FINALIZED'||m.finalized!==cursor[i]))throw Error('S01 fixture did not account for the capture');
    streaming={marks,events:journal.db.prepare('SELECT status,count(*) AS n FROM events GROUP BY status').all()};
  }
  const status=store.required(id).job;const r=await fetch(`${origin}/pilot/${id}/export.zip`,{headers:{'x-technical-operator':'owner'}});if(!r.ok)throw Error('ZIP failed '+r.status);const zip=Buffer.from(await r.arrayBuffer());fs.writeFileSync(path.join(evidence,'download.zip'),zip);
  const jobdir=store.dir(id);const result=JSON.parse(fs.readFileSync(path.join(jobdir,'batch_result.json')));const docs=tids.map(t=>JSON.parse(fs.readFileSync(path.join(jobdir,t.track_id,'transcript.json'))));
  for(const [i,t]of tids.entries()){const response=await fetch(origin+'/pilot/'+id+'/audio/'+t.track_id,{headers:{'x-technical-operator':'owner'}});
    if(response.status!==200)throw Error('Playback failed '+response.status);
    const audio=Buffer.from(await response.arrayBuffer());
    const range=await fetch(origin+'/pilot/'+id+'/audio/'+t.track_id,{headers:{'x-technical-operator':'owner',Range:'bytes=43-127'}});
    if(range.status!==206||!Buffer.from(await range.arrayBuffer()).equals(audio.subarray(43,128)))throw Error('Playback range mismatch');if(!audio.subarray(44).equals(pcm[i]))throw Error('Original PCM changed');if(docs[i].audio_source.sha256!==createHash('sha256').update(audio).digest('hex'))throw Error('Transcript/audio hash binding wrong');}
  const summary={evidence_class:fixture.evidence,meeting_id:id,source_streams:6,streaming,distinct_audio_files:6,source_pcm_byte_exact:true,job_status:status.status,result,individual_transcript_count:docs.length,native_segments:docs.reduce((n,d)=>n+d.segments.length,0),max_native_input_samples:Math.max(0,...docs.flatMap(d=>d.segments.map(r=>r.native_input_samples))),zip_http_status:r.status,zip_bytes:zip.length,zip_sha256:createHash('sha256').update(zip).digest('hex'),private_evidence:evidence,synchronization:'UNVALIDATED_NO_REAL_CLOCK_EVIDENCE',real_microphone_validation:'NOT_PERFORMED'};
  fs.writeFileSync(path.join(evidence,'NATIVE_SMOKE_SUMMARY.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify(summary,null,2));if(status.status!=='COMPLETE')process.exitCode=2;
}finally{for(const s of clients)s.disconnect();pilot.close();io.close();await new Promise(ok=>server.close(ok));}
