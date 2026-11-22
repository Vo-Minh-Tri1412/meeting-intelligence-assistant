import {createHmac,createHash} from 'node:crypto';
export function rtcConfig(account,env=process.env,now=Date.now()){
  if(env.MULTITRACK_FORCE_RELAY==='true'&&!env.MULTITRACK_TURN_URL)throw Error('Forced relay requires configured TURN');
  const iceServers=[{urls:'stun:stun.l.google.com:19302'}];
  if(env.MULTITRACK_TURN_URL){
    const urls=env.MULTITRACK_TURN_URL.split(',').map(s=>s.trim());
    if(urls.some(s=>!/^turns?:[^\s]+$/.test(s))||!env.MULTITRACK_TURN_SHARED_SECRET||env.MULTITRACK_TURN_SHARED_SECRET.length<32)throw Error('TURN requires valid URLs and server-side shared secret>=32 characters');
    const username=`${Math.floor(now/1000)+3600}:${createHash('sha256').update(account).digest('hex').slice(0,16)}`;
    iceServers.push({urls,username,credential:createHmac('sha1',env.MULTITRACK_TURN_SHARED_SECRET).update(username).digest('base64')});
  }
  return {iceServers,iceTransportPolicy:env.MULTITRACK_FORCE_RELAY==='true'?'relay':'all'};
}
