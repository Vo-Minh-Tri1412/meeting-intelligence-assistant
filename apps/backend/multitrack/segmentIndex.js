import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

// One writer per epoch, single backend instance per store. Rows are the commit markers.
export class SegmentIndex {
  constructor(dir,track,readonly=false) {
    this.track=track;this.dir=dir;
    this.db=new DatabaseSync(path.join(dir,track.track_id,'source.sqlite'),{readOnly:readonly});
    if(!readonly)this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS chunks(sequence INTEGER PRIMARY KEY,first_sample INTEGER UNIQUE NOT NULL,
      sample_count INTEGER NOT NULL,byte_count INTEGER NOT NULL,sha256 TEXT NOT NULL,segment TEXT NOT NULL,
      offset INTEGER NOT NULL,graph_frame INTEGER);
      CREATE INDEX IF NOT EXISTS segment_order ON chunks(segment,offset);`);
    this.bySeq=this;
    const stat=this.db.prepare('SELECT count(*) AS n,coalesce(sum(byte_count),0) AS bytes,coalesce(max(first_sample+sample_count),0) AS highEnd,count(distinct segment) AS segments FROM chunks').get();
    this.length=stat.n;this.bytes=stat.bytes;this.highEnd=stat.highEnd;this.segmentCount=stat.segments;
    this.next=this.length?this.db.prepare('SELECT min(c.sequence+1) AS n FROM chunks c LEFT JOIN chunks d ON d.sequence=c.sequence+1 WHERE d.sequence IS NULL').get().n:0;
    if(!this.get(0))this.next=0;
    this.segmentEntries=0;
    this.last=this.db.prepare('SELECT * FROM chunks ORDER BY rowid DESC LIMIT 1').get();
  }
  wrap(row){return row&&{...row,file:this.track.track_id+'/'+row.sequence+'.f32le'};}
  get(seq){return this.wrap(this.db.prepare('SELECT * FROM chunks WHERE sequence=?').get(seq));}
  *[Symbol.iterator](){for(const c of this.db.prepare('SELECT * FROM chunks ORDER BY sequence').iterate())yield this.wrap(c);}
  *range(start,end){
    const first=this.db.prepare('SELECT first_sample FROM chunks WHERE first_sample<=? ORDER BY first_sample DESC LIMIT 1').get(start)?.first_sample??start;
    for(const row of this.db.prepare('SELECT * FROM chunks WHERE first_sample>=? AND first_sample<? ORDER BY first_sample').iterate(first,end))
      if(row.first_sample+row.sample_count>start)yield this.wrap(row);
  }
  assign(chunk,seconds) {
    const last=this.last;
    const rotate=!last||this.segmentEntries>=1024||last.first_sample+last.sample_count!==chunk.first_sample||
      last.offset+last.byte_count+chunk.byte_count>seconds*this.track.sample_rate*this.track.channels*4;
    chunk.segment=rotate?'seg-'+chunk.sequence+'.pcm':last.segment;
    chunk.offset=rotate?0:last.offset+last.byte_count;
    return path.join(this.dir,this.track.track_id,chunk.segment);
  }
  commit(c){
    this.db.prepare('INSERT INTO chunks VALUES(?,?,?,?,?,?,?,?)').run(c.sequence,c.first_sample,c.sample_count,c.byte_count,c.sha256,c.segment,c.offset,c.graph_frame??null);
    this.segmentEntries=c.offset?this.segmentEntries+1:1;
    if(!c.offset)this.segmentCount++;
    this.last=c;this.length++;this.bytes+=c.byte_count;this.highEnd=Math.max(this.highEnd,c.first_sample+c.sample_count);
    if(c.sequence===this.next){this.next++;while(this.next<=this.length&&this.get(this.next))this.next++;}
  }
  allocatedBytes(){
    const stat=this.db.prepare('SELECT page_count AS pages,page_size AS size FROM pragma_page_count(),pragma_page_size()').get();
    const wal=path.join(this.dir,this.track.track_id,'source.sqlite-wal');
    return stat.pages*stat.size+(fs.existsSync(wal)?fs.statSync(wal).size:0);
  }
  auditTails(){
    const expected=new Map(this.db.prepare('SELECT segment,max(offset+byte_count) AS size FROM chunks GROUP BY segment').all().map(x=>[x.segment,x.size]));
    const folder=path.join(this.dir,this.track.track_id);
    return fs.readdirSync(folder).filter(n=>/^seg-\d+\.pcm$/.test(n)&&fs.statSync(path.join(folder,n)).size!==expected.get(n));
  }
  toJSON(){return undefined;} // Reopen the disk index on restart.
  close(){if(this.db.isOpen)this.db.close();}
}
