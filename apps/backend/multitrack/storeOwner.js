import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

// OS-backed lifetime lock. SQLite releases it on exit, including process termination.
export function ownCaptureRoot(root){
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const db=new DatabaseSync(path.join(root,'.storage-owner.sqlite'));
  try{db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');}
  catch(error){db.close();throw Error('Capture root already in use',{cause:error});}
  return ()=>{if(db.isOpen)db.close();};
}
