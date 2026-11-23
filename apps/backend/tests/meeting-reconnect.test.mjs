// Regression tests for "everyone ends up alone in their own call after 1-2 minutes":
// session-store outages, host network blips and socket reconnects must keep one shared room.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import express from 'express';
import session from 'express-session';
import {Server} from 'socket.io';
import {io as client} from '../../frontend/node_modules/socket.io-client/build/esm-debug/index.js';
import {registerMeetingHandlers, HOST_RECONNECT_GRACE_MS} from '../websocket/meetingHandlers.js';
import {createSessionRefresh, isMissingSessionError} from '../websocket/sessionRefresh.js';
import {redisReconnectDelay} from '../config/redisConnect.js';
import {createSocketReconnectPolicy} from '../../frontend/src/components/meeting/connectionRecovery.js';

const silent={warn(){},info(){}};
const meeting={owner:{emailId:'host@example.test'},participants:['host@example.test','a@example.test','b@example.test']};

// ---------- unit: session refresh middleware ----------
function fakeSocket(reloadImpl){
  const s={id:'sock-1',disconnected:false,saves:0,
    disconnect(){this.disconnected=true;},
    request:{session:null}};
  s.request.session={reload:(cb)=>reloadImpl(cb),save:(cb)=>{s.saves++;cb?.();}};
  return s;
}

test('session refresh passes packets through and touches the session when the store is healthy',()=>{
  const s=fakeSocket(cb=>cb());let passed=0;
  createSessionRefresh(s,{log:silent})(['meeting:ice'],()=>passed++);
  assert.equal(passed,1);assert.equal(s.saves,1);assert.equal(s.disconnected,false);
});

test('a temporary store error (Redis reconnecting) keeps the socket connected and the packet flowing',()=>{
  const s=fakeSocket(cb=>cb(new Error('The client is closed')));const warnings=[];let passed=0;
  const mw=createSessionRefresh(s,{log:{warn:m=>warnings.push(m)},logEveryMs:30000,now:()=>1000});
  for(let i=0;i<50;i++)mw(['meeting:ice'],()=>passed++);
  assert.equal(passed,50);
  assert.equal(s.disconnected,false);
  assert.equal(warnings.length,1,'store errors are logged at most once per interval');
});

test('a session that no longer exists (logged out/expired) ends the socket',()=>{
  const s=fakeSocket(cb=>cb(new Error('failed to load session')));let passed=0;
  createSessionRefresh(s,{log:silent})(['meeting:chat'],()=>passed++);
  assert.equal(passed,0);assert.equal(s.disconnected,true);
  assert.equal(isMissingSessionError(new Error('failed to load session')),true);
  assert.equal(isMissingSessionError(new Error('connect ECONNREFUSED')),false);
});

test('a socket without a session is disconnected instead of throwing',()=>{
  const s={id:'x',disconnected:false,disconnect(){this.disconnected=true;},request:{}};
  assert.doesNotThrow(()=>createSessionRefresh(s,{log:silent})([],()=>{}));
  assert.equal(s.disconnected,true);
});

// ---------- unit: redis reconnect policy ----------
test('redis falls back to memory sessions when never reachable, but always retries after it was ready',()=>{
  assert.equal(redisReconnectDelay(0,false),false);
  assert.equal(redisReconnectDelay(5,false),false);
  assert.equal(redisReconnectDelay(0,true),100);
  assert.equal(redisReconnectDelay(3,true),800);
  assert.equal(redisReconnectDelay(1000,true),5000);
});

// ---------- unit: host grace period ----------
function environment({graceMs=HOST_RECONNECT_GRACE_MS}={}){
  const broadcasts=[],timers=[],logs=[];
  const io={sockets:{adapter:{rooms:new Map()},sockets:new Map()},
    to:room=>({emit:(event,payload)=>broadcasts.push({room,event,payload,from:'server'})})};
  const setTimer=(fn,ms)=>{const t={fn,ms,cleared:false};timers.push(t);return t;};
  const clearTimer=t=>{t.cleared=true;};
  function socket(id,email){
    const handlers=new Map(),sent=[];
    const s={id,connected:true,data:{},rooms:new Set([id]),sent,
      request:{session:{user:{emailId:email}}},
      on:(event,fn)=>handlers.set(event,fn),emit:(event,payload)=>sent.push({event,payload}),
      to:room=>({emit:(event,payload)=>broadcasts.push({room,event,payload,from:id})}),
      join(room){this.rooms.add(room);if(!io.sockets.adapter.rooms.has(room))io.sockets.adapter.rooms.set(room,new Set());io.sockets.adapter.rooms.get(room).add(id);},
      leave(room){this.rooms.delete(room);io.sockets.adapter.rooms.get(room)?.delete(id);},
      fire:(event,payload)=>handlers.get(event)?.(payload),
      drop(reason='transport close'){this.connected=false;handlers.get('disconnect')?.(reason);io.sockets.sockets.delete(id);}};
    io.sockets.sockets.set(id,s);
    registerMeetingHandlers(io,s,async()=>meeting,{hostGraceMs:graceMs,setTimer,clearTimer,log:{warn:m=>logs.push(m)}});
    return s;
  }
  const ended=()=>broadcasts.filter(b=>b.event==='meeting:ended-by-host');
  const pending=()=>timers.filter(t=>!t.cleared&&!t.fired);
  const fire=t=>{t.fired=true;t.fn();};
  return {io,socket,broadcasts,timers,logs,ended,pending,fire};
}

test('a host network blip does not end the meeting for everyone',async()=>{
  const e=environment();
  const host=e.socket('h1','host@example.test'),a=e.socket('a1','a@example.test');
  await host.fire('meeting:join','room-a');await a.fire('meeting:join','room-a');
  host.drop('transport close');
  assert.equal(e.ended().length,0,'no immediate meeting end on disconnect');
  assert.ok(e.broadcasts.some(b=>b.event==='meeting:peer-left'&&b.payload.socketId==='h1'));
  assert.equal(e.pending().length,1);
  assert.equal(e.pending()[0].ms,HOST_RECONNECT_GRACE_MS);
  // Host's page reconnects with a new socket id and rejoins before the grace period ends.
  const host2=e.socket('h2','host@example.test');
  await host2.fire('meeting:join','room-a');
  assert.equal(e.pending().length,0,'grace timer cancelled by the host rejoining');
  assert.equal(e.ended().length,0);
  assert.equal(host2.sent.at(-1).event,'meeting:joined');
  assert.deepEqual(host2.sent.at(-1).payload.peers.map(p=>p.socketId),['a1']);
  assert.ok(e.broadcasts.some(b=>b.event==='meeting:peer-joined'&&b.payload.socketId==='h2'),'others re-offer to the rejoined host');
});

test('a host who stays gone past the grace period ends the meeting',async()=>{
  const e=environment();
  const host=e.socket('h1','host@example.test'),a=e.socket('a1','a@example.test');
  await host.fire('meeting:join','room-a');await a.fire('meeting:join','room-a');
  host.drop('ping timeout');
  e.fire(e.pending()[0]);
  assert.equal(e.ended().length,1);
  assert.equal(e.ended()[0].room,'meeting:room-a');
  assert.equal(e.ended()[0].payload.meetingId,'room-a');
});

test('if the host already rejoined when the timer fires, the meeting continues',async()=>{
  const e=environment();
  const host=e.socket('h1','host@example.test');e.socket('a1','a@example.test');
  await host.fire('meeting:join','room-a');await e.io.sockets.sockets.get('a1').fire('meeting:join','room-a');
  host.drop();
  const timer=e.pending()[0];
  const host2=e.socket('h2','host@example.test');
  // Simulate a race: host is back in the room but the timer callback still runs.
  host2.join('meeting:room-a');host2.data.isMeetingHost=true;
  e.fire(timer);
  assert.equal(e.ended().length,0);
});

test('a host who explicitly leaves still ends the meeting immediately',async()=>{
  const e=environment();
  const host=e.socket('h1','host@example.test'),a=e.socket('a1','a@example.test');
  await host.fire('meeting:join','room-a');await a.fire('meeting:join','room-a');
  host.fire('meeting:leave','room-a');
  assert.equal(e.ended().length,1);
  assert.equal(e.pending().length,0);
});

test('switching the same socket to another room does not leave an old-room host grace timer',async()=>{
  const e=environment();
  const host=e.socket('h1','host@example.test'),a=e.socket('a1','a@example.test');
  await host.fire('meeting:join','room-a');
  await a.fire('meeting:join','room-a');
  await host.fire('meeting:join','room-b');
  assert.equal(e.pending().length,0,'room switch must not create an old-room host timeout');
  assert.equal(e.ended().length,0,'room switch must not end the original meeting');
  assert.equal(host.rooms.has('meeting:room-a'),false);
  assert.equal(host.rooms.has('meeting:room-b'),true);
  assert.equal(a.rooms.has('meeting:room-a'),true);
});

test('a participant disconnect never ends the meeting and is logged with its reason',async()=>{
  const e=environment();
  const host=e.socket('h1','host@example.test'),a=e.socket('a1','a@example.test');
  await host.fire('meeting:join','room-a');await a.fire('meeting:join','room-a');
  a.drop('io server disconnect');
  assert.equal(e.ended().length,0);assert.equal(e.pending().length,0);
  assert.ok(e.logs.some(l=>l.includes('a@example.test')&&l.includes('io server disconnect')));
});

test('several participants dropping and rejoining all end up back in one shared room',async()=>{
  const e=environment();
  const host=e.socket('h1','host@example.test'),a=e.socket('a1','a@example.test'),b=e.socket('b1','b@example.test');
  for(const s of [host,a,b])await s.fire('meeting:join','room-a');
  a.drop();b.drop();host.drop();
  const host2=e.socket('h2','host@example.test'),a2=e.socket('a2','a@example.test'),b2=e.socket('b2','b@example.test');
  for(const s of [a2,b2,host2])await s.fire('meeting:join','room-a');
  assert.deepEqual([...e.io.sockets.adapter.rooms.get('meeting:room-a')].sort(),['a2','b2','h2']);
  assert.deepEqual(host2.sent.at(-1).payload.peers.map(p=>p.socketId).sort(),['a2','b2']);
  assert.equal(e.ended().length,0);
});

// ---------- integration: real socket.io + express-session store outage ----------
class FlakyStore extends session.Store{
  constructor(){super();this.data=new Map();this.failing=false;}
  get(sid,cb){if(this.failing)return cb(new Error('The client is closed'));const v=this.data.get(sid);cb(null,v?JSON.parse(v):null);}
  set(sid,sess,cb){if(this.failing)return cb?.(new Error('The client is closed'));this.data.set(sid,JSON.stringify(sess));cb?.();}
  destroy(sid,cb){this.data.delete(sid);cb?.();}
  touch(sid,sess,cb){cb?.();}
}

async function startServer(){
  const store=new FlakyStore();
  const sessionMiddleware=session({store,secret:'test',resave:false,saveUninitialized:false,name:'AuthCookie'});
  const app=express();app.use(sessionMiddleware);
  app.get('/login/:email',(req,res)=>{req.session.user={emailId:req.params.email};res.send('ok');});
  const http=createServer(app);
  const io=new Server(http);
  io.engine.use(sessionMiddleware);
  io.use((socket,next)=>socket.request.session?.user?next():next(new Error('Not authorized')));
  io.on('connect',socket=>{
    socket.use(createSessionRefresh(socket,{log:silent}));
    registerMeetingHandlers(io,socket,async()=>meeting,{log:silent});
  });
  await new Promise(r=>http.listen(0,'127.0.0.1',r));
  const url=`http://127.0.0.1:${http.address().port}`;
  const login=async email=>{const r=await fetch(`${url}/login/${email}`);return r.headers.get('set-cookie').split(';')[0];};
  const connect=async email=>{
    const cookie=await login(email);
    const c=client(url,{transports:['websocket'],extraHeaders:{cookie},reconnection:false,forceNew:true});
    await new Promise((res,rej)=>{c.once('connect',res);c.once('connect_error',rej);});
    return {c,cookie};
  };
  const close=()=>new Promise(r=>{io.close();http.close(()=>r());});
  return {store,connect,close,io};
}
const waitFor=(c,event,pred,ms=2000)=>new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error(`timeout waiting for ${event}`)),ms);const h=(...a)=>{if(!pred(...a))return;clearTimeout(t);c.off(event,h);res(a);};c.on(event,h);});
const once=(c,event,ms=2000)=>new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error(`timeout waiting for ${event}`)),ms);c.once(event,(...a)=>{clearTimeout(t);res(a);});});

test('integration: a session store outage mid-call keeps everyone connected and talking',async()=>{
  const srv=await startServer();
  try{
    const host=(await connect(srv,'host@example.test')).c;
    const a=(await connect(srv,'a@example.test')).c;
    host.emit('meeting:join','room-a');await once(host,'meeting:joined');
    const peerJoined=once(host,'meeting:peer-joined');
    a.emit('meeting:join','room-a');await once(a,'meeting:joined');await peerJoined;
    let disconnected=false;a.on('disconnect',()=>{disconnected=true;});host.on('disconnect',()=>{disconnected=true;});
    srv.store.failing=true; // Redis connection dropped
    for(let i=0;i<20;i++)a.emit('meeting:ice',{to:host.id,candidate:{candidate:`c${i}`}});
    const chat=waitFor(host,'meeting:chat',m=>m.text==='still here?');
    a.emit('meeting:chat','still here?');
    assert.equal((await chat)[0].text,'still here?');
    srv.store.failing=false; // Redis back
    const chat2=waitFor(a,'meeting:chat',m=>m.text==='yes');
    host.emit('meeting:chat','yes');
    assert.equal((await chat2)[0].text,'yes');
    assert.equal(disconnected,false);
    host.close();a.close();
  }finally{await srv.close();}
});

test('integration: after a server-side disconnect the client reconnects, rejoins and peers re-pair',async()=>{
  const srv=await startServer();
  try{
    const host=(await connect(srv,'host@example.test')).c;
    const a=(await connect(srv,'a@example.test')).c;
    host.emit('meeting:join','room-a');await once(host,'meeting:joined');
    a.emit('meeting:join','room-a');await once(a,'meeting:joined');
    // Mirror MeetingRoom.jsx: rejoin on every connect, follow the reconnect policy on disconnect.
    const policy=createSocketReconnectPolicy({baseDelayMs:10});
    a.on('connect',()=>a.emit('meeting:join','room-a'));
    a.on('meeting:joined',()=>policy.onJoined());
    a.on('disconnect',reason=>{const d=policy.onDisconnect(reason);if(d.action==='reconnect')setTimeout(()=>a.connect(),d.delayMs);});
    const oldId=a.id;
    const peerLeft=waitFor(host,'meeting:peer-left',p=>p.socketId===oldId);
    const peerJoined=waitFor(host,'meeting:peer-joined',p=>p.socketId!==oldId);
    const [[reason]]=await Promise.all([once(a,'disconnect'),Promise.resolve(srv.io.sockets.sockets.get(oldId).disconnect(true))]);
    assert.equal(reason,'io server disconnect');
    assert.equal((await peerLeft)[0].socketId,oldId);
    const [joinedPeer]=await peerJoined;
    assert.notEqual(joinedPeer.socketId,oldId);
    assert.equal(joinedPeer.name,'a@example.test');
    assert.equal(policy.attempts,0,'counter reset after rejoining');
    const chat=once(host,'meeting:chat');a.emit('meeting:chat','back');
    assert.equal((await chat)[0].text,'back');
    host.close();a.close();
  }finally{await srv.close();}
});

test('integration: a logged-out session is disconnected and cannot sneak back in',async()=>{
  const srv=await startServer();
  try{
    const {c:a,cookie}=await connect(srv,'a@example.test');
    a.emit('meeting:join','room-a');await once(a,'meeting:joined');
    const sid=decodeURIComponent(cookie.split('=')[1]).slice(2).split('.')[0];
    srv.store.data.delete(sid); // user logged out in another tab
    const disc=once(a,'disconnect');a.emit('meeting:chat','hi');
    assert.equal((await disc)[0],'io server disconnect');
    a.connect();
    const [err]=await once(a,'connect_error');
    assert.equal(err.message,'Not authorized');
    a.close();
  }finally{await srv.close();}
});

async function connect(srv,email){return srv.connect(email);}
