import {location,readChunkAsync} from './sourceReader.js';
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {DatabaseSync} from 'node:sqlite';
import {project} from './timeline.js';

export class StreamingJournal {
  constructor(directory){
    this.meetingId=path.basename(directory);
    this.db=new DatabaseSync(path.join(directory,'streaming.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,track TEXT,segment TEXT,rev INTEGER,status TEXT,row TEXT,UNIQUE(track,segment,rev));
      CREATE TABLE IF NOT EXISTS latest_events(segment TEXT PRIMARY KEY,id INTEGER NOT NULL,track TEXT NOT NULL,rev INTEGER NOT NULL,status TEXT NOT NULL,row TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS latest_events_id ON latest_events(id DESC);
      CREATE TABLE IF NOT EXISTS progress(track TEXT PRIMARY KEY,seq INTEGER,saved_cursor INTEGER,processed INTEGER,finalized INTEGER,status TEXT);
      CREATE TABLE IF NOT EXISTS snapshots(identity TEXT,k TEXT,args TEXT,response TEXT,PRIMARY KEY(identity,k));
      CREATE TABLE IF NOT EXISTS exchanges(seq INTEGER PRIMARY KEY AUTOINCREMENT,exchange_id TEXT UNIQUE NOT NULL,at INTEGER NOT NULL,mode TEXT NOT NULL,identity TEXT NOT NULL,is_fixture INTEGER NOT NULL,request_id TEXT,snapshot_key TEXT,query_type TEXT NOT NULL,start_ms INTEGER,end_ms INTEGER,since_cursor TEXT,policy TEXT NOT NULL,wait_ms INTEGER,http_status INTEGER NOT NULL,latency_ms REAL NOT NULL,snapshot_status TEXT,payload_sha256 TEXT,mapped_count INTEGER,unmapped_count INTEGER,track_count INTEGER,coverage_summary TEXT,delivery_status TEXT NOT NULL,error TEXT);
      CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT);
      CREATE TABLE IF NOT EXISTS access_log(at INTEGER,identity TEXT,mode TEXT);`);
    if(!this.db.prepare('SELECT count(*) AS n FROM latest_events').get().n){
      this.db.exec('INSERT OR IGNORE INTO latest_events SELECT segment,id,track,rev,status,row FROM events WHERE id IN (SELECT max(id) FROM events GROUP BY segment)');
    }
    this.db.prepare("INSERT OR IGNORE INTO settings VALUES('cursor_key',?)").run(randomBytes(32).toString('hex'));
    this.cursorKey=this.db.prepare("SELECT v FROM settings WHERE k='cursor_key'").get().v;
  }
  mark(track){return this.db.prepare('SELECT * FROM progress WHERE track=?').get(track);}
  commit(track,response,seq,cursor,status){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      for(const row of response.rows){
        const segment=track.track_id+':'+row.key;
        const prev=this.db.prepare('SELECT rev,status FROM events WHERE track=? AND segment=? ORDER BY rev DESC LIMIT 1').get(track.track_id,segment);
        if(prev?.status==='FINAL'||row.revision!==(prev?.rev??0)+1)throw Error('Invalid transcript revision');
        const record={meeting_id:this.meetingId,namespace:'streaming_s01',track_id:track.track_id,participant_id:track.participant_id,
          recording_epoch:track.recording_epoch,turn_id:track.turn_id,segment_id:segment,revision:row.revision,
          status:row.status,text:row.text,disposition:row.disposition||'CURRENT',
          superseded_by:row.superseded_by!=null?track.track_id+':'+row.superseded_by:null,source_sample_start:row.source_sample_start,source_sample_end:row.source_sample_end,
          source_sample_rate:track.sample_rate,source_provenance:'COMMITTED_PCM_VAD_S01',end_provisional:row.status==='PARTIAL',speaker_id:null,speaker_attribution:'UNVERIFIED_TRACK_OWNER_ONLY'};
        const serialized=JSON.stringify(record);
        const info=this.db.prepare('INSERT INTO events(track,segment,rev,status,row) VALUES(?,?,?,?,?)').run(track.track_id,segment,row.revision,row.status,serialized);
        this.db.prepare('INSERT OR REPLACE INTO latest_events(segment,id,track,rev,status,row) VALUES(?,?,?,?,?,?)').run(segment,Number(info.lastInsertRowid),track.track_id,row.revision,row.status,serialized);
      }
      this.db.prepare('INSERT OR REPLACE INTO progress VALUES(?,?,?,?,?,?)').run(track.track_id,seq,cursor,response.processed,response.finalized,status);
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  verifyReplay(track,rows,after) {
    if(!rows.length)return after;
    const expected=this.db.prepare('SELECT id,row FROM events WHERE track=? AND id>? ORDER BY id LIMIT ?').all(track.track_id,after,rows.length);
    for(const [i,row] of rows.entries()){
      const found=expected[i];
      if(!found)throw Error('S01 replay diverged at revision');
      const old=JSON.parse(found.row);
      if(old.segment_id!==track.track_id+':'+row.key||old.revision!==row.revision)throw Error('S01 replay revision order changed');
      if(old.status!==row.status||old.text!==row.text||old.source_sample_start!==row.source_sample_start||
        old.source_sample_end!==row.source_sample_end||old.disposition!==(row.disposition||'CURRENT')||
        old.superseded_by!==(row.superseded_by==null?null:track.track_id+':'+row.superseded_by))
        throw Error('S01 replay differs from immutable journal');
    }
    return expected.at(-1).id;
  }
  export(directory,meetingId,state,trackId=null){
    const file=path.join(directory,trackId?`s01-${trackId}.jsonl`:'streaming_s01.jsonl');
    const fd=fs.openSync(file,'wx');
    const rows=trackId?this.db.prepare('SELECT row FROM events WHERE track=? ORDER BY id').iterate(trackId):this.db.prepare('SELECT row FROM events ORDER BY id').iterate();
    try{for(const r of rows){const row=JSON.parse(r.row),t=state.tracks.find(t=>t.track_id===row.track_id);fs.writeFileSync(fd,JSON.stringify({...row,meeting_id:meetingId,...project(state,t,row.source_sample_start,row.source_sample_end)})+'\n');}}
    finally{fs.closeSync(fd);}
    return file;
  }
}

// Only a disk cursor per track is queued. One native call can be in flight.
export class StreamingWorker {
  constructor(store,root,maxStreams=16){
    this.maxStreams=maxStreams;this.admitted=new Set();this.store=store;this.root=root;this.active=new Map();this.journals=new Map();this.running=false;this.callCount=0;
  }
  prewarm(){
    if(this.warming||this.child||this.running||this.failed)return;
    const at=performance.now();
    this.warming=this.call({warm:true}).then(reply=>{
      if(reply.error)throw Error(reply.error);
      if(!reply.warmed)throw Error('S01 prewarm failed');
      this.runtimeExecutable=reply.python_executable;
      this.startup={status:'WARM',elapsed_ms:performance.now()-at};
    }).catch(e=>{this.lastError=e?.message||'S01 prewarm failed';this.startup={status:'FAILED',error:this.lastError,elapsed_ms:performance.now()-at};this.failed=true;})
      .finally(()=>{this.warming=null;if(this.closing)this.close();});
  }
  journal(id){
    if(!this.journals.has(id)){
      const journal=new StreamingJournal(this.store.dir(id));
      if(this.store.restartIds?.has(id)){
        journal.db.prepare("UPDATE progress SET status='BLOCKED_RESTART' WHERE status='RUNNING'").run();
        for(const track of this.store.required(id).tracks){
          if(!journal.mark(track.track_id)&&track.turn_id)journal.commit(track,{rows:[],processed:0,finalized:0},0,0,'BLOCKED_RESTART');
        }
        this.store.restartIds.delete(id);
      }
      this.journals.set(id,journal);
    }
    return this.journals.get(id);
  }
  add(id,track){
    if(this.storageFailure)return;
    if(this.admitted.size>=this.maxStreams||this.failed){
      try{this.journal(id).commit(track,{rows:[],processed:0,finalized:0},0,0,this.failed?'BLOCKED_WORKER':'BLOCKED_OVERLOAD');}
      catch{this.storageFailure='S01_JOURNAL_UNAVAILABLE';}return;
    }
    this.admitted.add(track.track_id);
    this.active.set(track.track_id,{id,track,seq:0,cursor:0,processed:0,finalized:0});
  }
  replay(item){
    const mark=this.journal(item.id).mark(item.track.track_id);
    Object.assign(item,{seq:0,cursor:0,processed:0,finalized:0,replayed:0,replayHead:0,contiguousEnd:null,replayMark:mark?.seq?mark:null});
  }
  recoverCommitted(){
    for(const id of [...this.store.restartIds]){
      if(!this.store.required(id).tracks.some(t=>t.storage&&t.streaming_requested)||!fs.existsSync(path.join(this.store.dir(id),'streaming.sqlite')))continue;
      const j=this.journal(id);
      for(const track of this.store.required(id).tracks){
        const mark=j.mark(track.track_id);
        if(mark?.status!=='BLOCKED_RESTART'||!track.storage||!track.streaming_requested||!track.turn_id)continue;
        if(this.admitted.size>=this.maxStreams)continue;
        this.add(id,track);
        const item=this.active.get(track.track_id);
        if(item)this.replay(item);
      }
    }
    if(this.active.size)this.wake();
  }
  backlogSeconds(){
    let peak=0;
    for(const item of [...this.active.values(),...(this.dispatching?[this.dispatching]:[])]){
      const t=item.track;peak=Math.max(peak,(this.store.chunkIndex(t).highEnd-item.processed)/t.sample_rate);
    }
    return peak;
  }
  wake(){
    if(this.running||this.storageFailure)return;
    this.running=true;setImmediate(()=>{void this.pump().catch(()=>{this.storageFailure='S01_JOURNAL_UNAVAILABLE';});});
  }
  async pump(){
    try{
      if(this.warming)await this.warming;
      for(;;){
        let picked;
        for(const [key,item] of this.active){
          const chunk=this.store.chunkIndex(item.track).bySeq.get(item.seq);
          if(chunk||item.track.closed||item.track.failure){picked={key,item,chunk};break;}
        }
        if(!picked)return;
        const {key,item,chunk}=picked,{id,track}=item;
        this.active.delete(key);this.dispatching=item;
        const previous={seq:item.seq,cursor:item.cursor,processed:item.processed,finalized:item.finalized};
        const lease=this.store.pin(id,key);
        try{
          const gap=Boolean(chunk&&chunk.first_sample>item.cursor&&Number.isSafeInteger(chunk.graph_frame));
          if(chunk && chunk.first_sample!==item.cursor&&!gap)throw Error('MISSING_AUDIO');
          if(gap)item.contiguousEnd??=item.cursor;
          const eof=!chunk;
          const dispatch=performance.now();
          let source=chunk?location(this.store.dir(id),track,chunk):{};
          if(chunk&&lease.generation?.segments[chunk.segment]){
            const raw=await readChunkAsync(this.store.dir(id),track,chunk,lease.generation);
            source={inline:raw.toString('base64'),length:raw.length,sha256:chunk.sha256};
          }
          const diagnostics=process.env.MULTITRACK_S01_DIAGNOSTICS==='true'&&(eof||gap||item.seq%10===0);
          const result=await this.call({profile:Boolean(this.store.observe),diagnostics,track_id:key,first:chunk?.first_sample??item.cursor,gap_before:gap,eof,rate:track.sample_rate,channels:track.channels,
            ambient_warmup:track.s01_ambient_warmup===true,
            ...source});
          if(result.error)throw Error(result.error);
          if(item.contiguousEnd!=null)result.finalized=Math.min(result.finalized,item.contiguousEnd);
          if(chunk){item.cursor=chunk.first_sample+chunk.sample_count;item.seq++;}
          Object.assign(item,{processed:result.processed,finalized:result.finalized});
          const status=eof?(item.contiguousEnd!=null||track.failure||track.integrity?.status==='INCOMPLETE'||item.seq!==track.final_sequence||item.cursor!==track.final_sample?'INCOMPLETE':'FINALIZED'):'RUNNING';
          const returned=performance.now();
          const journal=this.journal(id);
          if(item.replayMark){
            if(eof)throw Error('S01 recovery missing committed input');
            item.replayHead=journal.verifyReplay(track,result.rows,item.replayHead);
            item.replayed+=result.rows.length;
            if(item.seq===item.replayMark.seq){
              const count=journal.db.prepare('SELECT count(*) AS n FROM events WHERE track=?').get(key).n;
              if(item.replayed!==count||item.processed!==item.replayMark.processed||item.cursor!==item.replayMark.saved_cursor||
                item.finalized!==item.replayMark.finalized)throw Error('S01 recovery checkpoint mismatch');
              item.replayMark=null;
            }
          }else journal.commit(track,result,item.seq,item.cursor,status);
          if(diagnostics&&result.vad_diagnostics){
            console.info('S01 diagnostics',JSON.stringify({track_id:key,seq:item.seq,eof,
              processed:item.processed,finalized:item.finalized,...result.vad_diagnostics}));
          }
          const backlog_s=Math.max(0,(this.store.chunkIndex(track).highEnd??track.bytes/(4*track.channels))-item.processed)/track.sample_rate;
          this.store.observe?.({stage:'asr',track:key,seq:item.seq,eof,worker:result.timings_ms,cpu:result.worker_cpu_ms,rss:result.worker_rss,
            dispatch_ms:returned-dispatch,journal_ms:performance.now()-returned,processed:item.processed,finalized:item.finalized,
            backlog_s,rows:result.rows.map(({status,source_sample_end})=>({status,source_sample_end}))});
          this.store.onDemoMetric?.({stage:'asr',meetingId:id,track,eof,backlog_s,rows:result.rows});
          if(!eof)this.active.set(key,item);else this.admitted.delete(key);
        }catch(e){
          if(this.failed&&!this.restarted&&!this.closing){
            this.restarted=true;this.failed=false;
            this.active.set(key,item);
            for(const entry of this.active.values())this.replay(entry);
            continue;
          }
          this.admitted.delete(key);
          if(item.replayMark){
            this.journal(id).db.prepare('UPDATE progress SET status=? WHERE track=?').run('BLOCKED: '+e.message,key);
            continue;
          }
          this.journal(id).commit(track,{rows:[],processed:previous.processed,finalized:previous.finalized},previous.seq,previous.cursor,'BLOCKED: '+e.message);
        }finally{lease.release();}
      }
    }finally{this.running=false;this.dispatching=null;if(this.closing)this.close();}
  }
  call(message){
    if(this.failed)throw Error('Worker unavailable after state loss');
    if(!message?.warm)this.callCount=(this.callCount||0)+1;
    if(!this.child){
      const venvDir=process.env.MULTITRACK_RUNTIME_VENV||path.join(this.root,'.venv');
      const venvPy=path.join(venvDir,process.platform==='win32'?'Scripts/python.exe':'bin/python');
      const env={...process.env,PYTHONPATH:['apps/api/src','packages/audio/src','packages/contracts/src'].map(p=>path.join(this.root,p)).join(path.delimiter),
        VIRTUAL_ENV:venvDir};
      const py=process.env.MULTITRACK_PY_LAUNCHER||((process.env.MULTITRACK_RUNTIME_VENV||fs.existsSync(venvPy))?venvPy:(process.platform==='win32'?'py':'python3'));
      // UTF-8 mode: the repo path may contain non-ASCII characters (e.g. Vietnamese folder names).
      const child=spawn(py,['-X','utf8','-u','-m','meeting_api.multitrack_stream'],{cwd:this.root,windowsHide:true,env,stdio:['pipe','pipe','ignore']});
      this.child=child;
      const lost=()=>{if(this.child===child){this.child=null;this.failed=true;this.pending?.reject(Error('S01 worker lost'));}};
      child.once('error',lost);child.once('exit',lost);child.stdin.on('error',lost);
      readline.createInterface({input:child.stdout}).on('line',line=>{
        if(this.child!==child)return;
        try{this.pending?.resolve(JSON.parse(line));}catch{this.pending?.reject(Error('Invalid S01 response'));}
      });
    }
    let timer;
    return new Promise((resolve,reject)=>{
      timer=setTimeout(()=>{this.failed=true;const expired=this.child;this.child=null;expired?.kill();reject(Error('S01 processing deadline'));},60000);
      this.pending={resolve,reject};this.child.stdin.write(JSON.stringify(message)+'\n');
    }).finally(()=>{clearTimeout(timer);this.pending=null;});
  }
  releaseJournal(id){this.journals.get(id)?.db.close();this.journals.delete(id);}
  close(){this.closing=true;if(this.running||this.warming)return;this.child?.stdin.end();for(const id of this.journals.keys())this.releaseJournal(id);this.onClosed?.();this.onClosed=null;}
}
