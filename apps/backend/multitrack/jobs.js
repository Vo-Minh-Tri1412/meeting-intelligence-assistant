import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {failureExports} from './failureExports.js';
// One native process across pilot meetings; no replay of uncertain prior jobs.
export class BatchJobs {
  constructor(store,{root,launch=spawn,onChange=()=>{}}){Object.assign(this,{store,root,launch,onChange});this.queue=[];this.ids=new Set();this.active=false;this.enqueueCount=0;this.backlogLimit=Number(process.env.MULTITRACK_BATCH_BACKLOG_SECONDS||2);
    if(!Number.isFinite(this.backlogLimit)||this.backlogLimit<=0)throw Error('Invalid Batch backlog threshold');}
  enqueue(id){
    const s=this.store.required(id);if(this.ids.has(id)||s.job.status!=='QUEUED')return;
    if(this.queue.length>=4){s.job.status='BLOCKED_CAPACITY';this.store.save(s);this.onChange(id);return;}
    this.enqueueCount++;this.ids.add(id);this.queue.push(id);this.pump();
  }
  pump(){if(this.active||!this.queue.length)return;
    const liveBacklog=Math.max(this.store.streaming?.backlogSeconds?.()??0,this.store.s02Streaming?.backlogSeconds?.()??0);
    if(liveBacklog>this.backlogLimit){if(!this.retryTimer){this.retryTimer=setTimeout(()=>{this.retryTimer=null;this.pump();},250);this.retryTimer.unref();}return;}
    this.active=true;const id=this.queue.shift(),s=this.store.required(id);s.job.status='RUNNING';this.store.save(s);this.onChange(id);
    const dir=this.store.dir(id),log=fs.openSync(path.join(dir,'worker.log'),'a');let child,finished=false;
    const finish=async(code,error)=>{if(finished)return;finished=true;clearTimeout(timer);let result;
      try{result=JSON.parse(fs.readFileSync(path.join(dir,'batch_result.json')));}catch{}
      if(!result && s.primaryCapture)result={status:'BLOCKED_RESTART',error:error||'Interrupted native attempt; retry sealed track checkpoints'};
      if(!result)result=failureExports(this.store,id,error||s.job.error||'Native worker exited without committed result');
      s.job={...s.job,status:code===0&&result?.status==='COMPLETE'?'COMPLETE':result?.status||'FAILED',error:error||result?.error|| (code?'Native worker failed; original audio remains exportable':null)};
      this.store.save(s);this.ids.delete(id);this.active=false;this.onChange(id);
      try{if(!s.tracks.some(t=>t.storage))await this.store.bundle(id,s.owner);}catch(e){s.job.export_error=e.message;this.store.save(s);this.onChange(id);}this.pump();};
    const timer=setTimeout(()=>{
      s.job.error='Native process deadline exceeded; no automatic retry';this.store.save(s);
      // py.exe is a launcher: kill its process tree, then await close before reusing the slot.
      if(process.platform==='win32'&&child?.pid){const killer=spawn('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',e=>{s.job.error=`Worker termination uncertain: ${e.message}; slot retained`;this.store.save(s);});}
      else child?.kill('SIGKILL');
    },Math.max(15*60*1000,s.tracks.reduce((n,t)=>n+(t.bytes/(4*t.channels*t.sample_rate))*4000,0)));timer.unref?.();
    try{const venvDir=process.env.MULTITRACK_RUNTIME_VENV||path.join(this.root,'.venv');const venvPy=path.join(venvDir,process.platform==='win32'?'Scripts/python.exe':'bin/python');const py=process.env.MULTITRACK_PY_LAUNCHER||((process.env.MULTITRACK_RUNTIME_VENV||fs.existsSync(venvPy))?venvPy:(process.platform==='win32'?'py':'python3'));child=this.launch(py,['-X','utf8',path.join(this.root,'experiments/participant_tracks_phase3/batch.py'),'--job-dir',dir],{cwd:this.root,windowsHide:true,stdio:['ignore',log,log],env:{...process.env,VIRTUAL_ENV:venvDir,PYTHONUNBUFFERED:'1'}});child.once('error',e=>void finish(1,e.message));child.once('close',c=>void finish(c));}catch(e){void finish(1,e.message);}finally{fs.closeSync(log);}
  }
}
