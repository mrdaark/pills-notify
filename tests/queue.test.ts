import { expect,it } from 'vitest';
import { Store } from '../src/server/store.js';
import { checkedSpec } from '../src/schedule.js';
import { pushDiagnostics } from '../src/server/diagnostics.js';
import { pump } from '../src/server/queue.js';
it('groups eligible events, suppresses marks and duplicate sends, honors edits',async()=>{
 const db=new Store(':memory:','Europe/Moscow'); const now=(t:string)=>Date.parse(`2027-01-04T${t}+03:00`);
 const spec=(name:string,time:string)=>checkedSpec({name,start:'2027-01-04',length:{kind:'days',count:3},slots:[{id:'a',time,dose:'Тест'}]},true);
 const cs=['A','B','C','D'].map(n=>db.create(spec(n,'08:00')));
 for(const c of cs)db.revise(c.id,{spec:c.spec,activate:true,effective:'today',revision:0},now('07:00'));
 db.putSubscription({endpoint:'https://fcm.googleapis.com/fcm/send/synthetic',keys:{p256dh:'test',auth:'test'}},now('07:05'));
 db.mark(db.day('2027-01-04').find(e=>e.courseId===cs[0].id)!.id,'taken',now('07:52'));
 db.revise(cs[1].id,{spec:spec('B','09:00'),activate:true,effective:'today',revision:1},now('07:55'));
 const sends:string[]=[]; const send=async (_s:unknown,p:{tag:string})=>{sends.push(p.tag);};
 await pump(db,now('08:00'),send); await pump(db,now('08:05'),send);
 expect(sends).toEqual(['intake-2027-01-04-08:00']);
 expect(db.raw.prepare('SELECT count(*) AS n FROM deliveries').get()).toEqual({n:2});
 await pump(db,now('09:00'),send); expect(sends).toEqual(['intake-2027-01-04-08:00','intake-2027-01-04-09:00']);
 db.raw.close();
});

it('counts only recent, known unqueued misses on the first scan',async()=>{
 const db=new Store(':memory:','Europe/Moscow');
 const at=(t:string)=>Date.parse(`2027-01-04T${t}+03:00`);
 const date='2027-01-04', endpoint='https://fcm.googleapis.com/fcm/send/testing-first-scan';
 const times=['07:00','08:00','09:00','10:00','11:00'];
 try{
  const c=db.create({name:'Демо',start:date,length:{kind:'days',count:1},slots:times.map((time,i)=>({id:`dose-${i}`,time,dose:'Тест'}))});
  db.revise(c.id,{spec:c.spec,activate:true,effective:'today',revision:0},at('06:00'));
  const device={endpoint,keys:{auth:'demo',p256dh:'demo'}};
  db.putSubscription(device,at('06:30'));
  db.putSubscription(device,at('10:30')); // Updating an existing subscription preserves its creation time.
  db.putSubscription({...device,endpoint:endpoint+'-late'},at('10:30'));
  const events=db.day(date);
  db.mark(events[0].id,'taken',at('07:02'));
  db.mark(events[2].id,'taken',at('09:02'));
  db.mark(events[2].id,null,at('09:20')); // The removed mark's timestamp cannot be reconstructed.
  db.raw.prepare("INSERT INTO jobs(endpoint,day,at,state) VALUES (?,?,?,'done')").run(endpoint,date,at('10:00'));
  db.raw.prepare('INSERT INTO deliveries VALUES (?,?,?)').run(endpoint,events[3].id,date);
  db.mark(events[4].id,'taken',at('11:02'));
  const sends:string[]=[];
  const send=async (_s:unknown,p:{tag:string})=>{sends.push(p.tag);};
  await pump(db,at('11:11'),send);
  await pump(db,at('11:12'),send);
  expect(pushDiagnostics(db.raw,at('11:12'))).toMatchObject({missedJobs24h:1,failedJobs24h:0,pendingJobs:0});
  expect(db.raw.prepare('SELECT missed_at FROM push_misses').pluck().all()).toEqual([at('08:10')]);
  expect(sends).toEqual([]);
 }finally{db.raw.close();}
});

it('bounds first-scan history even for subscriptions that are more than a day old',async()=>{
 const db=new Store(':memory:','Europe/Moscow');
 const at=(t:string)=>Date.parse(`2027-01-04T${t}+03:00`);
 try{
  const c=db.create({name:'Демо',start:'2027-01-03',length:{kind:'days',count:2},slots:[{id:'dose',time:'08:00',dose:'Тест'}]});
  db.revise(c.id,{spec:c.spec,activate:true,effective:'today',revision:0},at('06:00')-86_400_000);
  db.putSubscription({endpoint:'https://fcm.googleapis.com/fcm/send/testing-old-sub',keys:{auth:'demo',p256dh:'demo'}},at('06:30')-86_400_000);
  await pump(db,at('08:11'),async()=>{});
  expect(db.raw.prepare('SELECT missed_at FROM push_misses').pluck().all()).toEqual([at('08:10')]);
 }finally{db.raw.close();}
});
