import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import express from 'express';
import {Server} from 'socket.io';
import {io as client} from '../../frontend/node_modules/socket.io-client/build/esm-debug/index.js';
import {installMultiTrack} from '../multitrack/service.js';
import {CaptureStore} from '../multitrack/store.js';
const req=(s,event,r)=>new Promise((ok,no)=>s.timeout(5000).emit(event,r,(error,x)=>error||x?.type!=='OK'?no(Error(x?.message||String(error))):ok(x)));
const wait=async f=>{for(let i=0;i<100;i++){if(f())return;await new Promise(ok=>setTimeout(ok,20));}throw Error('wait timed out');};
test('six authenticated technical socket identities: capture, End flush, private audio/ZIP, failed job',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mia-phase3-network-')),id=randomUUID(),emails=Array.from({length:6},(_,i)=>`fixture${i}@example.test`),app=express(),server=createServer(app),io=new Server(server),clients=[];
  const account=token=>/^fixture[0-5]$/.test(token||'')?emails[Number(token.slice(7))]:null;
  app.use((r,_,next)=>{r.session={user:{emailId:account(r.headers['x-technical-identity'])}};next();});
  io.use((s,next)=>{const emailId=account(s.handshake.auth.fixture);if(!emailId)return next(Error('Not authorized'));s.request.session={user:{emailId}};next();});
  const store=new CaptureStore(root);let enqueued=0;
  const pilot=installMultiTrack(app,io,{enabled:true,serverMicCapacity:6,root,store,getMeeting:async()=>({captureMode:'MULTITRACK',participants:emails,micCapacity:6,owner:{emailId:emails[0]}}),jobs:{enqueue(){enqueued++;const s=store.required(id);s.job.status='FAILED';s.job.error='Injected technical worker failure';store.save(s);}}});
  io.on('connection',pilot.register);await new Promise(ok=>server.listen(0,'127.0.0.1',ok));const origin=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{for(const s of clients)s.disconnect();pilot.close();io.close();await new Promise(ok=>server.close(ok));fs.rmSync(root,{recursive:true,force:true});});
  for(let i=0;i<6;i++){const s=client(origin,{auth:{fixture:`fixture${i}`},transports:['websocket'],forceNew:true});clients.push(s);await new Promise((ok,no)=>{s.once('connect',ok);s.once('connect_error',no);});}

  for(const s of clients)await req(s,'pilot:join',{meeting_id:id});
  await assert.rejects(req(clients[1],'pilot:start',{meeting_id:id}),/grant/);
  const probe=await req(clients[1],'pilot:request-turn',{meeting_id:id});
  await req(clients[0],'pilot:approve-turn',{meeting_id:id,turn_id:probe.turn_id});
  const revoked=await req(clients[1],'pilot:start',{meeting_id:id,turn_id:probe.turn_id,consent:true,sample_rate:16000,channels:1,format:'f32le-interleaved',source_settings:{fixture:true}});
  await req(clients[0],'pilot:end-turn',{meeting_id:id,turn_id:probe.turn_id});
  await assert.rejects(req(clients[1],'pilot:chunk',{meeting_id:id,track_id:revoked.track_id,sequence:0,first_sample:0,pcm:Buffer.alloc(40)}),/grant/);
  await assert.rejects(req(clients[1],'pilot:start',{meeting_id:id,turn_id:probe.turn_id}),/grant/);
  const turns=await Promise.all(clients.map(s=>req(s,'pilot:request-turn',{meeting_id:id})));
  for(const turn of turns) await req(clients[0],'pilot:approve-turn',{meeting_id:id,turn_id:turn.turn_id});
  const tracks=await Promise.all(clients.map((s,i)=>req(s,'pilot:start',{meeting_id:id,turn_id:turns[i].turn_id,consent:true,sample_rate:16000,channels:1,format:'f32le-interleaved',source_settings:{fixture:'SIMULATED_SOCKET_CLIENT_NOT_REAL_MIC'}})));
  await assert.rejects(req(clients[1],'pilot:chunk',{meeting_id:id,track_id:tracks[0].track_id,sequence:0,first_sample:0,pcm:Buffer.alloc(6400)}),/grant/);
  await Promise.all(clients.map((s,i)=>{const pcm=Buffer.alloc(6400);for(let n=0;n<1600;n++)pcm.writeFloatLE((i+1)/10,n*4);return req(s,'pilot:chunk',{meeting_id:id,track_id:tracks[i].track_id,sequence:0,first_sample:0,pcm});}));
  for(const [i,s]of clients.entries())s.on('pilot:flush-request',()=>void req(s,'pilot:flush',{meeting_id:id,track_id:tracks[i].track_id,final_sample:1600,final_sequence:1}).catch(()=>{}));
  await req(clients[0],'pilot:end',{meeting_id:id});await wait(()=>store.required(id).job.status==='FAILED');await req(clients[0],'pilot:end',{meeting_id:id});assert.equal(enqueued,1);
  for(const [i,x]of tracks.entries()){const r=await fetch(`${origin}/pilot/${id}/audio/${x.track_id}`,{headers:{'x-technical-identity':`fixture${i}`}});assert.equal(r.status,i===0?200:403);if(!i)assert.equal((await r.arrayBuffer()).byteLength,6444);}
  assert.equal((await fetch(`${origin}/pilot/${id}/audio/${tracks[0].track_id}`,{headers:{'x-technical-identity':'fixture1'}})).status,403);
  assert.equal((await fetch(`${origin}/pilot/${id}/export.zip`)).status,401);
  assert.equal((await fetch(`${origin}/pilot/${id}/export.zip`,{headers:{'x-technical-identity':'fixture1'}})).status,403);
  assert.equal((await fetch(`${origin}/pilot/${id}/transcripts`,{headers:{'x-technical-identity':'fixture1'}})).status,403);
  // Live S01 transcript is readable by every meeting participant (call UI); post-meeting outputs are not.
  assert.equal((await fetch(`${origin}/pilot/${id}/streaming`,{headers:{'x-technical-identity':'fixture1'}})).status,200);
  assert.equal((await fetch(`${origin}/pilot/${id}/clock-audio/${tracks[0].track_id}?first=0&last=0`,{headers:{'x-technical-identity':'fixture1'}})).status,403);
  assert.equal((await fetch(`${origin}/pilot/${id}/ml/snapshot`,{method:'POST',headers:{'x-technical-identity':'fixture0'}})).status,401);
  const zip=await fetch(`${origin}/pilot/${id}/export.zip`,{headers:{'x-technical-identity':'fixture0'}});assert.equal(zip.status,200);const bytes=Buffer.from(await zip.arrayBuffer());for(const x of tracks)assert.ok(bytes.includes(Buffer.from(`audio/${x.track_id}/original.wav`)));assert.ok(bytes.includes(Buffer.from('artifact_manifest.json')));assert.equal(store.report(id).valid_participant_count,6);
});
