import {expect,it} from 'vitest';
import {checkedSpec,occurrences,plusDays} from '../src/schedule.js';
import {Store} from '../src/server/store.js';
import {app} from '../src/server/app.js';
import {sessionHeaders} from './session-fixture.js';
const start='2027-01-04';
const stamp=Date.parse(start+'T05:00:00+03:00');
const origin='https://demo.example.test';
const password='synthetic-state-password';
const long=()=>checkedSpec({name:'Демо',start,length:{kind:'end',date:plusDays(start,1825)},slots:[{id:'a',time:'08:00',dose:'Тест'}]},true);
it('generates day 1501 up to the configured inclusive end unless throughDay is explicit',()=>{
 const s=long();
 expect(occurrences('c',s,plusDays(start,1500),'Europe/Moscow')).toHaveLength(1);
 expect(occurrences('c',s,plusDays(start,1825),'Europe/Moscow')).toHaveLength(1);
 expect(occurrences('c',s,plusDays(start,1826),'Europe/Moscow')).toHaveLength(0);
 const bounded={...s,slots:[{...s.slots[0],throughDay:1500}]};
 expect(occurrences('c',bounded,plusDays(start,1500),'Europe/Moscow')).toHaveLength(0);
});
it('rejects a stale no-mark write after mark/undo even when commands have the same timestamp',async()=>{
 const db=new Store(':memory:','Europe/Moscow');
 const spec=long(), c=db.create(spec);
 db.revise(c.id,{spec,activate:true,effective:'today',revision:0},stamp);
 const markedAt=db.day(start)[0].at+1;
 const s=app(db,{origin,user:'test',password,publicKey:'',now:()=>markedAt});
 const id=db.day(start)[0].id;
 try{
  const headers=await sessionHeaders(s,origin,'test',password);
  const save=(status:string|null,markRevision:number,markedAt:number|null)=>s.inject({method:'PUT',url:`/api/intake/${encodeURIComponent(id)}`,headers,payload:{status,version:1,markRevision,markedAt}});
  const old=await s.inject({method:'PUT',url:`/api/intake/${encodeURIComponent(id)}`,headers,payload:{status:'taken',version:1,markedAt:null}});
  expect(old.statusCode).toBe(409);
  expect(old.json().error).toMatch(/перезагрузи/iu);
  expect(db.day(start)[0].mark).toBeNull();
  expect((await save('taken',0,null)).statusCode).toBe(200);
  expect((await save(null,1,markedAt)).statusCode).toBe(200);
  expect((await save('skipped',0,null)).statusCode).toBe(409);
  expect(db.day(start)[0]).toMatchObject({mark:null,markedAt:null,markRevision:2});
  expect((await save('skipped',2,null)).statusCode).toBe(200);
 } finally {await s.close();db.raw.close();}
});
