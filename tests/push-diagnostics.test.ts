import {expect,it} from 'vitest';
import {app} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {pump} from '../src/server/queue.js';
import {sessionHeaders} from './session-fixture.js';

const date='2027-01-04';
const at=(t:string)=>Date.parse(`${date}T${t}+03:00`);
const endpoint='https://fcm.googleapis.com/fcm/send/testing-diagnostics';
function fixture(){
 const db=new Store(':memory:','Europe/Moscow');
 const c=db.create({name:'Демо',start:date,length:{kind:'days',count:1},slots:[{id:'one',time:'08:00',dose:'Тест'},{id:'two',time:'09:00',dose:'Тест'}]});
 db.revise(c.id,{spec:c.spec,activate:true,effective:'today',revision:0},at('07:00'));
 db.putSubscription({endpoint,keys:{auth:'demo',p256dh:'demo'}},at('07:05'));
 return db;
}
it.each([['90'],[new Date(at('08:01:30')).toUTCString()]])('retains a 408 and honors Retry-After %s',async after=>{
 const db=fixture();
 try{
  const calls:string[]=[];
  const send=async ()=>{calls.push('sent');if(calls.length===1)throw {statusCode:408,headers:{'retry-after':after},body:'Do not expose provider details.'};};
  await pump(db,at('08:00'),send);
  expect(db.raw.prepare('SELECT state,next_at FROM jobs WHERE at=?').get(at('08:00'))).toEqual({state:'pending',next_at:at('08:01:30')});
  await pump(db,at('08:01'),send); expect(calls).toHaveLength(1);
  await pump(db,at('08:01:30'),send); expect(calls).toHaveLength(2);
 }finally{db.raw.close();}
});
it('advances worker progress between slow sends in a single batch',async()=>{
 const db=fixture();
 try {
  for(let i=0;i<20;i++)db.putSubscription({endpoint:endpoint+i,keys:{auth:'demo',p256dh:'demo'}},at('07:05'));
  let now=at('08:00'), observed=now, count=0;
  await pump(db,now,async()=>{
   expect(now-observed).toBeLessThan(12_000);
   now+=10_000;
   count++;
  },()=>now,()=>{},()=>{observed=now;});
  expect(count).toBe(21);
 }finally{db.raw.close();}
});
it('does not retry after expiry and reports only aggregate diagnostics over the protected API',async()=>{
 const db=fixture();
 const origin='https://app.example.test', password='synthetic-diagnostics-password';
 const clock=at('09:11');
 const s=app(db,{origin,user:'test',password,publicKey:'',now:()=>clock});
 try{
  await pump(db,at('08:00'),async()=>{});
  await pump(db,at('09:00'),async()=>{throw {statusCode:429,headers:{'retry-after':'900'}};});
  await pump(db,clock,async()=>{throw new Error('an expired job should not send');});
  db.raw.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run('worker_last_seen',String(clock));
  const url='/api/push/diagnostics';
  expect((await s.inject(url)).statusCode).toBe(401);
  const r=await s.inject({url,headers:await sessionHeaders(s,origin,'test',password)});
  expect(r.statusCode).toBe(200);
  expect(r.headers['cache-control']).toBe('no-store');
  expect(r.json()).toEqual({workerLastSeen:new Date(clock).toISOString(),lastSuccessfulPush:new Date(at('08:00')).toISOString(),pendingJobs:0,failedJobs24h:1,missedJobs24h:0,activeSubscriptions:1});
 }finally{await s.close();db.raw.close();}
});
