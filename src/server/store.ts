import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import Database from 'better-sqlite3';
import type {PushSubscription} from 'web-push';
import {checkedSpec,date,lastDay,localDate,occurrences,plusDays,ScheduleError,startOfDay,validZone,withMedicineForm,type MedicineForm,type Occurrence,type Spec} from '../schedule.js';

const BEFORE_HISTORY=-8_000_000_000_000_000;
type Row={id:string;source:string|null;spec:string;revision:number};
type PushActionRow={event_id:string;version:number;mark_revision:number;expires_at:number};
export type DeviceSubscription=PushSubscription & {detailed?:boolean;deviceName?:string};
const deviceId=(endpoint:string,created:number)=>createHash('sha256').update(JSON.stringify([endpoint,created])).digest('hex');
const actionHash=(token:string)=>createHash('sha256').update(token).digest();
type Version={course_id:string;revision:number;effective:number;eligible_from:number;spec:string};
export type Mark='taken'|'skipped';
export type Event=Occurrence & {version:number;eligibleFrom:number;mark:Mark|null;markedAt:number|null;markRevision:number};
// A card may use course metadata for its icon without changing the occurrence.
export type DayCard=Event & { displayForm?: Exclude<MedicineForm,'unknown'|'injection'> };
export type MarkVersion=Pick<Event,'version'|'markRevision'>;
export type Course={id:string;spec:Spec;revision:number;active:boolean;lastDate:string|null;hasFutureRevision:boolean;recurrenceReviewRequired?:true};
export type Revision={spec:unknown;activate:boolean;effective:'today'|'tomorrow';revision:number};
export class Conflict extends Error {}
export class NotFound extends Error {}
const compare=(a:Event,b:Event)=>a.at-b.at||a.name.localeCompare(b.name,'ru')||a.id.localeCompare(b.id);
const clone=(o:Occurrence,v:Version):Event=>({...o,version:v.revision,eligibleFrom:v.eligible_from,mark:null,markedAt:null,markRevision:0});
// Persisted provenance covers both new and legacy drafts without rewriting any course or version.
const needsRecurrenceReview=(row:Row,versions:Version[])=>versions.length===0&&row.source?.startsWith('md:');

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
      const migrations=['001_initial.sql','002_mark_revisions.sql','003_push_diagnostics.sql','004_review_imported_drafts.sql','005_missed_push_and_import_review.sql','006_push_actions.sql','007_push_rejections.sql','008_auth_sessions.sql'];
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
  const row=this.raw.prepare('SELECT id,source,spec,revision FROM courses WHERE id=?').get(id) as Row|undefined;
  if(!row) throw new NotFound('Курс не найден.'); return row;
 }
 private versions(id:string):Version[] {
  return this.raw.prepare('SELECT * FROM versions WHERE course_id=? ORDER BY effective').all(id) as Version[];
 }
 private project(row:Row,now:number):Course {
  const versions=this.versions(row.id), spec=withMedicineForm(JSON.parse(row.spec) as Spec);
  return {id:row.id,spec,revision:row.revision,active:versions.length>0,lastDate:lastDay(spec),hasFutureRevision:versions.some(x=>x.effective>now),
   ...(needsRecurrenceReview(row,versions)?{recurrenceReviewRequired:true as const}:{})};
 }
 list(now=Date.now()):Course[] {
  return (this.raw.prepare('SELECT id,source,spec,revision FROM courses ORDER BY rowid').all() as Row[]).map(row=>this.project(row,now));
 }
 create(input:unknown,source?:string):Course {
  const spec=checkedSpec(input,false), id=randomUUID();
  return this.raw.transaction(()=>{
   if(source){const row=this.raw.prepare('SELECT id,source,spec,revision FROM courses WHERE source=?').get(source) as Row|undefined;if(row)return this.project(row,Date.now());}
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
 dayCards(d:string,now:number):DayCard[] {
  return this.raw.transaction(()=>{
   const events=this.day(d);
   if(d!==localDate(now,this.zone))return events;
   const forms=new Map<string,DayCard['displayForm']>();
   return events.map(e=>{
    if(e.form!=='unknown')return e;
    if(!forms.has(e.courseId)){
     const {form}=withMedicineForm(JSON.parse(this.row(e.courseId).spec) as Spec);
     // Fill only a missing display form. Never infer an injection from a newer course version.
     forms.set(e.courseId,form==='unknown'||form==='injection'?undefined:form);
    }
    const displayForm=forms.get(e.courseId);
    return displayForm?{...e,displayForm}:e;
   });
  })();
 }
 private proposal(id:string,patch:Revision,now:number){
  const row=this.row(id);
  if(row.revision!==patch.revision)throw new Conflict('Изменилась версия курса. Открой редактор заново.');
  const old:Spec=JSON.parse(row.spec), versions=this.versions(id);
  const incoming=checkedSpec(patch.spec,false);
  incoming.approvalRequired=old.approvalRequired||incoming.approvalRequired;
  const activate=patch.activate||versions.length>0;
  const spec=checkedSpec(incoming,activate), today=localDate(now,this.zone);
  // This attestation belongs to this activation payload/preview only, never to the saved draft.
  if(activate&&needsRecurrenceReview(row,versions)){
   const input=patch.spec;
   if(!input||typeof input!=='object'||!('recurrenceConfirmed' in input)||input.recurrenceConfirmed!==true)
    throw new ScheduleError('Сверь с исходным назначением и подтверди ежедневное повторение слотов.');
  }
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
 putSubscription(s:DeviceSubscription,now=Date.now()):void {
  this.raw.transaction(()=>{
   const old=this.subscription(s.endpoint);
   this.raw.prepare('INSERT INTO subscriptions VALUES (?,?,?) ON CONFLICT(endpoint) DO UPDATE SET value=excluded.value').run(s.endpoint,JSON.stringify(s),now);
   if(s.detailed!==true||old?.keys.auth!==s.keys.auth||old?.keys.p256dh!==s.keys.p256dh)
    this.raw.prepare('DELETE FROM push_actions WHERE endpoint=?').run(s.endpoint);
  }).immediate();
 }
 issuePushAction(endpoint:string,e:Event,now:number) {
  const expiry=e.at+60*60_000;
  if(now<e.at||now>=expiry||e.mark!==null)return undefined;
  const token=randomBytes(32).toString('base64url');
  const result=this.raw.prepare(`INSERT INTO push_actions (token_hash,endpoint,event_id,version,mark_revision,expires_at)
   SELECT ?,endpoint,?,?,?,? FROM subscriptions WHERE endpoint=? AND json_extract(value,'$.detailed')=1`)
   .run(actionHash(token),e.id,e.version,e.markRevision,expiry,endpoint);
  return result.changes===1?token:undefined;
 }
 takeFromPush(token:string,now:number) {
  return this.raw.transaction(()=>{
   const hash=actionHash(token);
   const action=this.raw.prepare('SELECT * FROM push_actions WHERE token_hash=?').get(hash) as PushActionRow|undefined;
   if(!action||action.expires_at<=now)return false;
   // Consume in the same transaction. An outdated notification cannot alter a later revision,
   // even after an undo, and this action never replaces an existing mark.
   this.raw.prepare('DELETE FROM push_actions WHERE token_hash=?').run(hash);
   const d=action.event_id.split(':')[1];
   const e=this.day(d).find(row=>row.id===action.event_id);
   if(!e||e.at>now||e.mark!==null||e.version!==action.version||e.markRevision!==action.mark_revision)return false;
   this.mark(e.id,'taken',now,e);
   return true;
  }).immediate();
 }
 subscription(endpoint:string):DeviceSubscription|undefined {
  const row=this.raw.prepare('SELECT value FROM subscriptions WHERE endpoint=?').pluck().get(endpoint) as string|undefined;
  return row?JSON.parse(row):undefined;
 }
 subscriptionStatus(endpoint:string){
  const row=this.raw.prepare('SELECT value,created FROM subscriptions WHERE endpoint=?').get(endpoint) as {value:string;created:number}|undefined;
  if(!row)return {enabled:false,detailed:false};
  return {enabled:true,detailed:(JSON.parse(row.value) as DeviceSubscription).detailed===true,deviceId:deviceId(endpoint,row.created)};
 }
 devices(){
  const rows=this.raw.prepare('SELECT endpoint,value,created FROM subscriptions ORDER BY created DESC,endpoint').all() as {endpoint:string;value:string;created:number}[];
  return rows.map(({endpoint,value,created})=>{
   const {deviceName,detailed}=JSON.parse(value) as DeviceSubscription;
   return {id:deviceId(endpoint,created),name:deviceName??'Устройство',detailed:detailed===true,createdAt:new Date(created).toISOString()};
  });
 }
 removeDevice(id:string){
  const rows=this.raw.prepare('SELECT endpoint,created FROM subscriptions').all() as {endpoint:string;created:number}[];
  const row=rows.find(({endpoint,created})=>deviceId(endpoint,created)===id);
  if(row)this.removeSubscription(row.endpoint);
 }
 removeSubscription(endpoint:string){this.raw.prepare('DELETE FROM subscriptions WHERE endpoint=?').run(endpoint);}
}
