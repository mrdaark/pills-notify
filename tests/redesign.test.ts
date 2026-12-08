import {expect,it} from 'vitest';
import {Store} from '../src/server/store.js';
const date='2027-01-04';
const at=(s:string)=>Date.parse(`${date}T${s}+03:00`);
const spec={name:'Демо',start:date,length:{kind:'days',count:2},slots:[{id:'dose',time:'08:00',dose:'Демо'}]};

it('projects legacy injection forms in drafts and historical snapshots without rewriting them',()=>{
 const store=new Store(':memory:','Europe/Moscow');
 try{
  const course=store.create({...spec,injection:true});
  store.revise(course.id,{spec:{...spec,injection:true},activate:true,effective:'today',revision:0},at('06:00'));
  const event=store.day(date)[0];
  store.mark(event.id,'taken',at('08:01'),event);
  for(const [table,column] of [['courses','spec'],['versions','spec'],['marks','event']])
   store.raw.exec(`UPDATE ${table} SET ${column}=json_remove(${column},'$.form')`);
  expect(store.list()[0].spec).toMatchObject({form:'injection',injection:true});
  expect(store.day(date)[0]).toMatchObject({form:'injection',injection:true,mark:'taken'});
  expect(store.day('2027-01-05')[0]).toMatchObject({form:'injection',injection:true});
  const next={spec:{...spec,form:'capsule',injection:true},activate:true,effective:'tomorrow' as const,revision:1};
  expect(store.preview(course.id,next,at('09:00')).after[0]).toMatchObject({form:'capsule',injection:false});
  store.revise(course.id,next,at('09:00'));
  expect(store.day(date)[0].form).toBe('injection');
  expect(store.day('2027-01-05')[0]).toMatchObject({form:'capsule',injection:false});
  expect(store.create(spec).spec.form).toBe('unknown');
 }finally{store.raw.close();}
});

it('does not mark a dose skipped until strictly after its scheduled instant',()=>{
 const store=new Store(':memory:','Europe/Moscow');
 try{
  const course=store.create(spec);
  store.revise(course.id,{spec,activate:true,effective:'today',revision:0},at('06:00'));
  const event=store.day(date)[0];
  expect(()=>store.mark(event.id,'skipped',event.at-1,event)).toThrow(/время/iu);
  expect(()=>store.mark(event.id,'skipped',event.at,event)).toThrow(/время/iu);
  expect(store.day(date)[0]).toMatchObject({mark:null,markRevision:0});
  expect(store.mark(event.id,'skipped',event.at+1,event)?.mark).toBe('skipped');
 }finally{store.raw.close();}
});
