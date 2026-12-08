import {chmodSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {dataConfig} from './config.js';
import {pushConfig} from './push.js';
import {pump} from './queue.js';
import {setTimestamp} from './diagnostics.js';
import {Store} from './store.js';
process.umask(0o077);
const {file,zone}=dataConfig(),{send}=pushConfig();
if(!send)throw new Error('Push worker needs VAPID keys.');
const store=new Store(file,zone);
chmodSync(file,0o600);
const stop=new AbortController();
for(const signal of ['SIGINT','SIGTERM'] as const) process.once(signal,()=>stop.abort());
console.log('Push worker ready.');
let lastBeat=0;
function heartbeat(force=false){
 const now=Date.now();
 if(force||now>=lastBeat+5000){
  setTimestamp(store.raw,'worker_last_seen',now);
  lastBeat=now;
 }
}
try {
 while(!stop.signal.aborted){
  try {
   await pump(store,Date.now(),send,Date.now,({reason,code})=>console.warn(`Web Push: ${reason}, status=${code||'none'}`),heartbeat);
   heartbeat(true);
  }
  catch {console.error('Push worker iteration failed. No payload was logged.');}
  try {await delay(5_000,undefined,{signal:stop.signal});} catch(e){if(!stop.signal.aborted)throw e;}
 }
}finally{store.raw.close();}
