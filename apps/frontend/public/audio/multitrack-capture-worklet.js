// Preserve interleaved float32 at actual AudioContext rate. Never mix remote input.
class MultiTrackCapture extends AudioWorkletProcessor {
  constructor(options){super();this.channels=options.processorOptions.channels;this.size=Math.round(sampleRate/10);this.buffer=new Float32Array(this.size*this.channels);this.used=0;this.cursor=0;this.credits=16;this.active=true;this.backlog=[];this.backlogLimit=Math.min(64,Math.max(0,options.processorOptions.backlogChunks||0));
    this.port.onmessage=({data})=>{if(data.type==='credit'){this.credits=Math.min(16,this.credits+1);this.drain();}if(data.type==='stop'&&!this.stopping){if(this.missing)this.fail('Missing input at EOF',{source_start:this.cursor,expected_frame:this.expectedFrame,observed_frame:currentFrame});this.active=false;if(this.used&&!this.failed)this.emit();this.stopping=true;this.drain();}};
  }
  fail(message,graph_gap){if(this.failed)return;this.failed=true;this.active=false;this.port.postMessage({type:'error',message,final_sample:this.cursor,unpersisted_frames:this.used,graph_gap});}
  drain(){
    while(this.credits&&this.backlog.length){const item=this.backlog.shift();this.credits--;this.port.postMessage(item,[item.pcm.buffer]);}
    if(this.stopping&&!this.backlog.length&&!this.stopped){this.stopped=true;this.port.postMessage({type:'stopped',samples:this.cursor+(this.failed?this.used:0)});}
  }
  emit(){
    if(!this.credits&&this.backlog.length>=this.backlogLimit){this.fail('Capture overrun; recording incomplete, no silence inserted');return;}
    const pcm=this.buffer.slice(0,this.used*this.channels);
    this.backlog.push({type:'pcm',first_sample:this.cursor,graph_frame:this.originFrame+this.cursor,pcm});this.cursor+=this.used;this.used=0;this.drain();
  }
  process(inputs){if(!this.active)return true;const input=inputs[0];
    if(this.started&&(!input?.[0]?.length||currentFrame!==this.expectedFrame)){
      if(currentFrame<this.expectedFrame){this.fail('Graph frame moved backwards');return true;}
      if(this.used)this.emit();
      if(!this.active)return true;
      if(!input?.[0]?.length){
        this.missing=true;return true;
      }
      // Skip unrecorded graph time. The next ACK records its true source position.
      this.cursor=currentFrame-this.originFrame;
    }
    if(!input?.[0]?.length)return true;
    this.missing=false;
    this.expectedFrame=currentFrame+input[0].length;if(input.length!==this.channels){this.fail('Capture channel format changed');return true;}if(!this.started){this.originFrame=currentFrame;this.started=true;this.port.postMessage({type:'anchor',source_sample:0,context_frame:currentFrame,context_time:currentTime});}
    for(let i=0;i<input[0].length;i++){for(let c=0;c<this.channels;c++){const value=input[c][i];if(!Number.isFinite(value)||Math.abs(value)>1){this.fail('Invalid PCM');return true;}this.buffer[this.used*this.channels+c]=value;}this.used++;if(this.used===this.size){this.emit();if(!this.active)return true;}}return true;
  }
}
registerProcessor('multitrack-capture',MultiTrackCapture);
