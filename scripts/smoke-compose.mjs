import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import webpush from 'web-push';

// Disposable project, test keys, an empty isolated volume, loopback only.
const reserve=createServer();
await new Promise((ok,fail)=>reserve.listen(0,'127.0.0.1',ok).once('error',fail));
const {port}=reserve.address();
await new Promise((ok,fail)=>reserve.close(e=>e?fail(e):ok()));
const project='pills-notify-smoke-'+randomBytes(6).toString('hex');
const origin=`http://127.0.0.1:${port}`;
const password=randomBytes(24).toString('base64url'), {publicKey,privateKey}=webpush.generateVAPIDKeys();
const env={...process.env,PUBLIC_ORIGIN:origin,APP_PORT:String(port),APP_USER:'smoke',APP_PASSWORD:password,APP_TZ:'Europe/Moscow',VAPID_PUBLIC_KEY:publicKey,VAPID_PRIVATE_KEY:privateKey,VAPID_SUBJECT:'mailto:smoke@example.test'};
const compose=(...args)=>execFileSync('docker',['compose','--env-file','/dev/null','-p',project,...args],{env,encoding:'utf8',timeout:90_000});
const auth='Basic '+Buffer.from('smoke:'+password).toString('base64');
const get=(p)=>fetch(origin+p,{headers:{authorization:auth},signal:AbortSignal.timeout(1500)});
async function ready(){
 for(let i=0;i<30;i++){
  const r=await get('/api/info').catch(()=>null);
  if(r?.ok)return r.json();
  await delay(500);
 }
 throw new Error('Loopback API did not become ready.');
}
try {
 compose('config','--quiet');
 compose('up','--no-build','-d','--wait','--wait-timeout','60');
 assert.equal((await ready()).publicKey,publicKey);
 assert.equal((await fetch(origin+'/api/courses')).status,401);
 const m=await get('/manifest.webmanifest');
 const manifest=await m.json();assert.equal(manifest.display,'standalone');assert.equal(manifest.name,'Таблеточки');
 for (const {src} of manifest.icons){
  const icon=await get(src);assert.equal(icon.status,200);assert.equal(icon.headers.get('content-type'),'image/png');
 }
 assert.equal((await get('/icons/capsule.svg')).headers.get('content-type'),'image/svg+xml');
 assert.equal((await get('/icons/suppository.svg')).headers.get('content-type'),'image/svg+xml');
 const created=await fetch(origin+'/api/courses',{method:'POST',headers:{authorization:auth,origin,'content-type':'application/json'},body:JSON.stringify({name:'Synthetic smoke test',length:{kind:'days',count:1},slots:[]})});
 assert.equal(created.status,201);
 const draft=await created.json();assert.equal(draft.active,false);
 compose('restart','app');await ready();
 const saved=await (await get('/api/courses')).json();assert.deepEqual(saved.map(c=>c.id),[draft.id]);
 assert.match(compose('logs','worker'),/Push worker ready/);
 assert.equal(JSON.parse(compose('ps','worker','--format','json')).Health,'healthy');
 const diagnostics=await (await get('/api/push/diagnostics')).json();
 assert.match(diagnostics.workerLastSeen,/Z$/);
 assert.equal(diagnostics.lastSuccessfulPush,null);
 assert.equal(diagnostics.missedJobs24h,0);
 const state=compose('ps','--status','running','--services').trim().split(/\s+/).sort();assert.deepEqual(state,['app','worker']);
 console.log('Compose smoke passed: private API, PWA assets, worker, and SQLite persistence.');
} finally {compose('down','-v','--remove-orphans');}
