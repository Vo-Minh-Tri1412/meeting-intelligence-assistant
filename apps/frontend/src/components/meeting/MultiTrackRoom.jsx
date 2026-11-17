import {useEffect,useRef,useState} from 'react';
import {useParams,useNavigate} from 'react-router-dom';
import {io} from 'socket.io-client';
import {MultiTrackCapture,request} from '../../hooks/multiTrackCapture.js';
import {useAuth} from '../conextAPI/authContext';
import './MultiTrackRoom.css';
const origin=import.meta.env.VITE_API_BASE_URL||(['3000','5173'].includes(location.port)?`${location.protocol}//${location.hostname}:8000`:location.origin);
function Remote({stream,name}){const ref=useRef();useEffect(()=>{if(ref.current)ref.current.srcObject=stream;},[stream]);return <figure><video ref={ref} autoPlay playsInline style={{maxWidth:260}}/><figcaption>{name}</figcaption></figure>;}
export default function MultiTrackRoom(){
  const {meetingId}=useParams(),navigate=useNavigate(),{loggedIn}=useAuth();
  const socket=useRef(),media=useRef(),capture=useRef(),peers=useRef(new Map()),local=useRef(),rtc=useRef({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});
  const [enabled,setEnabled]=useState(false),[joined,setJoined]=useState(false),[status,setStatus]=useState(),[recording,setRecording]=useState({phase:'IDLE'}),[consent,setConsent]=useState(false),[roster,setRoster]=useState(''),[error,setError]=useState(''),[remotes,setRemotes]=useState([]),[transcripts,setTranscripts]=useState();
  useEffect(()=>{
    if(!loggedIn){navigate('/login');return;}
    const s=io(origin,{withCredentials:true});socket.current=s;
    const refresh=()=>setRemotes([...peers.current.values()].map(p=>({id:p.id,name:p.name,stream:p.stream})));
    const create=(id,name)=>{
      if(peers.current.has(id))return peers.current.get(id);
      const p={id,name,pending:[]};p.pc=new RTCPeerConnection(rtc.current);
      media.current?.getTracks().forEach(t=>p.pc.addTrack(t,media.current));
      p.pc.ontrack=e=>{p.stream=e.streams[0];refresh();};p.pc.onicecandidate=e=>{if(e.candidate)void request(s,'pilot:signal',{meeting_id:meetingId,to:id,signal:{candidate:e.candidate.toJSON()}}).catch(e=>setError(e.message));};
      peers.current.set(id,p);return p;
    };
    const offer=async({id,name})=>{const p=create(id,name);const d=await p.pc.createOffer();await p.pc.setLocalDescription(d);await request(s,'pilot:signal',{meeting_id:meetingId,to:id,signal:{description:p.pc.localDescription.toJSON()}});};
    s.on('pilot:config',c=>{setEnabled(c.enabled);if(c.rtc)rtc.current=c.rtc;if(!c.enabled)setError('Multi-track capture is disabled on the server.');});
    s.on('pilot:status',setStatus);
    // Existing members initiate toward the newcomer; newcomer receives answers/offers only.
    s.on('pilot:peer-joined',p=>void offer(p).catch(e=>setError(e.message)));
    s.on('pilot:signal',async({from,name,signal})=>{try{const p=create(from,name);if(signal.description){await p.pc.setRemoteDescription(signal.description);for(const c of p.pending.splice(0))await p.pc.addIceCandidate(c);if(signal.description.type==='offer'){await p.pc.setLocalDescription(await p.pc.createAnswer());await request(s,'pilot:signal',{meeting_id:meetingId,to:from,signal:{description:p.pc.localDescription.toJSON()}});}}else if(signal.candidate){if(p.pc.remoteDescription)await p.pc.addIceCandidate(signal.candidate);else if(p.pending.length<64)p.pending.push(signal.candidate);else throw Error('ICE queue limit');}}catch(e){setError(e.message);}});
    s.on('pilot:peer-left',({id})=>{peers.current.get(id)?.pc.close();peers.current.delete(id);refresh();});
    s.on('pilot:flush-request',()=>void capture.current?.stop().catch(e=>setError(e.message)));
    s.on('disconnect',()=>{setJoined(false);setConsent(false);capture.current?.fail('Connection lost; old epoch incomplete. Rejoin and authorize a new epoch.');capture.current?.dispose();for(const p of peers.current.values())p.pc.close();peers.current.clear();refresh();});
    s.on('connect_error',e=>setError(e.message));
    return ()=>{capture.current?.dispose();s.disconnect();media.current?.getTracks().forEach(t=>t.stop());for(const p of peers.current.values())p.pc.close();peers.current.clear();};
  },[meetingId,loggedIn,navigate]);
  useEffect(()=>{if(!enabled)return;let active=true;const poll=setInterval(()=>{fetch(`${origin}/pilot/${meetingId}/status`,{credentials:'include'}).then(async r=>{if(r.ok&&active)setStatus(await r.json());}).catch(e=>{if(active)setError(e.message);});},2000);return()=>{active=false;clearInterval(poll);};},[enabled,meetingId]);
  const act=fn=>async()=>{try{setError('');await fn();}catch(e){setError(e.message);}};
  useEffect(()=>{if(!status?.export_available)return;let active=true;fetch(`${origin}/pilot/${meetingId}/transcripts`,{credentials:'include'}).then(async r=>{if(!r.ok)throw Error('Unable to load transcripts');if(active)setTranscripts(await r.json());}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[meetingId,status?.job.status,status?.export_available,status?.sync_revision,status?.sync_merge_revision]);
  const join=act(async()=>{if(!media.current){media.current=await navigator.mediaDevices.getUserMedia({audio:true,video:false});if(local.current)local.current.srcObject=media.current;}const r=await request(socket.current,'pilot:join',{meeting_id:meetingId});setStatus(r.status);capture.current=new MultiTrackCapture(socket.current,meetingId,setRecording);setRecording({phase:'IDLE'});setJoined(true);});
  const start=act(async()=>{if(!consent)throw Error('Recording consent required');await capture.current.start(media.current?.getAudioTracks()[0]);});
  const configure=act(async()=>{const r=await request(socket.current,'pilot:configure',{meeting_id:meetingId,roster:roster.split(/[\n,]/).map(x=>x.trim()).filter(Boolean)});setStatus(r.status);});
  return <main className="meeting-room multitrack-room" style={{padding:24}}>
    <h1>Experimental multi-track meeting</h1><p>{meetingId} · Capture voice identity remains unverified.</p>
    <button onClick={()=>navigate('/workspace')}>Leave</button>
    {error&&<p role="alert">{error}</p>}
    {!status&&<section><h2>Owner: authorize pilot participants</h2><p>Enter 2–6 existing account emails, including your own. The server checks the stored meeting owner.</p><textarea aria-label="Authorized participant emails" value={roster} onChange={e=>setRoster(e.target.value)}/><button disabled={!enabled} onClick={configure}>Create experimental roster</button></section>}
    <button disabled={!enabled||joined} onClick={join}>Join audio meeting</button>
    <audio ref={local} muted autoPlay/>
    <section><h2>Local microphone recording: {recording.phase}</h2>
      <label><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>I authorize recording and authorized pilot export of my local microphone. Retention target: 24 hours; cleanup runs while the service is enabled.</label>
      <button disabled={!joined||!consent||!['IDLE','STOPPED'].includes(recording.phase)||status?.phase!=='OPEN'} onClick={start}>Authorize and start recording</button>
      {recording.phase==='FAILED'&&status?.phase==='OPEN'&&<button onClick={()=>{socket.current.disconnect();socket.current.connect();}}>Reconnect, then rejoin for a new recording epoch</button>}
      {recording.error&&<p role="alert">{recording.error}</p>}
    </section>
    <div style={{display:'flex',flexWrap:'wrap'}}>{remotes.map(p=><Remote key={p.id} {...p}/>)}</div>
    {status&&<section aria-label="Capture and processing status"><h2>{status.phase} · ASR {status.job.status}</h2><p>Expected6 participants; configured {status.roster.length}. Sync requires validation; device clocks are not assumed equal.</p>
      <ul>{status.roster.map(p=><li key={p}>{p}: {status.tracks.filter(t=>t.participant_id===p).map(t=>`${t.status}, epoch${t.recording_epoch}, ${t.sample_count} samples, ${t.sync_status}`).join('; ')||'NO RECORDING / permission missing'}</li>)}</ul>
      <button disabled={!joined||status.phase==='FINALIZED'} onClick={act(()=>request(socket.current,'pilot:end',{meeting_id:meetingId}))}>End Meeting — owner only</button>
      {status.export_available&&<p><a href={`${origin}/pilot/${meetingId}/export.zip`}>Download meeting ZIP — authorized owner</a></p>}
      {status.job.error&&<p role="alert">{status.job.error}</p>}
      {status.phase==='FINALIZED'&&!['RUNNING','QUEUED'].includes(status.job.status)&&<details><summary>Operator: import verified clock evidence</summary><p>Upload annotations tied to the original audio hashes. Packet receipt times and an unverified calibration sound are insufficient. Original audio and transcripts remain unchanged.</p><input type="file" accept="application/json,.json" aria-label="Verified synchronization evidence" onChange={async e=>{try{const file=e.target.files?.[0];if(!file)return;if(file.size>32768)throw Error('Clock evidence exceeds32KiB');const evidence=JSON.parse(await file.text());const response=await fetch(`${origin}/pilot/${meetingId}/synchronization`,{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify(evidence)});if(!response.ok)throw Error((await response.json()).error||'Synchronization import failed');setError('');const current=await fetch(`${origin}/pilot/${meetingId}/status`,{credentials:'include'});if(current.ok)setStatus(await current.json());}catch(error){setError(error.message);}}}/></details>}
      {transcripts&&<><h3>Individual S02 transcripts</h3>{transcripts.individual.map(d=><section key={d.track_id}><h4>{d.participant_id} · epoch{d.recording_epoch} · {d.status}</h4>{d.error&&<p>{d.error}</p>}{d.audio_source&&d.playback_allowed&&<audio controls preload="none" src={`${origin}/pilot/${meetingId}/audio/${d.track_id}`}/>}<p>Audio is available to its owner and the meeting owner.</p>{d.segments.map(r=><p key={r.source_segment_id}><time>{r.start_s?.toFixed(2)}–{r.end_s?.toFixed(2)}s</time> {r.text}</p>)}</section>)}<p>Merged timeline: {transcripts.merged?.status||'Pending'}. Unsynchronized tracks retain source-relative times.</p></>}
    </section>}
  </main>;
}
