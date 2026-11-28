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
test('new multi-participant rooms select S02 without solo flags and existing rooms keep their source',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'mia-default-live-asr-'));
  const owner='host@example.test', guest='guest@example.test', id=randomUUID(), existingId=randomUUID();
  const app=express(), server=createServer(app), io=new Server(server);
  const store=new CaptureStore(directory);
  store.configure(existingId,owner,[owner,guest]);
  const meeting={captureMode:'MULTITRACK',owner:{emailId:owner},participants:[owner,guest],
    primaryStreaming:true,micCapacity:2};
  io.use((socket,next)=>{socket.request.session={user:{emailId:socket.handshake.auth.email}};next();});
  const pilot=installMultiTrack(app,io,{enabled:true,root:directory,store,serverMicCapacity:2,
    getMeeting:async()=>meeting,transcriptAccess:false});
  io.on('connection',pilot.register);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const connect=email=>client(origin,{auth:{email},transports:['websocket'],forceNew:true});
  const sockets=[owner,guest].map(connect);
  t.after(async()=>{
    for(const socket of sockets)socket.disconnect();
    await new Promise(resolve=>io.close(resolve));
    await pilot.close();
    fs.rmSync(directory,{recursive:true,force:true,maxRetries:5});
  });
  await Promise.all(sockets.map(socket=>new Promise(resolve=>socket.once('connect',resolve))));
  for(const socket of sockets){
    const joined=await req(socket,'pilot:join',{meeting_id:id});
    assert.equal(joined.status.s02_only,true);
  }
  assert.equal(store.liveTranscriptWorker(id),store.s02Streaming);
  const existing=connect(owner);
  sockets.push(existing);
  await new Promise(resolve=>existing.once('connect',resolve));
  assert.equal((await req(existing,'pilot:join',{meeting_id:existingId})).status.s02_only,false);
  assert.equal(store.liveTranscriptWorker(existingId),store.streaming);
});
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
  const status=async()=> (await fetch(`${origin}/pilot/${id}/status`,{headers:{'x-technical-identity':'fixture0'}})).json();
  assert.deepEqual((await status()).voice_sessions,[]);
  await req(clients[0],'pilot:approve-turn',{meeting_id:id,turn_id:probe.turn_id});
  await assert.rejects(req(clients[2],'pilot:capture-start-failed',{meeting_id:id,turn_id:probe.turn_id}),/grant/);
  await req(clients[1],'pilot:capture-start-failed',{meeting_id:id,turn_id:probe.turn_id});
  let snapshot=await status();
  assert.deepEqual(snapshot.voice_sessions,[clients[1].id]);
  assert.deepEqual(snapshot.audible_sessions,[]);
  assert.deepEqual(snapshot.recording_failures,[emails[1]]);
  const revoked=await req(clients[1],'pilot:start',{meeting_id:id,turn_id:probe.turn_id,consent:true,sample_rate:16000,channels:1,format:'f32le-interleaved',source_settings:{fixture:true}});
  assert.deepEqual((await status()).audible_sessions,[clients[1].id]);
  await req(clients[1],'pilot:capture-failed',{meeting_id:id,track_id:revoked.track_id,reason:'Capture storage quota'});
  snapshot=await status();
  assert.deepEqual(snapshot.audible_sessions,[]);
  assert.deepEqual(snapshot.voice_sessions,[clients[1].id]);
  await req(clients[0],'pilot:end-turn',{meeting_id:id,turn_id:probe.turn_id});
  assert.deepEqual((await status()).voice_sessions,[]);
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

test('ACK recovery rotates only the bound open-mic track and retains committed PCM', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mia-ack-recovery-'));
  const id = randomUUID();
  const emails = ['host@example.test', 'guest@example.test'];
  const app = express(), server = createServer(app), io = new Server(server);
  const store = new CaptureStore(root);
  const meeting = { captureMode: 'MULTITRACK', owner: { emailId: emails[0] }, participants: emails,
    primaryStreaming: false, micCapacity: 2 };
  io.use((socket, next) => {
    socket.request.session = { user: { emailId: socket.handshake.auth.email } };
    next();
  });
  const pilot = installMultiTrack(app, io, {
    enabled: true, root, store, serverMicCapacity: 2, getMeeting: async () => meeting,
    jobs: { enqueue() {} },
  });
  io.on('connection', pilot.register);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const sockets = emails.map(email => client(origin, { auth: { email }, transports: ['websocket'], forceNew: true }));
  t.after(async () => {
    for (const socket of sockets) socket.disconnect();
    await new Promise(resolve => io.close(resolve));
    await pilot.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await Promise.all(sockets.map(socket => new Promise(resolve => socket.once('connect', resolve))));
  const [host, guest] = sockets;
  const call = (socket, event, payload = {}) => req(socket, event, { meeting_id: id, ...payload });
  await Promise.all(sockets.map(socket => call(socket, 'pilot:join')));
  const start = (socket, turn) => call(socket, 'pilot:start', {
    turn_id: turn.turn_id, consent: true, sample_rate: 16000, channels: 1,
    format: 'f32le-interleaved', source_settings: { fixture: true },
  });
  const pcm = Buffer.alloc(6400);
  const commit = (socket, track, sequence = 0) => call(socket, 'pilot:chunk', {
    track_id: track.track_id, sequence, first_sample: sequence * 1600, pcm,
  });
  const [hostTurn, guestTurn] = await Promise.all(sockets.map(socket => call(socket, 'pilot:open-mic')));
  const [hostTrack, failed] = await Promise.all([start(host, hostTurn), start(guest, guestTurn)]);
  await Promise.all([commit(host, hostTrack), commit(guest, failed)]);
  const socketId = guest.id;

  const recover = (socket, track) => call(socket, 'pilot:recover-capture', { track_id: track.track_id });
  await assert.rejects(recover(host, failed), /Unauthorized track\/epoch reassignment/);
  const [replacement, retry] = await Promise.all([recover(guest, failed), recover(guest, failed)]);
  assert.equal(replacement.approved, true);
  assert.equal(retry.turn_id, replacement.turn_id);
  const fresh = await start(guest, replacement);
  assert.notEqual(fresh.track_id, failed.track_id);
  assert.equal(fresh.recording_epoch, failed.recording_epoch + 1);
  assert.equal(guest.id, socketId);
  await assert.rejects(commit(guest, failed, 1), /grant/);
  await Promise.all([commit(guest, fresh), commit(host, hostTrack, 1)]);
  const room = store.required(id);
  const original = room.tracks.find(track => track.track_id === failed.track_id);
  assert.equal(original.bytes, pcm.length);
  assert.equal(original.failure, 'pilot:chunk: acknowledgement timeout');
  assert.equal(original.chunks.get(0).byte_count, pcm.length);
  assert.equal(room.tracks.find(track => track.track_id === fresh.track_id).bytes, pcm.length);

  // If the user mutes before using a replacement grant, it is released even when its ACK was lost.
  const unused = await recover(guest, fresh);
  await call(guest, 'pilot:end-turn', { turn_id: replacement.turn_id });
  await assert.rejects(start(guest, unused), /grant/);
  await assert.rejects(recover(guest, fresh), /no longer active/);
  await call(host, 'pilot:flush', { track_id: hostTrack.track_id, final_sample: 3200, final_sequence: 2 });
  await call(host, 'pilot:end');
  await wait(() => room.phase === 'FINALIZED');
  assert.equal(room.tracks.find(track => track.track_id === hostTrack.track_id).integrity.status, 'COMPLETE');
  assert.equal(original.integrity.status, 'INCOMPLETE');
  assert.equal(original.recovery.runs[0].sample_count, 1600);
  await assert.rejects(recover(guest, failed), /Meeting is closed/);
});
