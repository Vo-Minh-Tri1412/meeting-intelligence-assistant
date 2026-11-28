// No React dependency: tested with controlled transport/worklet fixtures.
export function request(socket,event,payload,timeout=3000){return new Promise((resolve,reject)=>socket.timeout(timeout).emit(event,payload,(error,r)=>{if(error)reject(Error(`${event}: acknowledgement timeout`));else if(r?.type!=='OK')reject(Error(r?.message||'Invalid server acknowledgement'));else resolve(r);}));}
export const PCM_ACK_TIMEOUT = 'pilot:chunk: acknowledgement timeout';
export class MultiTrackCapture {
  constructor(socket,meetingId,onState,env=globalThis){Object.assign(this,{socket,meetingId,onState,env});this.phase='IDLE';this.pending=new Set();this.sequence=0;this.failure=null;}
  state(phase,error){this.phase=phase;this.onState({phase,error});}
  async start(track,turnId){
    if(!['IDLE','STOPPED'].includes(this.phase))throw Error('Rejoin for a new recording epoch after failure');this.state('STARTING');this.sequence=0;this.failure=null;this.finalSample=undefined;this.pending.clear();this.flushPromise=null;
    try{
      if(!track||track.kind!=='audio'||track.readyState!=='live')throw Error('Local microphone is unavailable');
      const settings=track.getSettings();const channels=settings.channelCount||1;
      if(![1,2].includes(channels))throw Error('Only1–2 capture channels supported');
      this.context=new this.env.AudioContext(settings.sampleRate?{sampleRate:settings.sampleRate}:{});await this.context.resume();
      await this.context.audioWorklet.addModule('/audio/multitrack-capture-worklet.js');
      if(this.disposed)return;
      const response=await request(this.socket,'pilot:start',{meeting_id:this.meetingId,consent:true,turn_id:turnId,sample_rate:this.context.sampleRate,channels,format:'f32le-interleaved',source_settings:{...settings,deviceId:undefined,groupId:undefined,capture_source:'LOCAL_MIC_ONLY',graph_sample_rate:this.context.sampleRate,graph_channels:channels}});
      if(this.disposed)return;
      this.trackId=response.track_id;this.source=this.context.createMediaStreamSource(new this.env.MediaStream([track]));
      this.node=new this.env.AudioWorkletNode(this.context,'multitrack-capture',{channelCount:channels,channelCountMode:'explicit',channelInterpretation:'discrete',processorOptions:{channels,backlogChunks:64}});
      this.node.port.onmessage=({data})=>{
        if(this.disposed)return;
        if(data.type==='anchor'){this.originFrame=data.context_frame;void this.calibrate();this.clockTimer=setInterval(()=>void this.calibrate(),5000);}
        if(data.type==='anchor')void request(this.socket,'pilot:anchor',{meeting_id:this.meetingId,track_id:this.trackId,anchor:{source_sample:data.source_sample,context_frame:data.context_frame,client_performance_ms:this.env.performance.now(),context_time:data.context_time}}).catch(e=>this.fail(e.message));
        if(data.type==='pcm'){
          if(this.pending.size>=16){this.fail('Browser queue overflow');return;}
          const received=this.env.performance.now();
          const graphLag=this.originFrame==null?null:(this.context.currentTime-(data.graph_frame+data.pcm.length/channels)/this.context.sampleRate)*1000;
          const sequence=this.sequence++,payload={meeting_id:this.meetingId,track_id:this.trackId,sequence,first_sample:data.first_sample,graph_frame:data.graph_frame,...(this.lastAckRttMs!=null?{prev_ack_rtt_ms:this.lastAckRttMs}:{}),pcm:data.pcm.buffer};
          const operation=(async()=>{let last;for(let retry=0;retry<3;retry++){try{const ack=await request(this.socket,'pilot:chunk',payload,2000);if(ack.sequence!==sequence||ack.first_sample!==data.first_sample||ack.sample_count!==data.pcm.length/channels)throw Error('Invalid chunk ACK');const rtt=this.env.performance.now()-received;this.lastAckRttMs=rtt;this.env.miaCaptureProfile?.({sequence,track:this.trackId,graph_to_main_ms:graphLag,ack_rtt_ms:rtt,retry});if(this.phase==='CAPTURING')this.state('PCM_SAVED');this.node?.port.postMessage({type:'credit'});return;}catch(e){last=e;if(this.disposed||e.message!==PCM_ACK_TIMEOUT)break;}}throw last;})();
          this.pending.add(operation);operation.catch(e=>this.fail(e.message)).finally(()=>this.pending.delete(operation));
        }
        if(data.type==='error')this.fail(data.message,data.graph_gap);
        if(data.type==='stopped'){this.finalSample=data.samples;this.stopped?.();}
      };
      this.ended=()=>this.fail('Local microphone ended before final flush');this.track=track;track.addEventListener('ended',this.ended);
      this.source.connect(this.node);this.node.connect(this.context.destination);this.state('CAPTURING');
    }catch(e){this.fail(e.message);throw e;}
  }
  async calibrate(){
    if(this.probing||!this.context||this.context.state!=='running')return;
    this.probing=true;
    try{
      const binding={meeting_id:this.meetingId,track_id:this.trackId};
      const {token}=await request(this.socket,'pilot:clock-probe',binding);
      const sample=Math.round(this.context.currentTime*this.context.sampleRate)-this.originFrame;
      await request(this.socket,'pilot:clock-sample',{...binding,token,sample});
    }catch{/* Capture continues with the last accepted clock interval. */}
    finally{this.probing=false;}
  }
  fail(message,graph_gap){if(this.disposed||this.failure)return;this.failure=message;this.state('FAILED',this.failure);if(this.trackId&&this.socket.connected)void request(this.socket,'pilot:capture-failed',{meeting_id:this.meetingId,track_id:this.trackId,reason:this.failure,graph_gap}).catch(()=>{});this.node?.port.postMessage({type:'stop'});}
  async recoverAfterAckTimeout(isCurrent) {
    if (this.failure !== PCM_ACK_TIMEOUT || !this.trackId) return null;
    const payload = { meeting_id: this.meetingId, track_id: this.trackId };
    for (let attempt = 0; attempt < 3 && isCurrent(); attempt++) {
      try {
        return await request(this.socket, 'pilot:recover-capture', payload);
      } catch (error) {
        if (attempt === 2 || error.message !== 'pilot:recover-capture: acknowledgement timeout') throw error;
      }
    }
    return null;
  }
  stop(){if(this.flushPromise)return this.flushPromise;this.flushPromise=this.flush();return this.flushPromise;}
  async flush(){
    clearInterval(this.clockTimer);if(!this.trackId)return;this.state('FLUSHING',this.failure);
    try{await new Promise((ok,no)=>{if(this.finalSample!==undefined){ok();return;}const timer=setTimeout(()=>no(Error('Capture flush deadline')),7500);this.stopped=()=>{clearTimeout(timer);ok();};this.node?.port.postMessage({type:'stop'});});
      this.source?.disconnect();this.node?.disconnect();const outcomes=await Promise.allSettled([...this.pending]);const bad=outcomes.find(x=>x.status==='rejected');if(bad)this.failure=this.failure||bad.reason.message;
      await request(this.socket,'pilot:flush',{meeting_id:this.meetingId,track_id:this.trackId,final_sample:this.finalSample,final_sequence:this.sequence,failure:this.failure},4000);this.state(this.failure?'INCOMPLETE':'STOPPED',this.failure);
    }catch(e){this.state('INCOMPLETE',e.message);throw e;}finally{this.track?.removeEventListener('ended',this.ended);if(this.context?.state!=='closed')await this.context?.close();}
  }
  dispose(){if(this.disposed)return;this.disposed=true;clearInterval(this.clockTimer);this.source?.disconnect();this.node?.port.postMessage({type:'stop'});this.node?.disconnect();this.track?.removeEventListener('ended',this.ended);if(this.context?.state!=='closed')void this.context?.close().catch(()=>{});}
}
