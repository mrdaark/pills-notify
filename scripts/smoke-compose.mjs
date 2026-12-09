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
const env={...process.env,PUBLIC_ORIGIN:origin,APP_BIND_IP:'127.0.0.1',APP_PORT:String(port),APP_USER:'smoke',APP_PASSWORD:password,APP_TZ:'Europe/Moscow',VAPID_PUBLIC_KEY:publicKey,VAPID_PRIVATE_KEY:privateKey,VAPID_SUBJECT:'mailto:smoke@example.test'};
const compose=(...args)=>execFileSync('docker',['compose','--env-file','/dev/null','-p',project,...args],{env,encoding:'utf8',timeout:90_000});
const request=(path,options)=>fetch(origin+path,{...options,signal:AbortSignal.timeout(2500)});
async function ready(){
 for(let i=0;i<30;i++){
  const r=await request('/api/info').catch(()=>null);
  if(r?.status===401&&r.headers.get('www-authenticate')===null)return;
  await delay(500);
 }
 throw new Error('Loopback API did not return 401 without a Basic challenge.');
}
try {
 compose('config','--quiet');
 compose('up','--no-build','-d','--wait','--wait-timeout','60');
 await ready();
 assert.equal((await request('/api/courses')).status,401);
 assert.equal((await request('/api/push/diagnostics')).status,401);
 assert.equal((await request('/')).status,200);
 assert.equal((await request('/sw.js')).status,200);
 const m=await request('/manifest.webmanifest');assert.equal(m.status,200);
 const manifest=await m.json();assert.equal(manifest.display,'standalone');assert.equal(manifest.name,'Таблеточки');
 for (const {src} of manifest.icons){
  const icon=await request(src);assert.equal(icon.status,200);assert.equal(icon.headers.get('content-type'),'image/png');
 }
 assert.equal((await request('/icons/capsule.svg')).headers.get('content-type'),'image/svg+xml');
 assert.equal((await request('/icons/suppository.svg')).headers.get('content-type'),'image/svg+xml');
 const login=await request('/api/auth/login',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({username:env.APP_USER,password,remember:true})});
 assert.equal(login.status,200);
 assert.equal((await login.json()).publicKey,publicKey);
 const cookies=login.headers.getSetCookie();assert.equal(cookies.length,1);
 const cookie=cookies[0].split(';',1)[0];assert.ok(cookie.includes('='));
 const get=(path)=>request(path,{headers:{cookie}});
 const created=await request('/api/courses',{method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify({name:'Synthetic smoke test',length:{kind:'days',count:1},slots:[]})});
 assert.equal(created.status,201);
 const draft=await created.json();assert.equal(draft.active,false);
 compose('restart','app');await ready();
 // Reuse the pre-restart session rather than logging in again.
 const resumed=await get('/api/courses');assert.equal(resumed.status,200);
 const saved=await resumed.json();assert.deepEqual(saved.map(c=>c.id),[draft.id]);
 assert.match(compose('logs','worker'),/Push worker ready/);
 assert.equal(JSON.parse(compose('ps','worker','--format','json')).Health,'healthy');
 const diag=await get('/api/push/diagnostics');assert.equal(diag.status,200);
 const diagnostics=await diag.json();
 assert.match(diagnostics.workerLastSeen,/Z$/);
 assert.equal(diagnostics.lastSuccessfulPush,null);
 assert.equal(diagnostics.missedJobs24h,0);
 const state=compose('ps','--status','running','--services').trim().split(/\s+/).sort();assert.deepEqual(state,['app','worker']);
 const logout=await request('/api/auth/logout',{method:'POST',headers:{cookie,origin}});
 assert.equal(logout.status,204);
 assert.equal((await get('/api/courses')).status,401);
 console.log('Compose smoke passed: public PWA assets, private API, worker, and session/data persistence across restart.');
} finally {compose('down','-v','--remove-orphans');}
