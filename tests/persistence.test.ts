import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {checkedSpec} from '../src/schedule.js';
import {Store} from '../src/server/store.js';
import {pump} from '../src/server/queue.js';

const now=(t:string)=>Date.parse(`2027-01-04T${t}+03:00`);
const spec=checkedSpec({name:'Демо',start:'2027-01-04',length:{kind:'days',count:3},slots:[{id:'one',time:'08:00',dose:'Тест'},{id:'two',time:'09:00',dose:'Тест'},{id:'three',time:'10:00',dose:'Тест'}]},true);
const endpoint='https://fcm.googleapis.com/fcm/send/testing-only';
it('persists retry and accepts no expired work after reopening, removes expired subscription',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'medication-test-'));
 const file=join(dir,'live.sqlite');
 let db=new Store(file,'Europe/Moscow');
 try {
  const c=db.create(spec);db.revise(c.id,{spec,activate:true,effective:'today',revision:0},now('07:00'));
  db.putSubscription({endpoint,keys:{auth:'demo',p256dh:'demo'}},now('07:05'));
  const calls:string[]=[];
  await pump(db,now('08:00'),async(_s,p)=>{calls.push(p.tag);throw {statusCode:503};});
  db.raw.close();db=new Store(file,'Europe/Moscow');
  await pump(db,now('08:01'),async(_s,p)=>{calls.push(p.tag);});
  await pump(db,now('09:11'),async(_s,p)=>{calls.push(p.tag);});
  await pump(db,now('10:01'),async(_s,p)=>{calls.push(p.tag);throw {statusCode:410};});
  expect(calls).toEqual(['intake-2027-01-04-08:00','intake-2027-01-04-08:00','intake-2027-01-04-10:00']);
  expect(db.subscription(endpoint)).toBeUndefined();
  expect(()=>new Store(file,'Europe/Berlin')).toThrow(/does not match/u);
 } finally {if(db.raw.open)db.raw.close();rmSync(dir,{recursive:true,force:true});}
});
it('restores a consistent SQLite backup including history',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'medication-backup-'));
 const db=new Store(join(dir,'live.sqlite'),'Europe/Moscow'), filename=join(dir,'backup.sqlite');
 try {
  const c=db.create(spec);db.revise(c.id,{spec,activate:true,effective:'today',revision:0},now('07:00'));
  db.mark(db.day('2027-01-04')[0].id,'taken',now('08:01'));
  await db.raw.backup(filename);
  const restored=new Store(filename,'Europe/Moscow');
  try {expect(restored.day('2027-01-04').map(e=>e.mark)).toEqual(['taken',null,null]);} finally{restored.raw.close();}
 }finally{db.raw.close();rmSync(dir,{recursive:true,force:true});}
});
