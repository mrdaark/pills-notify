import {expect,it} from 'vitest';
import {app} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {checkedSpec} from '../src/schedule.js';
import {pump} from '../src/server/queue.js';
import {sessionHeaders} from './session-fixture.js';
const origin='https://app.example.test';
const password='synthetic-test-password';
const date='2027-01-04';
const at=(t:string)=>Date.parse(`${date}T${t}+03:00`);
const spec=(time:string,dose='A',name='Демо')=>({name,start:date,length:{kind:'days',count:3},slots:[{id:'a',time,dose}]});
function fixture(){
 const db=new Store(':memory:','Europe/Moscow');
 const c=db.create(spec('08:00'));
 db.revise(c.id,{spec:c.spec,activate:true,effective:'today',revision:0},at('06:00'));
 let now=at('07:55');
 const server=app(db,{origin,user:'test',password,publicKey:'',now:()=>now});
 return {db,c,server,setTime:(t:string)=>{now=at(t);}};
}
it('rejects a stale mark and undo after a changed occurrence or newer mark',async()=>{
 const {db,c,server}=fixture();
 try {
  const headers=await sessionHeaders(server,origin,'test',password);
  const old=db.day(date)[0];
  db.revise(c.id,{spec:spec('09:00','B'),activate:true,effective:'today',revision:1},at('07:52'));
  const url=`/api/intake/${encodeURIComponent(old.id)}`;
  const stale=await server.inject({method:'PUT',url,headers,payload:{status:'taken',version:1,markRevision:0}});
  expect(stale.statusCode).toBe(409);
  expect(db.day(date)[0]).toMatchObject({dose:'B',mark:null});
  const valid=await server.inject({method:'PUT',url,headers,payload:{status:'taken',version:2,markRevision:0}});
  expect(valid.statusCode).toBe(200);
  const staleUndo=await server.inject({method:'PUT',url,headers,payload:{status:null,version:2,markRevision:0}});
  expect(staleUndo.statusCode).toBe(409);
  expect(db.day(date)[0].mark).toBe('taken');
 }finally{await server.close();db.raw.close();}
});
it('requires a new preview if saving crosses the slot cutoff',async()=>{
 const {db,c,server,setTime}=fixture();
 try {
  const headers=await sessionHeaders(server,origin,'test',password);
  const url=`/api/courses/${c.id}`;
  const payload={spec:spec('09:00'),activate:true,effective:'today',revision:1};
  const preview=await server.inject({method:'POST',url:`${url}/preview`,headers,payload});
  expect(preview.statusCode).toBe(200);
  expect(preview.json().after[0].time).toBe('09:00');
  setTime('08:01');
  const stale=await server.inject({method:'PUT',url,headers,payload:{...payload,previewToken:preview.json().previewToken}});
  expect(stale.statusCode).toBe(409);
  expect(db.list()[0].revision).toBe(1);
  const fresh=(await server.inject({method:'POST',url:`${url}/preview`,headers,payload})).json();
  const altered=await server.inject({method:'PUT',url,headers,payload:{...payload,spec:spec('10:00'),previewToken:fresh.previewToken}});
  expect(altered.statusCode).toBe(409);
  const missing=await server.inject({method:'PUT',url,headers,payload});
  expect(missing.statusCode).toBe(409);
  setTime('08:02');
  const valid=await server.inject({method:'PUT',url,headers,payload:{...payload,previewToken:fresh.previewToken}});
  expect(valid.statusCode).toBe(200);
  expect(db.day(date)[0].time).toBe('08:00');
 }finally{await server.close();db.raw.close();}
});
it('rejects a slot whose phase cannot occur in an active course',()=>{
 const s=spec('08:00');
 expect(()=>checkedSpec({...s,length:{kind:'days',count:1},slots:[{...s.slots[0],fromDay:2}]},true)).toThrow(/границ|период|фаз/iu);
 expect(()=>checkedSpec({...s,length:{kind:'cycles',starts:[date,'2027-02-01','2027-03-01']},slots:[{...s.slots[0],fromDay:22}]},true)).toThrow(/границ|период|фаз/iu);
});
it('reopens a grouped sent slot for a newly unmarked occurrence without redelivering others',async()=>{
 const db=new Store(':memory:','Europe/Moscow');
 try{
  for(const name of ['A','B']){const c=db.create(spec('08:00','Демо',name));db.revise(c.id,{spec:c.spec,activate:true,effective:'today',revision:0},at('07:00'));}
  const [a,b]=db.day(date);
  db.putSubscription({endpoint:'https://fcm.googleapis.com/fcm/send/testing-resume',keys:{p256dh:'test',auth:'test'}},at('07:01'));
  db.mark(a.id,'taken',at('07:58'));
  const calls:string[]=[];const send=async (_s:unknown,p:{tag:string})=>{calls.push(p.tag);};
  const ledger=()=>db.raw.prepare('SELECT event_id FROM deliveries ORDER BY event_id').pluck().all();
  await pump(db,at('08:00'),send);expect(ledger()).toEqual([b.id]);
  db.mark(a.id,null,at('08:01'));
  await pump(db,at('08:01'),send);expect(ledger()).toEqual([a.id,b.id].sort());
  await pump(db,at('08:02'),send);expect(calls).toHaveLength(2);
 }finally{db.raw.close();}
});
