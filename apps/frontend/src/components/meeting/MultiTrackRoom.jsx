import {useEffect,useRef,useState} from 'react';
import {useParams,useNavigate} from 'react-router-dom';
import {io} from 'socket.io-client';
import {MultiTrackCapture,request} from '../../hooks/multiTrackCapture.js';
import {useLiveProposals} from '../../hooks/useLiveProposals.js';
import {sortedCards} from './live/liveState.js';
import {useAuth} from '../conextAPI/authContext';
import './MultiTrackRoom.css';
import PilotSubtitles from './PilotSubtitles.jsx';
import LiveAsrDemoPanel from './LiveAsrDemoPanel.jsx';
import {applyLiveStreamingEvents} from './liveAsrDemoState.mjs';
const origin=import.meta.env.VITE_API_BASE_URL||(['3000','5173'].includes(location.port)?`${location.protocol}//${location.hostname}:8000`:location.origin);
function Remote({stream,name}){const ref=useRef();useEffect(()=>{if(ref.current)ref.current.srcObject=stream;},[stream]);return <figure><video ref={ref} autoPlay playsInline style={{maxWidth:260}}/><figcaption>{name}</figcaption></figure>;}
export default function MultiTrackRoom(){
  const {meetingId}=useParams(),navigate=useNavigate(),{loggedIn}=useAuth();
  const socket=useRef(),mediaRoom=useRef(),media=useRef(),capture=useRef(),peers=useRef(new Map()),local=useRef();
  const liveHeadRef=useRef(0),liveMapRef=useRef(new Map()),liveMinIdRef=useRef(null);
  const [enabled,setEnabled]=useState(false),[joined,setJoined]=useState(false),[status,setStatus]=useState(),[recording,setRecording]=useState({phase:'IDLE'}),[consent,setConsent]=useState(false),[error,setError]=useState(''),[remotes,setRemotes]=useState([]),[transcripts,setTranscripts]=useState();
  const [live,setLive]=useState(null);
  const [liveSegments,setLiveSegments]=useState([]),[liveTotal,setLiveTotal]=useState(0),[liveHasMore,setLiveHasMore]=useState(false);
  const [privacyMask,setPrivacyMask]=useState(false);
  const [demoExchanges,setDemoExchanges]=useState([]),[exchangesMeta,setExchangesMeta]=useState(null),[selectedExchange,setSelectedExchange]=useState(null),[evaluation,setEvaluation]=useState(null);
  const [connected,setConnected]=useState(false);
  const [downloadMeeting,setDownloadMeeting]=useState(null);
  const liveProposals=useLiveProposals(socket,meetingId,Boolean(joined&&status?.operator));
  const proposalCards=sortedCards(liveProposals.state);
  const latestSummary=liveProposals.state.runs.find(run=>run.externalInference==='GEMINI_COMPLETED'&&run.summary)?.summary;
  const seekS01Segment=segmentId=>{
    if(!segmentId)return;
    const el=document.querySelector(`[data-segment-id="${CSS.escape(segmentId)}"]`);
    el?.scrollIntoView?.({behavior:'smooth',block:'center'});
  };
  const clearProtected=()=>{
    liveHeadRef.current=0;liveMinIdRef.current=null;liveMapRef.current.clear();
    setLive(null);setLiveSegments([]);setLiveTotal(0);setLiveHasMore(false);
    setTranscripts(null);setDemoExchanges([]);setExchangesMeta(null);setSelectedExchange(null);setEvaluation(null);
  };
  const mergeLiveResponse=(data,isOlder=false)=>{
    const next=applyLiveStreamingEvents(liveMapRef.current,data,liveHeadRef.current,liveMinIdRef.current);
    liveMapRef.current=next.map;
    liveHeadRef.current=next.head;
    liveMinIdRef.current=next.minId;
    setLive({progress:data.progress||[],segments:next.ordered});
    setLiveSegments(next.ordered);
    setLiveTotal(next.totalSegments);
    if(data.mode==='LATEST'||isOlder)setLiveHasMore(next.hasMore);
  };
  const connectMedia=async connection=>{
    if(!connection?.serverUrl||!connection?.token)throw Error('The meeting media server did not provide a connection token.');
    const {ConnectionState,Room,RoomEvent}=await import('livekit-client');
    if(mediaRoom.current&&mediaRoom.current.state!==ConnectionState.Disconnected)return;
    const room=new Room({adaptiveStream:true,dynacast:true});
    mediaRoom.current=room;
    const refresh=()=>setRemotes([...peers.current.values()].map(p=>({id:p.id,name:p.name,stream:p.stream})));
    const attach=(track,participant)=>{
      let p=peers.current.get(participant.identity);
      if(!p){p={id:participant.identity,name:participant.identity,stream:new MediaStream()};peers.current.set(p.id,p);}
      const source=track.mediaStreamTrack;
      if(source&&!p.stream.getTracks().some(t=>t.id===source.id))p.stream.addTrack(source);
      refresh();
    };
    const remove=(track,participant)=>{
      const p=peers.current.get(participant.identity),source=track.mediaStreamTrack;
      if(!p||!source)return;
      p.stream.removeTrack(source);
      if(!p.stream.getTracks().length)peers.current.delete(participant.identity);
      refresh();
    };
    room.on(RoomEvent.TrackSubscribed,(track,_publication,participant)=>attach(track,participant));
    room.on(RoomEvent.TrackUnsubscribed,(track,_publication,participant)=>remove(track,participant));
    room.on(RoomEvent.ParticipantConnected,participant=>{
      peers.current.set(participant.identity,{id:participant.identity,name:participant.identity,stream:new MediaStream()});
      refresh();
    });
    room.on(RoomEvent.ParticipantDisconnected,participant=>{
      peers.current.delete(participant.identity);
      refresh();
    });
    room.on(RoomEvent.ConnectionStateChanged,state=>{
      if(state===ConnectionState.Connected)setConnected(true);
      else if(state===ConnectionState.Reconnecting||state===ConnectionState.Connecting)setConnected(false);
    });
    room.on(RoomEvent.Disconnected,()=>{peers.current.clear();refresh();setConnected(false);});
    await room.connect(connection.serverUrl,connection.token);
    if(!socket.current?.connected){await room.disconnect();return;}
    for(const participant of room.remoteParticipants.values()){
      peers.current.set(participant.identity,{id:participant.identity,name:participant.identity,stream:new MediaStream()});
      for(const publication of participant.trackPublications.values())if(publication.track)attach(publication.track,participant);
    }
    if(media.current){
      for(const track of media.current.getAudioTracks()){
        if(track.readyState==='live')await room.localParticipant.publishTrack(track,{source:Track.Source.Microphone});
      }
    }
    refresh();
  };
  useEffect(()=>{
    if(!loggedIn){navigate('/login');return;}
    const s=io(origin,{withCredentials:true});socket.current=s;
    const refresh=()=>setRemotes([...peers.current.values()].map(p=>({id:p.id,name:p.name,stream:p.stream})));
    s.on('connect',()=>setConnected(true));
    s.on('pilot:config',c=>{setEnabled(c.enabled);if(!c.enabled)setError('Multi-track capture is disabled on the server.');});
    s.on('pilot:status',nextStatus=>{if(!nextStatus?.operator)clearProtected();setStatus(nextStatus);});
    const stopLocalMedia=async()=>{
      const current=media.current;if(!current)return;
      const tracks=current.getTracks(),room=mediaRoom.current;
      try{if(room?.state==='connected')await Promise.all(tracks.map(track=>room.localParticipant.unpublishTrack(track,false)));}
      finally{tracks.forEach(track=>track.stop());media.current=null;}
    };
    s.on('pilot:turn-ended',()=>{capture.current?.dispose();setRecording({phase:'STOPPED'});capture.current=new MultiTrackCapture(s,meetingId,setRecording);void stopLocalMedia().catch(e=>setError(e.message));setConsent(false);});
    s.on('pilot:flush-request',()=>void capture.current?.stop().catch(e=>setError(e.message)).then(()=>stopLocalMedia().catch(e=>setError(e.message))));
    s.on('disconnect',()=>{setConnected(false);clearProtected();void mediaRoom.current?.disconnect();mediaRoom.current=null;media.current?.getTracks().forEach(t=>t.stop());media.current=null;setJoined(false);setConsent(false);capture.current?.fail('Connection lost; old epoch incomplete. Rejoin and authorize a new epoch.');capture.current?.dispose();peers.current.clear();refresh();});
    s.on('connect_error',e=>setError(e.message));
    return ()=>{clearProtected();capture.current?.dispose();s.disconnect();void mediaRoom.current?.disconnect();mediaRoom.current=null;media.current?.getTracks().forEach(t=>t.stop());peers.current.clear();};
  },[meetingId,loggedIn,navigate]);
  useEffect(()=>{
    if(!enabled)return;
    let active=true;
    const refresh=async()=>{
      try {
        const r=await fetch(`${origin}/pilot/${meetingId}/status`,{credentials:'include'});
        const current=r.ok ? await r.json() : null;
        if(active) {
          if(current)setStatus(current);
          if(current?.operator){
            const q=liveHeadRef.current>0?`?since_id=${liveHeadRef.current}&limit=200`:'?limit=100';
            const sr=await fetch(`${origin}/pilot/${meetingId}/streaming${q}`,{credentials:'include'});
            if(active){
              if(sr.ok)mergeLiveResponse(await sr.json());
              else {clearProtected();setError('Streaming transcript temporarily unavailable');}
            }
            if(current.demo_enabled){
              const er=await fetch(`${origin}/pilot/${meetingId}/demo/exchanges?limit=20`,{credentials:'include'});
              if(active&&er.ok){const ed=await er.json();setDemoExchanges(ed.exchanges||[]);setExchangesMeta(ed);}
            }
          }else if(active){
            clearProtected();
          }
          setDownloadMeeting(current?.can_download ? meetingId : null);
        }
      } catch(e){if(active){setDownloadMeeting(null);setError(e.message);}}
    };
    void refresh();
    const poll=setInterval(refresh,2000);
    return()=>{active=false;clearInterval(poll);};
  },[enabled,meetingId,status?.phase]);
  const act=fn=>async(...args)=>{try{setError('');await fn(...args);}catch(e){setError(e.message);}};
  useEffect(()=>{if(!status?.operator||!status?.export_available){if(!status?.operator)setTranscripts(null);return;}let active=true;fetch(`${origin}/pilot/${meetingId}/transcripts`,{credentials:'include'}).then(async r=>{if(!r.ok)throw Error('Unable to load transcripts');if(active)setTranscripts(await r.json());}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[meetingId,status?.operator,status?.job.status,status?.export_available,status?.sync_revision,status?.sync_merge_revision]);
  const loadOlderLive=act(async()=>{
    if(liveMinIdRef.current==null)return;
    const sr=await fetch(`${origin}/pilot/${meetingId}/streaming?before_id=${liveMinIdRef.current}&limit=100`,{credentials:'include'});
    if(!sr.ok)throw Error('Unable to load older S01 segments');
    mergeLiveResponse(await sr.json(),true);
  });
  const refreshExchanges=act(async()=>{
    const er=await fetch(`${origin}/pilot/${meetingId}/demo/exchanges?limit=20`,{credentials:'include'});
    if(!er.ok)throw Error('Unable to load exchange history');
    const ed=await er.json();setDemoExchanges(ed.exchanges||[]);setExchangesMeta(ed);
  });
  const loadOlderExchanges=act(async()=>{
    if(!exchangesMeta?.next_before_seq)return;
    const er=await fetch(`${origin}/pilot/${meetingId}/demo/exchanges?before_seq=${exchangesMeta.next_before_seq}&limit=20`,{credentials:'include'});
    if(!er.ok)throw Error('Unable to load older exchanges');
    const ed=await er.json();setDemoExchanges(prev=>[...prev,...(ed.exchanges||[])]);setExchangesMeta(ed);
  });
  const selectExchange=act(async exchangeId=>{
    const dr=await fetch(`${origin}/pilot/${meetingId}/demo/exchanges/${exchangeId}`,{credentials:'include'});
    if(!dr.ok)throw Error((await dr.json().catch(()=>({}))).error||'Unable to inspect exchange');
    setSelectedExchange(await dr.json());
  });
  const requestPreview=async body=>{
    setError('');
    try{
      const pr=await fetch(`${origin}/pilot/${meetingId}/demo/preview`,{
        method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
      });
      if(!pr.ok)throw Error((await pr.json().catch(()=>({}))).error||'Preview request failed');
      const detail=await pr.json();
      setSelectedExchange(detail);
      await refreshExchanges();
      return detail;
    }catch(e){setError(e.message);return null;}
  };
  const loadEvaluation=act(async()=>{
    const evr=await fetch(`${origin}/pilot/${meetingId}/demo/evaluation`,{credentials:'include'});
    if(!evr.ok)throw Error('Unable to load evaluation telemetry');
    setEvaluation(await evr.json());
  });
  const join=act(async()=>{const r=await request(socket.current,'pilot:join',{meeting_id:meetingId});await connectMedia(r.media);setStatus(r.status);capture.current=new MultiTrackCapture(socket.current,meetingId,setRecording);setRecording({phase:'IDLE'});setJoined(true);if(r.status?.operator)liveProposals.sync();});
  const start=act(async()=>{if(!consent)throw Error('Recording consent required');const turn=status.turns.find(t=>t.mine&&t.approvedAt);
    if(!turn)throw Error('Speaking approval required');
    media.current=await navigator.mediaDevices.getUserMedia({audio:true});
    try {
      await capture.current.start(media.current.getAudioTracks()[0],turn.turn_id);
      const {Track}=await import('livekit-client');
      await mediaRoom.current.localParticipant.publishTrack(media.current.getAudioTracks()[0],{source:Track.Source.Microphone});
    } catch(e){media.current.getTracks().forEach(t=>t.stop());media.current=null;throw e;}});
  return <main className="meeting-room multitrack-room" style={{padding:24}}>
    <h1>Multi-track meeting</h1><p>{meetingId} · Capture voice identity remains unverified.</p>
    <button onClick={()=>navigate('/workspace')}>Leave</button>
    <button onClick={act(()=>navigator.clipboard.writeText(`${location.origin}/meet/${meetingId}`))}>Copy link</button>
    {error&&<p role="alert">{error}</p>}
    <button disabled={!enabled||joined} onClick={join}>Join audio meeting</button>
    <p aria-live="polite">{connected?'Socket connected':'Socket disconnected'}{joined?' · Joined audio room':''}</p>
    <audio ref={local} muted autoPlay/>
    <section><h2>Local microphone recording: {recording.phase}</h2>
      <p>Only the host, moderators and authorized analysis service may read transcripts.</p>
      <button disabled={!joined||status?.phase!=='OPEN'||status?.turns?.some(t=>t.mine)} onClick={act(()=>request(socket.current,'pilot:request-turn',{meeting_id:meetingId}))}>Raise hand</button>
      {status?.turns?.map(t=><div key={t.turn_id}>{t.participant_id} · {t.approvedAt?'Authorized':'Pending'}
        {status.operator&&!t.approvedAt&&<button onClick={act(()=>request(socket.current,'pilot:approve-turn',{meeting_id:meetingId,turn_id:t.turn_id}))}>Approve</button>}
        {(t.mine||status.operator)&&<button onClick={act(async()=>{if(t.mine&&media.current)await capture.current.stop();await request(socket.current,'pilot:end-turn',{meeting_id:meetingId,turn_id:t.turn_id});})}>Finish / revoke</button>}
      </div>)}
      {status?.last_turn&&!status.turns.some(t=>t.mine)&&<p>Last speaking turn · {status.last_turn.reason}</p>}
      <label><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>I authorize recording and authorized pilot export of my local microphone. The host controls export. Capture evidence is retained for recovery and validation.</label>
      <button disabled={!joined||!status?.turns?.some(t=>t.mine&&t.approvedAt)||!consent||!['IDLE','STOPPED'].includes(recording.phase)||status?.phase!=='OPEN'} onClick={start}>Authorize and start recording</button>
      {recording.phase==='FAILED'&&status?.phase==='OPEN'&&<button onClick={()=>{socket.current.disconnect();socket.current.connect();}}>Reconnect, then rejoin for a new recording epoch</button>}
      {recording.error&&<p role="alert">{recording.error}</p>}
    </section>
    <div style={{display:'flex',flexWrap:'wrap'}}>{remotes.map(p=><Remote key={p.id} name={p.name} stream={status?.audible_sessions?.includes(p.id)?p.stream:null}/>)}</div>
    {status&&<section aria-label="Capture and processing status">
      <div className="flex flex-wrap items-center gap-3">
        <h2>{status.job.status==='COMPLETE'?'Processing complete':`${status.phase} · ASR ${status.job.status}`}</h2>
        {status.export_available&&downloadMeeting===meetingId&&<a className="btn btn-primary" href={`${origin}/pilot/${meetingId}/export.zip`}>Download Results (.zip)</a>}
      </div>
      {status.export_available&&<p>
        ASR: {['FAILED','ASR_BATCH_BLOCKED','BLOCKED_RESTART','BLOCKED_CAPACITY'].includes(status.job.status)?`BLOCKED (${status.job.status})`:status.job.status}
        {' · '}Merge: {(transcripts?.merged?.status || status.result?.merge_status)==='COMPLETE'?'COMPLETE':'BLOCKED — see processing report'}
      </p>}
      <p>{new Set(status.tracks.filter(t=>t.status==='COMPLETE').map(t=>t.participant_id)).size} participants have complete audio. Authorized microphones: {status.active_microphones} / {status.mic_capacity}.</p>
      <ul>{status.roster.map(p=><li key={p}>{p}: {status.tracks.filter(t=>t.participant_id===p).map(t=>`${t.status}, epoch${t.recording_epoch}, ${t.saved_chunks} chunks, ${t.sample_count} samples, ${t.sync_status}`).join('; ')||'NO RECORDING / permission missing'}</li>)}</ul>
      <button disabled={!joined||!status.operator||status.phase==='FINALIZED'} onClick={act(()=>request(socket.current,'pilot:end',{meeting_id:meetingId}))}>End Meeting</button>
      {status.is_host&&['BLOCKED_RESTART','BLOCKED_CAPACITY'].includes(status.job.status)&&<button onClick={act(async()=>{const r=await fetch(`${origin}/pilot/${meetingId}/batch/retry`,{method:'POST',credentials:'include'});if(!r.ok)throw Error('Batch retry unavailable');})}>Retry interrupted Batch</button>}
      {status.job.error&&<p role="alert">{status.job.error}</p>}
      {status.streaming_startup?.status==='FAILED'&&<p role="alert">S01 streaming runtime error: {status.streaming_startup.error||'S01 worker failed to start'}</p>}
      {status.is_host&&(status.phase==='OPEN'||status.phase==='FINALIZED'&&!['RUNNING','QUEUED'].includes(status.job.status))&&<details><summary>Operator: import verified clock evidence</summary><p>Upload annotations tied to the original audio hashes. Packet receipt times and an unverified calibration sound are insufficient. Original audio and transcripts remain unchanged.</p><input type="file" accept="application/json,.json" aria-label="Verified synchronization evidence" onChange={async e=>{try{const file=e.target.files?.[0];if(!file)return;if(file.size>32768)throw Error('Clock evidence exceeds32KiB');const evidence=JSON.parse(await file.text());const response=await fetch(`${origin}/pilot/${meetingId}/synchronization`,{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify(evidence)});if(!response.ok)throw Error((await response.json()).error||'Synchronization import failed');setError('');const current=await fetch(`${origin}/pilot/${meetingId}/status`,{credentials:'include'});if(current.ok)setStatus(await current.json());}catch(error){setError(error.message);}}}/></details>}
      {status.operator&&live&&<section aria-label="Live S01 transcript"><h3>Streaming S01</h3>{live.progress.map(p=><p key={p.track}>{p.track} · {p.status} · {p.processed} samples processed · {Math.max(0,(status.tracks.find(t=>t.track_id===p.track)?.sample_count||0)-p.processed)} samples queued</p>)}{live.segments.filter(r=>r.disposition!=='RETRACTED').map(r=><p key={r.segment_id} data-segment-id={r.segment_id}>{r.participant_id} · {r.track_id} · {r.status} r{r.revision} · {r.clock_status} · {privacyMask?'[REDACTED — PRIVACY MODE]':r.text}</p>)}</section>}
      {status.operator && !status.demo_enabled && <>
        {liveHasMore && <button onClick={loadOlderLive}>Load earlier S01 segments</button>}
        {status.tracks.flatMap(t=>(t.gaps||[]).map(g=><p key={t.track_id+'-'+g.start}>
          {t.track_id} · {g.status} · samples [{g.start}, {g.end??'unknown'})
        </p>))}
      </>}
      {status.operator&&(
        <section aria-label="ML analysis status and proposals" data-testid="multitrack-ml-proposals" style={{marginTop:16,padding:12,border:'1px solid #cbd5e1',borderRadius:6}}>
          <h3>ML Analysis &amp; Live Proposals (S01 Snapshot Consumer)</h3>
          <p>
            Status: <strong data-testid="ml-live-state">{liveProposals.state.status?.state||'idle'}</strong> ·
            Policy: <strong>{liveProposals.state.status?.policy||'FINAL_ONLY'}</strong> ·
            S01 Segments: <strong>{liveProposals.state.status?.segmentCount??0}</strong> ({liveProposals.state.status?.pendingSegments??0} pending) ·
            Snapshot: <strong>{liveProposals.state.status?.snapshotStatus||'PARTIAL'}</strong> ·
            Gemini: <strong>{liveProposals.state.status?.externalInference||'NOT_VERIFIED'}</strong> ·
            Receipt: <strong data-testid="ml-receipt-status">{liveProposals.state.status?.lastReceipt?.delivery_status||exchangesMeta?.ml_integration_gate||'PENDING'}</strong>
          </p>
          {liveProposals.state.status?.lastError&&(
            <p role="alert" data-testid="ml-live-error">{liveProposals.state.status.lastError}</p>
          )}
          {status.is_host&&(
            <div style={{display:'flex',flexWrap:'wrap',gap:8,marginBottom:10}}>
              <button
                type="button"
                data-testid="multitrack-analyze-now-btn"
                disabled={!joined||liveProposals.state.status?.state==='analyzing'}
                onClick={act(async()=>{
                  const res=await liveProposals.analyzeNow();
                  if(!res?.ok)throw Error(res?.message||'ML analysis failed');
                  if(status.demo_enabled)await refreshExchanges();
                })}
              >
                Analyze S01 Snapshot Now
              </button>
              <button
                type="button"
                data-testid="multitrack-toggle-auto-ml-btn"
                disabled={!joined}
                onClick={act(async()=>{
                  const nextAuto=!(liveProposals.state.status?.auto??true);
                  const res=await liveProposals.setAuto(nextAuto);
                  if(!res?.ok)throw Error(res?.message||'Unable to update automatic ML analysis');
                })}
              >
                {(liveProposals.state.status?.auto??true)?'Pause Auto ML':'Enable Auto ML'}
              </button>
            </div>
          )}
          {latestSummary&&!privacyMask&&<p aria-label="Gemini summary">{latestSummary}</p>}
          {proposalCards.length===0?(
            <p>No live proposals yet. Tasks and events are never auto-applied without host approval.</p>
          ):(
            <ul data-testid="multitrack-proposal-list">
              {proposalCards.map(card=>{
                const p=card.proposal||{};
                const refs=(p.source_refs||[]).filter(r=>r?.segment_id);
                return (
                  <li key={card.id} data-testid={`proposal-card-${card.id}`} style={{marginBottom:10,padding:8,border:'1px solid #e2e8f0',borderRadius:4}}>
                    <div>
                      <strong>[{p.operation}] {p.title}</strong> ·
                      Readiness: <strong>{p.status}</strong>
                      {p.missing_fields?.length>0?` (missing: ${p.missing_fields.join(', ')})`:''} ·
                      Decision: <strong data-testid={`proposal-decision-${card.id}`}>{card.status}</strong>
                    </div>
                    {(p.owner||p.deadline||p.start)&&(
                      <div>
                        {p.owner?`Owner: ${p.owner} `:''}
                        {p.deadline?`· Due: ${p.deadline} `:''}
                        {p.start?`· Time: ${p.start}${p.end?` → ${p.end}`:''}`:''}
                      </div>
                    )}
                    {p.description&&<div>{privacyMask?'[REDACTED — PRIVACY MODE]':p.description}</div>}
                    {refs.length>0&&(
                      <div data-testid={`proposal-refs-${card.id}`}>
                        Source refs:{' '}
                        {refs.map(r=>(
                          <button
                            type="button"
                            key={`${r.segment_id}:${r.revision}`}
                            onClick={()=>seekS01Segment(r.segment_id)}
                            style={{marginRight:6}}
                          >
                            <code>{r.segment_id}</code> r{r.revision}{r.quote?`: "${privacyMask?'[REDACTED]':r.quote}"`:''}
                          </button>
                        ))}
                      </div>
                    )}
                    {status.is_host&&card.status==='pending'&&(
                      <div style={{marginTop:6,display:'flex',gap:8}}>
                        <button
                          type="button"
                          data-testid={`approve-proposal-${card.id}`}
                          onClick={act(async()=>{
                            const res=await liveProposals.quickApply(card);
                            if(!res?.ok)throw Error(res?.message||'Unable to apply proposal');
                          })}
                        >
                          Approve &amp; Apply
                        </button>
                        <button
                          type="button"
                          data-testid={`dismiss-proposal-${card.id}`}
                          onClick={act(async()=>{
                            const res=await liveProposals.dismiss(card.id);
                            if(!res?.ok)throw Error(res?.message||'Unable to dismiss proposal');
                          })}
                        >
                          Dismiss
                        </button>
                      </div>
                    )}
                    {status.is_host&&card.status==='dismissed'&&(
                      <div style={{marginTop:6}}>
                        <button
                          type="button"
                          data-testid={`restore-proposal-${card.id}`}
                          onClick={act(async()=>{
                            const res=await liveProposals.restore(card.id);
                            if(!res?.ok)throw Error(res?.message||'Unable to restore proposal');
                          })}
                        >
                          Undo Dismiss
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
      {status.operator&&transcripts&&<section aria-label="Individual S02 transcripts"><h3>Individual S02 transcripts</h3>{transcripts.individual.map(d=><section key={d.track_id}><h4>Track owner: {d.participant_id} · epoch {d.recording_epoch} · {d.status}</h4>{d.error&&<p>{d.error}</p>}{d.audio_source&&d.playback_allowed&&<audio controls preload="none" src={`${origin}/pilot/${meetingId}/audio/${d.track_id}`}/>}{privacyMask?<p>[REDACTED — PRIVACY MODE]</p>:<PilotSubtitles track={d}/>}</section>)}<p>Merged timeline: {transcripts.merged?.status||'Pending'}. Unsynchronized tracks retain source-relative times.</p></section>}
      {status.operator && transcripts?.merged?.status==='COMPLETE' && !privacyMask &&
        <section aria-label="Validated S02 timeline"><h3>Validated S02 timeline</h3>
          {transcripts.merged.segments.map(row=><p key={row.segment_id}>
            {row.track_id} · {row.start_ms}–{row.end_ms} ms · {row.text}
          </p>)}
        </section>}
      {status.operator&&status.demo_enabled&&(
        <LiveAsrDemoPanel
          origin={origin}
          meetingId={meetingId}
          status={status}
          live={live}
          liveSegments={liveSegments}
          liveTotal={liveTotal}
          liveHasMore={liveHasMore}
          onLoadOlderLive={loadOlderLive}
          transcripts={transcripts}
          privacyMask={privacyMask}
          onTogglePrivacy={()=>setPrivacyMask(v=>!v)}
          demoExchanges={demoExchanges}
          exchangesMeta={exchangesMeta}
          onRefreshExchanges={refreshExchanges}
          onLoadOlderExchanges={loadOlderExchanges}
          selectedExchange={selectedExchange}
          onSelectExchange={selectExchange}
          onRequestPreview={requestPreview}
          evaluation={evaluation}
          onLoadEvaluation={loadEvaluation}
        />
      )}
    </section>}
  </main>;
}
