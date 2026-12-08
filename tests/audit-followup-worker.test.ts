import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect,it } from 'vitest';
import { pushDiagnostics } from '../src/server/diagnostics.js';
import { pump } from '../src/server/queue.js';
import { Store } from '../src/server/store.js';

it('records grouped jobs missed across an overnight restart without sending or counting them again',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'pwa-missed-test-'));
 const file=join(dir,'test.sqlite');
 const prev=Date.parse('2027-01-03T23:00:00+03:00');
 const due=Date.parse('2027-01-04T08:00:00+03:00');
 const resume=Date.parse('2027-01-04T08:11:00+03:00');
 const observe=(db:Store,time:number)=>pushDiagnostics(db.raw,time);
 let db=new Store(file,'Europe/Moscow');
 const calls:string[]=[];
 const send=async (_s:unknown,p:{tag:string})=>{calls.push(p.tag);};
 try{
  const a=db.create({name:'Демо А',start:'2027-01-04',length:{kind:'days',count:1},slots:[{id:'one',time:'08:00',dose:'Тест'}]});
  const b=db.create({name:'Демо Б',start:'2027-01-04',length:{kind:'days',count:1},slots:[{id:'two',time:'08:00',dose:'Тест'},{id:'three',time:'07:00',dose:'Тест'}]});
  for(const c of [a,b])db.revise(c.id,{spec:c.spec,activate:true,effective:'today',revision:0},prev);
  const sub=(suffix:string,stamp:number)=>db.putSubscription({endpoint:`https://fcm.googleapis.com/fcm/send/testing-gap-${suffix}`,keys:{auth:'demo',p256dh:'demo'}},stamp);
  sub('on-time',prev);
  db.mark(db.day('2027-01-04').find(e=>e.time==='07:00')!.id,'taken',Date.parse('2027-01-04T07:02:00+03:00'));
  await pump(db,prev,send);
  db.raw.close();db=new Store(file,'Europe/Moscow');
  sub('too-late',due+60_000);
  await pump(db,resume,send);
  expect(observe(db,resume)).toMatchObject({missedJobs24h:1,failedJobs24h:0,pendingJobs:0});
  db.raw.close();db=new Store(file,'Europe/Moscow');
  await pump(db,resume+5000,send);
  expect(observe(db,resume+5000)).toMatchObject({missedJobs24h:1});
  expect(observe(db,resume+86_400_000)).toMatchObject({missedJobs24h:0});
  expect(calls).toEqual([]);
 }finally{if(db.raw.open)db.raw.close();rmSync(dir,{recursive:true,force:true});}
});

it.each([['unrelated',1],['moved',0]])('counts a cancelled job after outage only when it is still due: %s',async (edit,misses)=>{
 const db=new Store(':memory:','Europe/Moscow');
 const at=(t:string)=>Date.parse(`2027-01-04T${t}+03:00`);
 const spec=(name:string,time:string)=>({name,start:'2027-01-04',length:{kind:'days',count:1},slots:[{id:'one',time,dose:'Тест'}]});
 try{
  const c=db.create(spec('Демо','08:00'));
  db.revise(c.id,{spec:c.spec,activate:true,effective:'today',revision:0},at('05:00'));
  db.putSubscription({endpoint:'https://fcm.googleapis.com/fcm/send/testing-cancelled',keys:{auth:'demo',p256dh:'demo'}},at('05:01'));
  const sent:string[]=[];
  const send=async (_s:unknown,p:{tag:string})=>{sent.push(p.tag);};
  await pump(db,at('06:00'),send);
  expect(db.raw.prepare('SELECT state FROM jobs WHERE at=?').pluck().get(at('08:00'))).toBe('pending');
  if(edit==='unrelated'){
   const b=db.create(spec('Другой курс','09:00'));
   db.revise(b.id,{spec:b.spec,activate:true,effective:'today',revision:0},at('07:00'));
  }else{
   db.revise(c.id,{spec:spec('Демо','09:00'),activate:true,effective:'today',revision:1},at('07:00'));
  }
  expect(db.raw.prepare('SELECT state FROM jobs WHERE at=?').pluck().get(at('08:00'))).toBe('cancelled');
  await pump(db,at('08:11'),send);
  await pump(db,at('08:12'),send);
  expect(pushDiagnostics(db.raw,at('08:12'))).toMatchObject({missedJobs24h:misses,failedJobs24h:0});
  expect(sent).toHaveLength(0);
 }finally{db.raw.close();}
});

it('bounds recovery to 24 hours and starts from the legacy heartbeat if there is no scan cursor',async()=>{
 const db=new Store(':memory:','Europe/Moscow');
 const prev=Date.parse('2027-01-03T05:00:00+03:00');
 const resume=Date.parse('2027-01-04T08:11:00+03:00');
 try{
  const c=db.create({name:'Демо',start:'2027-01-03',length:{kind:'days',count:2},slots:[{id:'one',time:'08:00',dose:'Тест'}]});
  db.revise(c.id,{spec:c.spec,activate:true,effective:'today',revision:0},prev);
  db.putSubscription({endpoint:'https://fcm.googleapis.com/fcm/send/testing-old-gap',keys:{auth:'demo',p256dh:'demo'}},prev);
  db.raw.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run('worker_last_seen',String(prev));
  const unexpected:string[]=[];
  await pump(db,resume,async (_s,p)=>{unexpected.push(p.tag);});
  expect(pushDiagnostics(db.raw,resume)).toMatchObject({missedJobs24h:1,failedJobs24h:0});
  expect(unexpected).toHaveLength(0);
 }finally{db.raw.close();}
});
