import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {expect,it} from 'vitest';
import {plusDays} from '../src/schedule.js';
import {app} from '../src/server/app.js';
import {parseDraft,saveDrafts} from '../src/server/importer.js';
import {Store} from '../src/server/store.js';
import {sessionHeaders} from './session-fixture.js';

const start='2027-01-04', now=Date.parse(start+'T06:00:00+03:00'), zone='Europe/Moscow';
const origin='https://app.example.test', password='synthetic-recurrence-test';
const input=(dose:string,extraRows='')=>`## 1. График
| Время | Препарат | Доза |
|---|---|---|
| 08:00 | Демо | ${dose} |
${extraRows}
## 2. Курсы
| Препарат | Курс | Количество |
|---|---|---|
| Демо | 10 дней | — |
`;

it.each(['Один раз в неделю','По понедельникам','Каждые 48 часов','Через сутки'])(
 'does not generate a partial daily schedule from %s even with both confirmations',instruction=>{
  const db=new Store(':memory:',zone);
  try{
   const {entries}=parseDraft(input(instruction,'| 19:00 | Демо | Тест B |\n'));
   expect(saveDrafts(db,entries)).toBe(1);
   const [draft]=db.list(now);
   const spec={...draft.spec,start,approved:true,recurrenceConfirmed:true};
   expect(()=>db.revise(draft.id,{spec,revision:0,activate:true,effective:'today'},now)).toThrow(/каждого приёма/iu);
   expect(draft.spec).toMatchObject({approvalRequired:true,slots:[]});
   expect(draft.spec.note).toContain(`08:00: ${instruction}`);
   expect(draft.spec.note).toContain('19:00: Тест B');
   expect(db.day(start)).toEqual([]);
  }finally{db.raw.close();}
 });

it('gates wording that the importer did not recognize as a recurrence rule',()=>{
 const db=new Store(':memory:',zone);
 try{
  const {entries}=parseDraft(input('Только в рабочие дни'));
  saveDrafts(db,entries);
  const [draft]=db.list(now);
  expect(draft.spec).toMatchObject({approvalRequired:false,slots:[{dose:'Только в рабочие дни'}]});
  const spec={...draft.spec,start};
  expect(()=>db.revise(draft.id,{spec,revision:0,activate:true,effective:'today'},now)).toThrow(/ежедневн/iu);
  expect(db.day(start)).toEqual([]);
 }finally{db.raw.close();}
});

it('still requires the existing clarification approval separately from recurrence confirmation',()=>{
 const db=new Store(':memory:',zone);
 try{
  const {entries}=parseDraft(input('Тестовая запись')+'\n## 6. Уточнения\n- [ ] **Демо:** Уточнить схему.\n');
  saveDrafts(db,entries);
  const [draft]=db.list(now);
  const spec={...draft.spec,start,approvalRequired:false,recurrenceConfirmed:true};
  expect(()=>db.revise(draft.id,{spec,revision:0,activate:true,effective:'today'},now)).toThrow(/уточнённую схему/iu);
  expect(db.day(start)).toEqual([]);
 }finally{db.raw.close();}
});

it('requires explicit recurrence confirmation and a matching preview at first activation over HTTP',async()=>{
 const db=new Store(':memory:',zone);
 const api=app(db,{origin,user:'test',password,publicKey:'',now:()=>now});
 try{
  // No parser heuristics or existing approval flags on this row.
  saveDrafts(db,parseDraft(input('Тестовая запись')).entries);
  const headers=await sessionHeaders(api,origin,'test',password);
  const [draft]=db.list(now);
  const url=`/api/courses/${draft.id}`;
  const {name,length,slots}=draft.spec;
  const spec={name,length,slots,start,approved:true};
  const change={spec,activate:true,effective:'today',revision:0};
  const preview=(payload:object)=>api.inject({url:`${url}/preview`,method:'POST',headers,payload});
  const save=(payload:object)=>api.inject({url,method:'PUT',headers,payload});

  const noReview=await preview(change);
  expect(noReview.statusCode).toBe(400);
  expect(noReview.json().error).toMatch(/ежедневн/iu);
  expect((await save(change)).statusCode).toBe(400);
  expect((await preview({...change,spec:{...spec,recurrenceConfirmed:false,recurrenceReviewRequired:false}})).statusCode).toBe(400);
  expect((await preview({...change,spec:{...spec,recurrenceConfirmed:'true'}})).statusCode).toBe(400);
  expect(draft).toMatchObject({active:false,recurrenceReviewRequired:true,spec:{approvalRequired:false}});
  expect(db.day(start)).toEqual([]);

  const confirmed={...change,spec:{...spec,recurrenceConfirmed:true}};
  const draftSave=await save({...confirmed,activate:false});
  expect(draftSave.statusCode).toBe(200);
  expect(draftSave.json()).toMatchObject({revision:1,active:false,recurrenceReviewRequired:true});
  expect(draftSave.json().spec).not.toHaveProperty('recurrenceConfirmed');
  expect((await preview({...change,revision:1})).statusCode).toBe(400);

  const reviewed={...confirmed,revision:1};
  const anticipated=await preview(reviewed);
  expect(anticipated.statusCode).toBe(200);
  const {previewToken,after,lastDate}=anticipated.json();
  expect(lastDate).toBe(plusDays(start,9));
  expect(after.map(({date,time}:{date:string;time:string})=>[date,time])).toEqual(
   Array.from({length:7},(_,i)=>[plusDays(start,i),'08:00']));
  expect((await save(reviewed)).statusCode).toBe(409);
  expect((await save({...change,revision:1,previewToken})).statusCode).toBe(400);
  expect(db.day(start)).toEqual([]);

  const accepted=await save({...reviewed,previewToken});
  expect(accepted.statusCode).toBe(200);
  const courses=await api.inject({url:'/api/courses',method:'GET',headers});
  expect(courses.json()[0]).toMatchObject({id:draft.id,active:true,revision:2});
  expect(courses.json()[0]).not.toHaveProperty('recurrenceReviewRequired');
  expect(Array.from({length:11},(_,i)=>db.day(plusDays(start,i)).map(e=>e.time))).toEqual(
   [...Array.from({length:10},()=>['08:00']),[]]);
 }finally{await api.close();db.raw.close();}
});

it('covers inactive version-8 imports without rewriting old courses or their schedule history',()=>{
 const dir=mkdtempSync(join(tmpdir(),'pwa-import-recurrence-'));
 const file=join(dir,'legacy.sqlite');
 const spec={name:'Демо',start,length:{kind:'days',count:10},slots:[{id:'slot-1',time:'08:00',dose:'Тест'}],approvalRequired:false,approved:true};
 const raw=JSON.stringify(spec);
 try{
  const legacy=new Database(file);
  try{
   for(const migration of ['001_initial','002_mark_revisions','003_push_diagnostics','004_review_imported_drafts','005_missed_push_and_import_review','006_push_actions','007_push_rejections','008_auth_sessions'])
    legacy.exec(readFileSync(`migrations/${migration}.sql`,'utf8'));
   legacy.pragma('user_version = 8');
   const insert=legacy.prepare('INSERT INTO courses VALUES (?,?,?,?)');
   insert.run('old-active','md:old-active',raw,1);
   insert.run('old-inactive','md:old-inactive',raw,0);
   insert.run('manual',null,raw,0);
   legacy.prepare('INSERT INTO versions VALUES (?,?,?,?,?)').run('old-active',1,now,now,raw);
  }finally{legacy.close();}
  const db=new Store(file,zone);
  try{
   const [active,draft,manual]=db.list(now);
   expect(draft).toMatchObject({recurrenceReviewRequired:true,active:false,revision:0});
   expect(active).not.toHaveProperty('recurrenceReviewRequired');
   expect(manual).not.toHaveProperty('recurrenceReviewRequired');
   expect(db.raw.prepare('SELECT spec FROM courses ORDER BY rowid').pluck().all()).toEqual([raw,raw,raw]);
   expect(db.raw.prepare('SELECT spec FROM versions').pluck().all()).toEqual([raw]);
   const original=db.day(start);
   expect(original).toMatchObject([{courseId:'old-active',dose:'Тест',version:1}]);
   const change={spec,activate:true,effective:'tomorrow' as const,revision:0};
   expect(()=>db.revise(draft.id,change,now)).toThrow(/ежедневн/iu);
   expect(db.revise(manual.id,change,now).active).toBe(true);
   expect(db.revise(active.id,{...change,revision:1},now).active).toBe(true);
   expect(db.day(start)).toEqual(original);
  }finally{db.raw.close();}
 }finally{rmSync(dir,{recursive:true,force:true});}
});
