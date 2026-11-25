import test from 'node:test';
import assert from 'node:assert/strict';
import {registerMeetingHandlers} from '../websocket/meetingHandlers.js';
import {createMeetingJoin} from '../controllers/meetingJoin.js';

const meeting={
  owner:{emailId:'owner@example.test'},
  user:{emailId:'guest@example.test'},
  participants:[
    'owner@example.test',
    'guest@example.test',
    'p3@example.test',
    'p4@example.test',
    'p5@example.test',
    'p6@example.test',
  ],
  password:'hashed',
};
function environment({mediaServer={
  join:async({meetingId,identity})=>({routerRtpCapabilities:{meetingId,identity}}),
  leave(){},
}}={}){
  const broadcasts=[];
  const io={sockets:{adapter:{rooms:new Map()},sockets:new Map()},
    to:room=>({emit:(event,payload)=>broadcasts.push({room,event,payload})})};
  function socket(id,email){
    const handlers=new Map(),sent=[];
    const s={id,connected:true,data:{},rooms:new Set([id]),sent,
      request:{session:{user:{emailId:email}}},
      on:(event,fn)=>handlers.set(event,fn),emit:(event,payload)=>sent.push({event,payload}),
      to:room=>({emit:(event,payload)=>broadcasts.push({room,event,payload})}),
      join(room){this.rooms.add(room);if(!io.sockets.adapter.rooms.has(room))io.sockets.adapter.rooms.set(room,new Set());io.sockets.adapter.rooms.get(room).add(id);},
      leave(room){this.rooms.delete(room);io.sockets.adapter.rooms.get(room)?.delete(id);},
      fire:(event,payload)=>handlers.get(event)?.(payload)};
    io.sockets.sockets.set(id,s);
    registerMeetingHandlers(io,s,async id=>{if(id!=='room-a')throw Error('missing');return meeting;},{mediaServer});
    return s;
  }
  return {io,socket,broadcasts};
}

test('non-members cannot join or forward an SDP offer',async()=>{
  const e=environment(),s=e.socket('outsider','outsider@example.test');
  await s.fire('meeting:join','room-a');
  s.fire('meeting:offer',{type:'offer'});
  assert.equal(s.rooms.has('meeting:room-a'),false);
  assert.equal(s.sent[0].event,'meeting:error');
  assert.equal(e.broadcasts.length,0);
});
test('authorized members join the server media room and cannot signal peer media',async()=>{
  const e=environment(),owner=e.socket('owner','owner@example.test'),guest=e.socket('guest','guest@example.test');
  await owner.fire('meeting:join','room-a');await guest.fire('meeting:join','room-a');
  assert.deepEqual(guest.sent.find(x=>x.event==='meeting:joined').payload.media,{
    routerRtpCapabilities:{meetingId:'room-a',identity:'guest@example.test'},
  });
  const before=e.broadcasts.length;
  guest.fire('meeting:offer',{type:'offer'});
  assert.equal(e.broadcasts.length,before);
  const count=e.broadcasts.length;
  guest.fire('meeting:leave','another-room');assert.equal(e.broadcasts.length,count);
  guest.fire('meeting:leave','room-a');assert.equal(guest.data.meetingRoom,undefined);
  const after=e.broadcasts.length;guest.fire('meeting:offer',{});assert.equal(e.broadcasts.length,after);
});
test('up to six participants can join a server media room and a seventh socket is rejected',async()=>{
  const e=environment();
  const emails=['owner@example.test','guest@example.test','p3@example.test','p4@example.test','p5@example.test','p6@example.test'];
  const sockets=[];
  for(let i=0;i<emails.length;i++){
    const sock=e.socket(`s-${i+1}`,emails[i]);
    await sock.fire('meeting:join','room-a');
    assert.equal(sock.rooms.has('meeting:room-a'),true);
    sockets.push(sock);
  }
  // Client SDP is no longer forwarded by the application server.
  sockets[0].fire('meeting:offer',{to:'s-4',offer:{type:'offer',sdp:'v=0'}});
  assert.equal(sockets[3].sent.some(m=>m.event==='meeting:offer'),false);
  assert.equal(sockets[2].sent.some(m=>m.event==='meeting:offer'),false);

  const seventh=e.socket('s-7','owner@example.test');
  await seventh.fire('meeting:join','room-a');
  assert.equal(seventh.rooms.has('meeting:room-a'),false);
  assert.match(seventh.sent.at(-1).payload.message,/6 connected/);
});
test('a failed meeting lookup produces a safe error instead of a rejected promise',async()=>{
  const s=environment().socket('one','owner@example.test');
  await assert.doesNotReject(()=>s.fire('meeting:join','missing'));
  assert.equal(s.sent.at(-1).event,'meeting:error');
});
test('an unavailable SFU prevents joining the application room',async()=>{
  const e=environment({mediaServer:{join:async()=>{throw Error('mediasoup worker unavailable');},leave(){}}});
  const s=e.socket('owner','owner@example.test');
  await assert.doesNotReject(()=>s.fire('meeting:join','room-a'));
  assert.equal(s.rooms.has('meeting:room-a'),false);
  assert.equal(s.sent.at(-1).event,'meeting:error');
  assert.match(s.sent.at(-1).payload.message,/mediasoup worker unavailable/);
});
test('the same account cannot create a duplicate live socket in one meeting',async()=>{
  const e=environment();
  const first=e.socket('owner-1','owner@example.test');
  const duplicate=e.socket('owner-2','OWNER@example.test');
  await first.fire('meeting:join','room-a');
  await duplicate.fire('meeting:join','room-a');
  assert.equal(first.rooms.has('meeting:room-a'),true);
  assert.equal(duplicate.rooms.has('meeting:room-a'),false);
  assert.match(duplicate.sent.at(-1).payload.message,/already connected/i);
});
test('email matching is case-insensitive and host leave ends the shared room',async()=>{
  const e=environment();
  const host=e.socket('host','OWNER@EXAMPLE.TEST');
  const guest=e.socket('guest','guest@example.test');
  await host.fire('meeting:join','room-a');
  await guest.fire('meeting:join','room-a');
  const hostJoined=host.sent.find((entry)=>entry.event==='meeting:joined');
  assert.equal(hostJoined.payload.isHost,true);
  guest.fire('meeting:leave','room-a');
  assert.equal(e.broadcasts.some((entry)=>entry.event==='meeting:ended-by-host'),false);
  host.fire('meeting:leave','room-a');
  assert.equal(e.broadcasts.some((entry)=>entry.event==='meeting:ended-by-host'),true);
});

function response(){return {statusCode:200,status(value){this.statusCode=value;return this;},json(value){this.body=value;return this;}};}
function joinHandler(comparePassword,claimParticipant=async()=>{}){
  return createMeetingJoin({getMeeting:async()=>({...meeting,user:{emailId:''},participants:['owner@example.test']}),claimParticipant,
    comparePassword,validUUID:x=>x,validPassword:x=>x});
}
test('a wrong password never claims a slot or mutates the session',async()=>{
  let claimed=false;const req={session:{user:{emailId:'new@example.test'}},body:{meetId:'room-a',password:'wrong1'}},res=response();
  await joinHandler(async()=>false,async()=>{claimed=true;})(req,res);
  assert.equal(res.statusCode,403);assert.equal(claimed,false);assert.equal(req.session.user.meetId,undefined);
});
test('a valid password claims the participant before committing session membership',async()=>{
  const req={session:{user:{emailId:'new@example.test'}},body:{meetId:'room-a',password:'valid1'}},res=response();
  await joinHandler(async()=>true,async()=>{assert.equal(req.session.user.meetId,undefined);})(req,res);
  assert.equal(res.statusCode,200);assert.equal(req.session.user.meetId,'room-a');
});
test('a simultaneous room claim cannot grant membership after the slot is full',async()=>{
  const req={session:{user:{emailId:'new@example.test'}},body:{meetId:'room-a',password:'valid1'}},res=response();
  await joinHandler(async()=>true,async()=>{throw Object.assign(Error('full'),{code:'MEETING_FULL'});})(req,res);
  assert.equal(res.statusCode,409);assert.equal(req.session.user.meetId,undefined);
});
