import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {expect,it} from 'vitest';
import {Store} from '../src/server/store.js';
import {checkedSpec} from '../src/schedule.js';

it('upgrades a version 1 database without changing active history and gates legacy imported drafts',()=>{
 const dir=mkdtempSync(join(tmpdir(),'pwa-migration-'));
 const file=join(dir,'legacy.sqlite');
 const date='2027-01-04', stamp=Date.parse(date+'T08:00:00+03:00');
 const spec=checkedSpec({name:'Демо',start:date,length:{kind:'days',count:2},slots:[{id:'a',time:'08:00',dose:'Исходный текст'}]},true);
 try{
  const legacy=new Database(file);
  try{
   legacy.exec(readFileSync('migrations/001_initial.sql','utf8'));
   legacy.pragma('user_version = 1');
   legacy.prepare('INSERT INTO settings VALUES (?,?)').run('zone','Europe/Moscow');
   const sql=legacy.prepare('INSERT INTO courses VALUES (?,?,?,?)');
   sql.run('active','md:active',JSON.stringify(spec),1);
   sql.run('draft','md:draft',JSON.stringify({...spec,approved:true}),0);
   sql.run('manual',null,JSON.stringify(spec),0);
   legacy.prepare('INSERT INTO versions VALUES (?,?,?,?,?)').run('active',1,stamp-1,stamp-1,JSON.stringify(spec));
   const event={id:`active:${date}:a`,courseId:'active',slotId:'a',name:spec.name,date,time:'08:00',dose:spec.slots[0].dose,at:stamp,injection:false,version:1,eligibleFrom:stamp-1,mark:null,markedAt:null};
   legacy.prepare('INSERT INTO marks VALUES (?,?,?,?,?,?)').run(event.id,date,'active','taken',stamp,JSON.stringify(event));
  }finally{legacy.close();}
  expect(()=>new Store(file,'Europe/Berlin')).toThrow(/does not match/u);
  const untouched=new Database(file,{readonly:true});
  try {
   expect(untouched.pragma('user_version',{simple:true})).toBe(1);
   expect(untouched.prepare("SELECT name FROM sqlite_master WHERE name='mark_revisions'").get()).toBeUndefined();
   expect(untouched.prepare("SELECT revision FROM courses WHERE id='draft'").pluck().get()).toBe(0);
  } finally {untouched.close();}
  const db=new Store(file,'Europe/Moscow');
  try{
   expect(db.raw.pragma('user_version',{simple:true})).toBe(8);
   const saved=db.day(date)[0];
   expect(saved).toMatchObject({mark:'taken',markRevision:1,dose:'Исходный текст'});
   expect(db.mark(saved.id,null,stamp,{version:1,markRevision:1})).toMatchObject({mark:null,markRevision:2});
   const drafts=db.list();
   expect(drafts.find(c=>c.id==='active')?.spec.approvalRequired).toBe(false);
   expect(drafts.find(c=>c.id==='manual')?.spec.approvalRequired).toBe(false);
   const draft=drafts.find(c=>c.id==='draft')!;
   expect(draft.spec).toMatchObject({approvalRequired:true,approved:false,note:expect.stringMatching(/исходн/iu)});
   expect(()=>db.revise('draft',{spec:draft.spec,activate:true,effective:'today',revision:draft.revision},stamp)).toThrow(/подтверди/iu);
  }finally{db.raw.close();}
 }finally{rmSync(dir,{recursive:true,force:true});}
});
