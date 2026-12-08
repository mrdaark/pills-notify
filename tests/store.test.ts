import { afterEach, expect, it } from 'vitest';
import { Store } from '../src/server/store.js';
import { checkedSpec } from '../src/schedule.js';
const db = new Store(':memory:','Europe/Moscow');
afterEach(()=>db.raw.exec('DELETE FROM deliveries; DELETE FROM jobs; DELETE FROM subscriptions; DELETE FROM marks; DELETE FROM mark_revisions; DELETE FROM versions; DELETE FROM courses;'));
const ts=(t:string)=>Date.parse(t+'+03:00');
const active=(start='2027-01-01',time='08:00')=>checkedSpec({name:'Демо',start,length:{kind:'days',count:10},slots:[{id:'a',dose:'A',time}],approved:false},true);
it('initially stores drafts as inactive and activation backfills without implying a mark',()=>{
 const c=db.create(active(), 'import-1'); expect(db.day('2027-01-02')).toEqual([]);
 db.revise(c.id,{spec:active(),activate:true,effective:'today',revision:c.revision},ts('2027-01-02T07:00:00'));
 expect(db.day('2027-01-01')[0].mark).toBeNull();
 expect(db.day('2027-01-01')[0].eligibleFrom).toBe(ts('2027-01-02T07:00:00'));
 expect(db.create(active(),'import-1').id).toBe(c.id);
});
it('preserves old event and future marks while moving the pending occurrence',()=>{
 const a=db.create(active()), b=db.create(active());
 for(const c of [a,b]) db.revise(c.id,{spec:active(),activate:true,effective:'today',revision:0},ts('2027-01-01T07:00:00'));
 const old=db.day('2027-01-02').find(x=>x.courseId===a.id)!;
 db.mark(old.id,'taken',ts('2027-01-02T08:03:00'));
 db.revise(a.id,{spec:active(undefined,'09:00'),activate:true,effective:'today',revision:1},ts('2027-01-03T07:00:00'));
 expect(db.day('2027-01-03').map(x=>x.time)).toEqual(['08:00','09:00']);
 expect(db.day('2027-01-02').find(x=>x.id===old.id)).toMatchObject({time:'08:00',mark:'taken'});
 expect(()=>db.revise(a.id,{spec:active(),activate:true,effective:'today',revision:1},ts('2027-01-03T07:15:00'))).toThrow(/верси/iu);
 db.mark(old.id,null,ts('2027-01-03T08:00:00')); expect(db.day('2027-01-02').find(x=>x.id===old.id)!.mark).toBeNull();
});
it('does not duplicate a past or already logged occurrence after a same-day move',()=>{
 const c=db.create(active());
 db.revise(c.id,{spec:active(),activate:true,effective:'today',revision:0},ts('2027-01-01T07:00:00'));
 const marked=db.day('2027-01-03')[0]; db.mark(marked.id,'taken',ts('2027-01-02T07:00:00'));
 db.revise(c.id,{spec:active(undefined,'09:00'),activate:true,effective:'today',revision:1},ts('2027-01-02T08:10:00'));
 expect(db.day('2027-01-02').map(x=>x.time)).toEqual(['08:00']);
 expect(db.day('2027-01-03')).toMatchObject([{time:'08:00',mark:'taken'}]);
});
