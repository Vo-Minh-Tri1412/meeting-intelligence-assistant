import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

export async function until(fn,ms=25000){
  const end=Date.now()+ms;
  while(Date.now()<end){
    const val=await fn();
    if(val)return val;
    await delay(100);
  }
  throw Error('Condition timeout');
}

class CDP{
  constructor(ws){
    this.ws=ws;this.n=0;this.pending=new Map();
    ws.addEventListener('message',e=>{
      const r=JSON.parse(e.data);
      if(r.id){
        const p=this.pending.get(r.id);this.pending.delete(r.id);clearTimeout(p?.timer);
        if(r.error)p?.reject(Error(r.error.message));else p?.resolve(r.result);
      }
    });
    ws.addEventListener('close',()=>{
      for(const pending of this.pending.values()){
        clearTimeout(pending.timer);
        pending.reject(Error('Browser debugging connection closed'));
      }
      this.pending.clear();
    });
  }
  call(method,params={},sessionId){
    const id=++this.n;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        this.pending.delete(id);
        reject(Error('Browser command timed out: '+method));
      },20000);
      this.pending.set(id,{resolve,reject,timer});
      this.ws.send(JSON.stringify({id,method,params,sessionId}));
    });
  }
}

export async function launchChrome(profileDir, wavPath){
  const chrome=spawn(process.env.MIA_CHROME_EXECUTABLE || (process.platform==='win32'?path.join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe'):'google-chrome'),[
    '--headless=new','--remote-debugging-port=0',`--user-data-dir=${profileDir}`,
    '--no-first-run','--no-default-browser-check','--use-fake-device-for-media-stream',
    '--use-file-for-fake-audio-capture='+wavPath,
    '--autoplay-policy=no-user-gesture-required','--mute-audio',
  ],{windowsHide:true,stdio:'ignore'});
  await until(()=>fs.existsSync(path.join(profileDir,'DevToolsActivePort')));
  const [port,wsPath]=fs.readFileSync(path.join(profileDir,'DevToolsActivePort'),'utf8').split(/\r?\n/);
  const ws=new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
  await new Promise(ok=>ws.addEventListener('open',ok));
  return {chrome,cdp:new CDP(ws)};
}
