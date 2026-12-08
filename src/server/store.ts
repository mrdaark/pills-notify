import {randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import Database from 'better-sqlite3';
import type {PushSubscription} from 'web-push';
import {checkedSpec,date,lastDay,localDate,occurrences,plusDays,ScheduleError,startOfDay,validZone,withMedicineForm,type Occurrence,type Spec} from '../schedule.js';

const BEFORE_HISTORY=-8_000_000_000_000_000;
type Row={id:string;spec:string;revision:number};
type Version={course_id:string;revision:number;effective:number;eligible_from:number;spec:string};
export type Mark='taken'|'skipped';
export type Event=Occurrence & {version:number;eligibleFrom:number;mark:Mark|null;markedAt:number|null;markRevision:number};
export type MarkVersion=Pick<Event,'version'|'markRevision'>;
export type Course={id:string;spec:Spec;revision:number;active:boolean;lastDate:string|null;hasFutureRevision:boolean};
export type Revision={spec:unknown;activate:boolean;effective:'today'|'tomorrow';revision:number};
export class Conflict extends Error {}
export class NotFound extends Error {}
const compare=(a:Event,b:Event)=>a.at-b.at||a.name.localeCompare(b.name,'ru')||a.id.localeCompare(b.id);
const clone=(o:Occurrence,v:Version):Event=>({...o,version:v.revision,eligibleFrom:v.eligible_from,mark:null,markedAt:null,markRevision:0});

export class Store {
 readonly raw:Database.Database;
 readonly zone:string;
 constructor(file:string,zone:string) {
   if(!validZone(zone))throw new Error('Invalid APP_TZ');
   if(file!==':memory:')mkdirSync(dirname(resolve(file)),{recursive:true,mode:0o700});
   this.raw=new Database(file);
   try {
    this.raw.pragma('busy_timeout = 5000');
    this.raw.pragma('journal_mode = WAL');
    this.raw.pragma('foreign_keys = ON');
    this.raw.transaction(()=>{
      const version=this.raw.pragma('user_version',{simple:true});
      const migrations=['001_initial.sql','002_mark_revisions.sql','003_push_diagnostics.sql','004_review_imported_drafts.sql','005_missed_push_and_import_review.sql'];
      if(typeof version!=='number'||version<0||version>migrations.length)throw new Error('Unsupported database schema');
      for(let i=version;i<migrations.length;i++){
       this.raw.exec(readFileSync(resolve('migrations',migrations[i]),'utf8'));
       this.raw.pragma(`user_version = ${i+1}`);
      }
      this.raw.prepare('INSERT OR IGNORE INTO settings VALUES (?,?)').run('zone',zone);
      const persisted=this.raw.prepare("SELECT value FROM settings WHERE key='zone'").pluck().get();
      if(persisted!==zone)throw new Error('APP_TZ does not match the database. Do not silently shift an existing plan.');
    }).immediate();
    this.zone=zone;
   }catch(e){this.raw.close();throw e;}
 }
 private row(id:string):Row {
  const row=this.raw.prepare('SELECT id,spec,revision FROM courses WHERE id=?').get(id) as Row|undefined;
  if(!row) throw new NotFound('Курс не найден.'); return row;
 }
 private versions(id:string):Version[] {
  return this.raw.prepare('SELECT * FROM versions WHERE course_id=? ORDER BY effective').all(id) as Version[];
 }
 private project(row:Row,now:number):Course {
  const versions=this.versions(row.id), spec=withMedicineForm(JSON.parse(row.spec) as Spec);
  return {id:row.id,spec,revision:row.revision,active:versions.length>0,lastDate:lastDay(spec),hasFutureRevision:versions.some(x=>x.effective>now)};
 }
 list(now=Date.now()):Course[] {
  return (this.raw.prepare('SELECT id,spec,revision FROM courses ORDER BY rowid').all() as Row[]).map(row=>this.project(row,now));
 }
 create(input:unknown,source?:string):Course {
  const spec=checkedSpec(input,false), id=randomUUID();
  return this.raw.transaction(()=>{
   if(source){const row=this.raw.prepare('SELECT id,spec,revision FROM courses WHERE source=?').get(source) as Row|undefined;if(row)return this.project(row,Date.now());}
   this.raw.prepare('INSERT INTO courses(id,source,spec) VALUES (?,?,?)').run(id,source??null,JSON.stringify(spec));
   return this.project(this.row(id),Date.now());
  }).immediate();
 }
 private assemble(d:string,versions:Version[]):Event[] {
  const byId=new Map<string,Event>();
  for(const [i,v] of versions.entries()) {
   const next=versions[i+1]?.effective??Infinity;
   for(const e of occurrences(v.course_id,JSON.parse(v.spec),d,this.zone)){
    if(e.at>=v.effective && e.at<next && !byId.has(e.id))byId.set(e.id,clone(e,v));
   }
  }
  if(versions.length){
   const rows=this.raw.prepare('SELECT status,marked_at,event FROM marks WHERE date=? AND course_id=?').all(d,versions[0].course_id) as {status:Mark;marked_at:number;event:string}[];
   for(const m of rows){
    const e:Event=JSON.parse(m.event);
    // Existing snapshots may predate the version field; keep their original dose and time.
    const version=e.version??byId.get(e.id)?.version??0;
    byId.set(e.id,{...withMedicineForm(e),version,mark:m.status,markedAt:m.marked_at});
   }
   const revisions=this.raw.prepare('SELECT event_id,revision FROM mark_revisions WHERE date=? AND course_id=?').all(d,versions[0].course_id) as {event_id:string;revision:number}[];
   for(const r of revisions){
    const e=byId.get(r.event_id);
    if(e)e.markRevision=r.revision;
   }
  }
  return [...byId.values()].sort(compare);
 }
 day(d:string):Event[] {
  if(!date.safeParse(d).success)throw new ScheduleError('Некорректная дата.');
  const ids=this.raw.prepare('SELECT DISTINCT course_id FROM versions').pluck().all() as string[];
  return ids.flatMap(id=>this.assemble(d,this.versions(id))).sort(compare);
 }
 private proposal(id:string,patch:Revision,now:number){
  const row=this.row(id);
  if(row.revision!==patch.revision)throw new Conflict('Изменилась версия курса. Открой редактор заново.');
  const old:Spec=JSON.parse(row.spec), versions=this.versions(id);
  const incoming=checkedSpec(patch.spec,false);
  incoming.approvalRequired=old.approvalRequired||incoming.approvalRequired;
  const activate=patch.activate||versions.length>0;
  const spec=checkedSpec(incoming,activate), today=localDate(now,this.zone);
  const effectiveDate=patch.effective==='tomorrow'?plusDays(today,1):today;
  const cutoff=patch.effective==='tomorrow'?startOfDay(effectiveDate,this.zone):now;
  const version:Version={course_id:id,revision:row.revision+1,
   effective:versions.length===0&&patch.effective==='today'?BEFORE_HISTORY:cutoff,
   eligible_from:cutoff,spec:JSON.stringify(spec)};
  return {row,spec,activate,version,versions,effectiveDate,cutoff};
 }
 private renderPreview(p:ReturnType<Store['proposal']>){
  const next=p.activate?[...p.versions.filter(v=>v.effective<p.version.effective),p.version]:p.versions;
  const start=p.spec.start&&p.spec.start>p.effectiveDate&&p.versions.length===0?p.spec.start:p.effectiveDate;
  const days=Array.from({length:7},(_,i)=>plusDays(start,i));
  const render=(versions:Version[])=>days.flatMap(d=>this.assemble(d,versions)).filter(e=>e.at>=p.cutoff||e.mark).slice(0,40);
  const sent=this.raw.prepare('SELECT 1 FROM deliveries WHERE day=? AND event_id LIKE ? LIMIT 1').get(p.effectiveDate,p.row.id+':%');
  return {effectiveDate:p.effectiveDate,lastDate:lastDay(p.spec),before:render(p.versions),after:render(next),alreadySent:Boolean(sent),replacesFuture:p.versions.some(v=>v.effective>=p.version.effective)};
 }
 preview(id:string,patch:Revision,now=Date.now()){
  return this.renderPreview(this.proposal(id,patch,now));
 }
 revise(id:string,patch:Revision,now:number=Date.now(),verifyPreview?:(preview:ReturnType<Store['preview']>)=>void):Course {
  return this.raw.transaction(()=>{
   const p=this.proposal(id,patch,now);
   if(p.activate){
    verifyPreview?.(this.renderPreview(p));
    this.raw.prepare('DELETE FROM versions WHERE course_id=? AND effective>=?').run(id,p.version.effective);
    this.raw.prepare('INSERT INTO versions VALUES (?,?,?,?,?)').run(id,p.version.revision,p.version.effective,p.version.eligible_from,p.version.spec);
    this.raw.prepare("UPDATE jobs SET state='cancelled' WHERE state='pending' AND at>=?").run(p.cutoff);
   }
   this.raw.prepare('UPDATE courses SET spec=?,revision=revision+1 WHERE id=?').run(p.version.spec,id);
   return this.project(this.row(id),now);
  }).immediate();
 }
 mark(id:string,status:Mark|null,now=Date.now(),expected?:MarkVersion):Event|null {
  return this.raw.transaction(()=>{
   const d=id.split(':')[1];
   if(!date.safeParse(d).success)throw new NotFound('Приём не найден.');
   const current=this.day(d).find(e=>e.id===id);
   if(!current || expected&&(current.version!==expected.version||current.markRevision!==expected.markRevision))
    throw new Conflict('Приём или отметка изменились. Проверь обновлённое расписание.');
   if(current.mark===status)return current;
   if(status==='skipped' && now<=current.at)throw new Conflict('Время приёма ещё не прошло.');
   const markRevision=current.markRevision+1;
   this.raw.prepare(`INSERT INTO mark_revisions VALUES (?,?,?,?)
       ON CONFLICT(event_id) DO UPDATE SET revision=excluded.revision`).run(id,d,current.courseId,markRevision);
   if(status===null){this.raw.prepare('DELETE FROM marks WHERE id=?').run(id);return this.day(d).find(e=>e.id===id)??null;}
   this.raw.prepare(`INSERT INTO marks VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET status=excluded.status,marked_at=excluded.marked_at`).run(id,d,current.courseId,status,now,JSON.stringify(current));
   return {...current,mark:status,markedAt:now,markRevision};
  }).immediate();
 }
 putSubscription(s:PushSubscription,now=Date.now()):void {
  this.raw.prepare('INSERT INTO subscriptions VALUES (?,?,?) ON CONFLICT(endpoint) DO UPDATE SET value=excluded.value').run(s.endpoint,JSON.stringify(s),now);
 }
 subscription(endpoint:string):PushSubscription|undefined {
  const row=this.raw.prepare('SELECT value FROM subscriptions WHERE endpoint=?').pluck().get(endpoint) as string|undefined;
  return row?JSON.parse(row):undefined;
 }
 removeSubscription(endpoint:string){this.raw.prepare('DELETE FROM subscriptions WHERE endpoint=?').run(endpoint);}
}
