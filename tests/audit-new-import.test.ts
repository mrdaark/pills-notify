import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { parseDraft, saveDrafts } from '../src/server/importer.js';
import { Store } from '../src/server/store.js';
import { checkedSpec, occurrences, plusDays } from '../src/schedule.js';

const plan=(dose='Тест',name='Альфа')=>`## 1. График
| Время | Препарат | Доза |
|---|---|---|
| 08:00 | ${name} | ${dose} |

## 2. Курсы
| Препарат | Курс | Количество |
|---|---|---|
| ${name} | 10 дней | — |
`;
const start='2027-01-04';
const days=(spec:ReturnType<typeof checkedSpec>)=>Array.from({length:10},(_,i)=>plusDays(start,i))
 .filter(d=>occurrences('demo',spec,d,'Europe/Moscow').length);

it.each([',',';',' —',' –'])('honors a three-day phase after %s',separator=>{
 const {spec}=parseDraft(plan(`Тест${separator} только первые 3 дня`)).entries[0];
 expect(spec.slots[0]).toMatchObject({dose:'Тест',throughDay:3});
 expect(days(checkedSpec({...spec,start},true))).toEqual([start,'2027-01-05','2027-01-06']);
});

it.each(['Тест (только первые три дня)','Тест; с 4-го дня','Тест, только первые 3 дня, затем другая схема','Тест; на протяжении 3 дней','Тест, только первые 0 дней'])('blocks activation until an ambiguous phase has a boundary: %s',instruction=>{
 const {spec}=parseDraft(plan(instruction)).entries[0];
 expect(spec).toMatchObject({approvalRequired:true,approved:false,note:expect.stringContaining(instruction)});
 expect(spec.slots[0]).toMatchObject({dose:'',phaseReviewRequired:true});
 const edited={...spec,start,approved:true,slots:[{...spec.slots[0],dose:'Тест'}]};
 expect(()=>checkedSpec(edited,true)).toThrow(/границ.*фаз/iu);
 expect(days(checkedSpec({...edited,slots:[{...edited.slots[0],throughDay:3}]},true))).toHaveLength(3);
});

it('uses one source key for case and whitespace variants without changing display names',()=>{
 const a=parseDraft(plan('Тест','Альфа  Демо')).entries[0];
 const b=parseDraft(plan('Тест','альфа\u00a0демо')).entries[0];
 expect(b.source).toBe(a.source);
 expect(a.spec.name).toBe('Альфа  Демо');
 const store=new Store(':memory:','Europe/Moscow');
 try{
  const first=store.create(a.spec,a.source);
  expect(store.create(b.spec,b.source).id).toBe(first.id);
  expect(store.list()).toHaveLength(1);
 }finally{store.raw.close();}
});

const legacyKey=(name:string)=>'md:'+createHash('sha256').update(name).digest('hex');
it('recognizes old raw keys without overwriting an active course or matching manual courses',()=>{
 const store=new Store(':memory:','Europe/Moscow');
 try{
  const {spec}=parseDraft(plan()).entries[0];
  const legacy=store.create(spec,legacyKey(spec.name));
  store.revise(legacy.id,{spec:{...spec,start},activate:true,effective:'today',revision:0},Date.parse(`${start}T00:00:00Z`));
  expect(saveDrafts(store,parseDraft(plan('Другой текст','альфа')).entries)).toBe(0);
  expect(store.list()[0]).toMatchObject({id:legacy.id,active:true,revision:1,spec:{slots:[{dose:'Тест'}]}});
  store.create({...spec,name:'Бета'});
  expect(saveDrafts(store,parseDraft(plan('Тест','бета')).entries)).toBe(1);
  expect(saveDrafts(store,parseDraft(plan('Тест','БЕТА')).entries)).toBe(0);
  expect(store.raw.prepare('SELECT source FROM courses WHERE id=?').pluck().get(legacy.id)).toBe(legacyKey(spec.name));
 }finally{store.raw.close();}
});
