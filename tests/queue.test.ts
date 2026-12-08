import { expect,it } from 'vitest';
import { Store } from '../src/server/store.js';
import { checkedSpec } from '../src/schedule.js';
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
