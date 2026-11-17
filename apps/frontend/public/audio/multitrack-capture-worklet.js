// Preserve interleaved float32 at actual AudioContext rate. Never mix remote input.
class MultiTrackCapture extends AudioWorkletProcessor {
  constructor(options){super();this.channels=options.processorOptions.channels;this.size=Math.round(sampleRate/10);this.buffer=new Float32Array(this.size*this.channels);this.used=0;this.cursor=0;this.credits=16;this.active=true;
    this.port.onmessage=({data})=>{if(data.type==='credit')this.credits=Math.min(16,this.credits+1);if(data.type==='stop'){this.active=false;if(this.used)this.emit();this.port.postMessage({type:'stopped',samples:this.cursor});}};
  }
  fail(message){this.active=false;this.port.postMessage({type:'error',message,final_sample:this.cursor,unpersisted_frames:this.used});}
  emit(){if(!this.credits){this.fail('Capture overrun; recording incomplete, no silence inserted');return;}const pcm=this.buffer.slice(0,this.used*this.channels);this.port.postMessage({type:'pcm',first_sample:this.cursor,pcm},[pcm.buffer]);this.cursor+=this.used;this.used=0;this.credits--;}
  process(inputs){if(!this.active)return true;const input=inputs[0];if(!input?.length)return true;if(input.length!==this.channels){this.fail('Capture channel format changed');return true;}if(!this.started){this.started=true;this.port.postMessage({type:'anchor',source_sample:0,context_frame:currentFrame,context_time:currentTime});}
    for(let i=0;i<input[0].length;i++){for(let c=0;c<this.channels;c++){const value=input[c][i];if(!Number.isFinite(value)||Math.abs(value)>1){this.fail('Invalid PCM');return true;}this.buffer[this.used*this.channels+c]=value;}this.used++;if(this.used===this.size){this.emit();if(!this.active)return true;}}return true;
  }
}
registerProcessor('multitrack-capture',MultiTrackCapture);
