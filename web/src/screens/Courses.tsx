import {useEffect,useRef,useState,type FormEvent} from 'react';
import {FormIcon,Icon,formNames} from '../Icons.js';
import {Loading} from '../Loading.js';
import {ImportDrafts,type ImportResult} from './ImportDrafts.js';
import {fmt,message,useQuery,useSessionApi,type Course,type Event,type Info,type Preview,type Revision,type Spec} from '../api.js';

function blankSlot():Spec['slots'][number]{return {id:crypto.randomUUID(),time:'',dose:''};}
const mode=(kind:Spec['length']['kind']):Spec['length']=>kind==='days'?{kind,count:1}:kind==='months'?{kind,count:1}:kind==='cycles'?{kind,starts:['','','']}:{kind,date:''};

const statusNames={active:'Активен',review:'Нужно уточнение',draft:'Черновик',completed:'Завершён'};
const lengthNames:Record<Spec['length']['kind'],string>={days:'Дни',months:'Календарные месяцы',end:'До даты включительно',cycles:'Три цикла по 21 дню'};
const sortNames={added:'По порядку добавления','name-asc':'Название: А–Я','name-desc':'Название: Я–А','start-desc':'Дата начала: сначала новые','start-asc':'Дата начала: сначала старые',status:'По статусу'};
const nameOrder=new Intl.Collator('ru',{sensitivity:'base',numeric:true});
const statusOrder=Object.keys(statusNames);
const startOf=(c:Course)=>c.spec.length.kind==='cycles'?c.spec.length.starts[0]||c.spec.start:c.spec.start;
function statusOf(c:Course,today:string):keyof typeof statusNames{
 if(c.active)return c.lastDate&&c.lastDate<today?'completed':'active';
 return c.recurrenceReviewRequired||(c.spec.approvalRequired&&!c.spec.approved)?'review':'draft';
}
type CourseFilters={status:keyof typeof statusNames|'all';form:Spec['form']|'all';length:Spec['length']['kind']|'all';sort:keyof typeof sortNames};
const defaults:CourseFilters={status:'all',form:'all',length:'all',sort:'added'};
function FilterSelect<K extends keyof CourseFilters>({label,value,options,change}:{label:string;value:CourseFilters[K];options:Partial<Record<CourseFilters[K],string>>;change:(v:CourseFilters[K])=>void}){
 return <label>{label}<select value={value} onChange={e=>change(e.target.value as CourseFilters[K])}>
  {Object.entries(options).map(([k,text])=><option key={k} value={k}>{String(text)}</option>)}
 </select></label>;
}

export function Courses({info}:{info:Info}){
 const api=useSessionApi();
 const courses=useQuery<Course[]>('/courses',true);
 const [filters,setFilters]=useState(defaults);
 const setFilter=<K extends keyof CourseFilters>(key:K,value:CourseFilters[K])=>setFilters(f=>({...f,[key]:value}));
 const count=courses.data?.length??0;
 const visible=(courses.data??[]).map(course=>({course,status:statusOf(course,info.today),start:startOf(course)})).filter(({course,status})=>
  (filters.status==='all'||filters.status===status)&&(filters.form==='all'||filters.form===course.spec.form)
  &&(filters.length==='all'||filters.length===course.spec.length.kind));
 if(filters.sort!=='added')visible.sort((a,b)=>{
  const name=nameOrder.compare(a.course.spec.name,b.course.spec.name);
  if(filters.sort==='name-asc'||filters.sort==='name-desc')return filters.sort==='name-asc'?name:-name;
  if(filters.sort==='status')return statusOrder.indexOf(a.status)-statusOrder.indexOf(b.status)||name;
  if(!a.start||!b.start)return Number(!a.start)-Number(!b.start)||name;
  return (filters.sort==='start-asc'?a.start.localeCompare(b.start):b.start.localeCompare(a.start))||name;
 });
 const changed=Object.keys(defaults).some(key=>filters[key as keyof CourseFilters]!==defaults[key as keyof CourseFilters]);
 const [selected,setSelected]=useState<Course|null>(null),[adding,setAdding]=useState(false),[name,setName]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [importing,setImporting]=useState(false),[importResult,setImportResult]=useState<ImportResult|null>(null);
 const importButton=useRef<HTMLButtonElement>(null);
 const closeImport=()=>{setImporting(false);requestAnimationFrame(()=>importButton.current?.focus());};
 async function create(e:FormEvent){
  e.preventDefault();setError('');setBusy(true);
  try {const c=await api<Course>('/courses','POST',{name,length:{kind:'days',count:1},slots:[blankSlot()]});setAdding(false);setName('');setSelected(c);courses.reload();}
  catch(err){setError(message(err));}finally{setBusy(false);}
 }
 return <>
  <section className="title"><div><p className="kicker">Настройка</p><h1>Курсы</h1><p className="muted">Часы, даты и правила приёма.</p></div><div className="course-title-actions"><button ref={importButton} type="button" onClick={()=>{setImportResult(null);setImporting(true);}}>Загрузить назначения</button><button type="button" className="primary" onClick={()=>setAdding(!adding)}>{adding?'Отмена':'Новый курс'}</button></div></section>
  {importing&&<ImportDrafts close={closeImport} saved={result=>{setImportResult(result);setFilters(defaults);courses.reload();closeImport();}}/>}
  {importResult&&<p role="status" className="notice">Добавлено черновиков: {importResult.newDrafts}. Пропущено уже импортированных: {importResult.skipped}. Открой черновик, чтобы сверить расписание перед активацией.</p>}
  {courses.error&&<p role="alert" className="notice error">{courses.error}</p>}
  {courses.loading&&!courses.data&&<Loading/>}
  {adding&&<form className="panel stack" onSubmit={create}><label>Название курса<input value={name} onChange={e=>setName(e.target.value)} required maxLength={120}/></label>
   {error&&<p role="alert" className="notice error">{error}</p>}<button type="submit" disabled={busy}>Создать черновик</button></form>}
  {selected&&<Editor key={`${selected.id}:${selected.revision}`} course={selected} info={info} close={()=>setSelected(null)} saved={()=>{setSelected(null);courses.reload();}}/>}
  {courses.data?.length===0&&<div className="panel empty"><h2>Пока нет курсов</h2><p>Создай курс вручную или загрузи файл с назначениями.</p></div>}
  {count>0&&<details className="panel course-filters"><summary><span>Фильтры и сортировка</span><span className="filter-count" role="status">{visible.length} из {count}</span></summary>
   <div className="filter-controls">
    <FilterSelect<'status'> label="Статус" value={filters.status} options={{all:'Все статусы',...statusNames}} change={v=>setFilter('status',v)}/>
    <FilterSelect<'form'> label="Форма препарата" value={filters.form} options={{all:'Все формы',...formNames}} change={v=>setFilter('form',v)}/>
    <FilterSelect<'length'> label="Тип курса" value={filters.length} options={{all:'Все типы',...lengthNames}} change={v=>setFilter('length',v)}/>
    <FilterSelect<'sort'> label="Сортировка" value={filters.sort} options={sortNames} change={v=>setFilter('sort',v)}/>
   </div>
   {changed&&<button type="button" className="small" onClick={()=>setFilters(defaults)}>Сбросить</button>}
  </details>}
  {count>0&&visible.length===0&&<div className="panel empty"><h2>Курсы не найдены</h2><p>Измени выбранные фильтры.</p></div>}
  <div className="cards">{visible.map(({course:c,status,start})=>{
   return <article className="panel course" key={c.id}><div className="course-copy"><FormIcon form={c.spec.form}/><div><p className="badge">{statusNames[status]}{c.hasFutureRevision?' · есть будущая правка':''}</p><h2>{c.spec.name}</h2><p className="muted small">{start?`Старт: ${fmt(start)}`:'Дата старта не задана'}</p></div></div>
    <button className="icon-button course-edit" type="button" aria-label="Редактировать" title="Редактировать" onClick={()=>{
     setSelected(c);requestAnimationFrame(()=>{
      const editor=document.getElementById('course-editor');
      editor?.focus({preventScroll:true});editor?.scrollIntoView({block:'start'});
     });
    }}><Icon name="edit"/></button></article>;
  })}</div>
 </>;
}

function Editor({course,info,close,saved}:{course:Course;info:Info;close:()=>void;saved:()=>void}){
 const api=useSessionApi();
 const [spec,setSpec]=useState<Spec>(()=>structuredClone(course.spec));
 const [effective,setEffective]=useState<'today'|'tomorrow'>(course.active?'tomorrow':'today');
 const [activate,setActivate]=useState(course.active), [preview,setPreview]=useState<Preview|null>(null);
 const [recurrenceConfirmed,setRecurrenceConfirmed]=useState(false);
 const [error,setError]=useState(''),[busy,setBusy]=useState(false);
 const originButton=useRef<HTMLButtonElement|null>(null);
 const update=(patch:Partial<Spec>)=>{
  setSpec(s=>({...s,...patch}));setPreview(null);setError('');
  if('slots' in patch||'length' in patch||'start' in patch)setRecurrenceConfirmed(false);
 };
 const slot=(i:number,patch:Partial<Spec['slots'][number]>)=>update({slots:spec.slots.map((s,n)=>n===i?{...s,...patch}:s)});
 const payload:Revision={activate,effective,spec:activate&&recurrenceConfirmed?{...spec,recurrenceConfirmed:true}:spec,revision:course.revision};
 const requiresPreview=activate||course.active;
 function dismissPreview(){
  setPreview(null);requestAnimationFrame(()=>originButton.current?.focus({preventScroll:true}));
 }
 async function submit(action:'preview'|'save'|'confirm'){
  if(busy||(action==='confirm'&&!preview))return;
  setError('');setBusy(true);
  try {
   if(action==='preview'||(action==='save'&&requiresPreview))setPreview(await api<Preview>(`/courses/${course.id}/preview`,'POST',payload));
   else{await api<Course>(`/courses/${course.id}`,'PUT',{...payload,previewToken:preview?.previewToken});saved();}
  }catch(e){setError(message(e));dismissPreview();}finally{setBusy(false);}
 }
 return <><form id="course-editor" tabIndex={-1} aria-labelledby="course-editor-title" className="panel editor stack" aria-busy={busy} onSubmit={e=>{
  e.preventDefault();
  const submitter=(e.nativeEvent as SubmitEvent).submitter;
  originButton.current=submitter instanceof HTMLButtonElement?submitter:null;
  void submit(submitter?.getAttribute('value')==='preview'?'preview':'save');
 }}>
  <header className="editor-toolbar">
   <div><p className="kicker">Редактор</p><h2 id="course-editor-title">{course.spec.name}</h2></div>
   <div className="editor-tools" role="group" aria-label="Действия редактора">
    <button type="submit" value="save" className="icon-button editor-save" aria-label="Сохранить" title="Сохранить" disabled={busy}><Icon name="save"/></button>
    <button type="submit" value="preview" className="icon-button" aria-label="Предпросмотр" title="Предпросмотр" disabled={busy}><Icon name="eye"/></button>
    <button type="button" className="icon-button" aria-label="Закрыть редактор" title="Закрыть редактор" disabled={busy} onClick={close}><Icon name="skip"/></button>
   </div>
  </header>
  {error&&<p className="notice error" role="alert">{error}</p>}
  <fieldset className="editor-fields stack" disabled={busy} aria-label="Параметры курса">
  {spec.note&&<p className="notice preserve">{spec.note}</p>}
  {course.recurrenceReviewRequired&&<p className="notice" id="recurrence-review">В расписании каждый слот повторяется ежедневно в заданное время {spec.length.kind==='cycles'?'в пределах каждого 21-дневного цикла':'в пределах курса'} с учётом границ фазы. Доза по чётным и нечётным числам не меняет частоту. Сверь это с исходным назначением. Если нужное повторение нельзя точно задать в редакторе, не активируй курс.</p>}
  <label>Название<input value={spec.name} maxLength={120} required onChange={e=>update({name:e.target.value})}/></label>
  <fieldset className="form-picker"><legend>Форма препарата</legend><div className="form-choices">
   {(['tablet','capsule','injection','suppository'] as const).map(form=><button type="button" key={form} aria-pressed={spec.form===form} onClick={()=>{const next=spec.form===form?'unknown':form;update({form:next,injection:next==='injection'});}}><FormIcon form={form} decorative/>{formNames[form]}</button>)}
  </div></fieldset>
  <div className="grid">
   <label>Тип курса<select value={spec.length.kind} onChange={e=>update({length:mode(e.target.value as Spec['length']['kind'])})}>
    {Object.entries(lengthNames).map(([key,label])=><option key={key} value={key}>{label}</option>)}
   </select></label>
   {spec.length.kind!=='cycles'&&<label>Фактическая дата начала<input type="date" value={spec.start} required={activate} onChange={e=>update({start:e.target.value})}/></label>}
   {spec.length.kind==='end'&&<label>Последний день<input type="date" value={spec.length.date} required={activate} onChange={e=>update({length:{kind:'end',date:e.target.value}})}/></label>}
   {(spec.length.kind==='days'||spec.length.kind==='months')&&<label>Длительность<input type="number" min="1" max={spec.length.kind==='months'?48:1500} value={spec.length.count||''} required onChange={e=>update({length:{kind:spec.length.kind as 'days'|'months',count:Number(e.target.value)}})}/></label>}
   {spec.length.kind==='cycles'&&spec.length.starts.map((d,i)=><label key={i}>Начало цикла {i+1}<input type="date" value={d} required={activate} onChange={e=>{const starts=(spec.length as Extract<Spec['length'],{kind:'cycles'}>).starts.slice();starts[i]=e.target.value;update({length:{kind:'cycles',starts}});}}/></label>)}
  </div>
  <p className="muted small">Дата начала и схема берутся из назначения. Время и правила подтверждаются перед включением.</p>
  {spec.slots.map((s,i)=><fieldset key={s.id} className="stack"><legend>Слот {i+1}</legend>
   <div className="grid"><label>Время слота {i+1}<input type="time" required={activate} value={s.time} onChange={e=>slot(i,{time:e.target.value})}/></label>
   <label>Доза и указания<textarea required={activate} value={s.dose} maxLength={800} onChange={e=>slot(i,{dose:e.target.value})}/></label></div>
   {s.phaseReviewRequired&&<p className="notice">Сверь исходную инструкцию и укажи границы фазы.</p>}
   <details open={s.phaseReviewRequired||s.fromDay!==undefined||s.throughDay!==undefined||s.oddDose!==undefined||undefined}><summary>Фаза и доза по нечётным числам</summary><div className="grid extra">
    <label>С дня<input type="number" min="1" max="1500" value={s.fromDay??''} onChange={e=>slot(i,{fromDay:e.target.value?Number(e.target.value):undefined})}/></label>
    <label>По день включительно<input type="number" min="1" max="1500" value={s.throughDay??''} onChange={e=>slot(i,{throughDay:e.target.value?Number(e.target.value):undefined})}/></label>
    <label>Доза по нечётным числам<textarea maxLength={800} value={s.oddDose??''} onChange={e=>slot(i,{oddDose:e.target.value||undefined})}/></label>
   </div></details><button type="button" className="small remove" onClick={()=>update({slots:spec.slots.filter((_,n)=>n!==i)})}>Удалить слот</button>
  </fieldset>)}
  <button type="button" disabled={spec.slots.length>=16} onClick={()=>update({slots:[...spec.slots,blankSlot()]})}>Добавить слот</button>
  {spec.approvalRequired&&<label className="check"><input type="checkbox" checked={spec.approved} onChange={e=>update({approved:e.target.checked})}/> Уточнения по назначению получены, схема подтверждена</label>}
  {course.recurrenceReviewRequired&&<label className="check"><input type="checkbox" aria-describedby="recurrence-review" checked={recurrenceConfirmed} onChange={e=>{setRecurrenceConfirmed(e.target.checked);setPreview(null);setError('');}}/> Ежедневное повторение слотов сверено с исходным назначением и соответствует ему</label>}
  {!course.active&&<label className="check"><input type="checkbox" checked={activate} onChange={e=>{setActivate(e.target.checked);setPreview(null);setError('');}}/> Активировать курс после сохранения</label>}
  {activate&&<label>Когда применить<select value={effective} onChange={e=>{setEffective(e.target.value as 'today'|'tomorrow');setPreview(null);setError('');}}><option value="today">Сегодня, только к будущим приёмам</option><option value="tomorrow">Завтра</option></select></label>}
  </fieldset>
 </form>
 {preview&&<PreviewSheet preview={preview} name={spec.name} zone={info.zone} active={requiresPreview} busy={busy} close={dismissPreview} confirm={()=>void submit('confirm')}/>}
 </>;
}

function PreviewSheet({preview,name,zone,active,busy,close,confirm}:{preview:Preview;name:string;zone:string;active:boolean;busy:boolean;close:()=>void;confirm:()=>void}){
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{
  const dialog=ref.current;
  if(!dialog)return;
  dialog.showModal();return ()=>dialog.close();
 },[]);
 return <dialog ref={ref} className="preview-sheet" aria-labelledby="preview-title" aria-busy={busy} onCancel={e=>{e.preventDefault();if(!busy)close();}}>
  <header><h2 id="preview-title">Предпросмотр изменений</h2><button className="icon-button" type="button" aria-label="Закрыть предпросмотр" title="Закрыть предпросмотр" onClick={close} disabled={busy}><Icon name="skip"/></button></header>
  <div className="preview-content stack">
   <p className="muted preview-name">{name}</p>
   {active?<>
    <p>Применить: {fmt(preview.effectiveDate)}{preview.lastDate?` · Последний день: ${fmt(preview.lastDate)}`:''}. Прошлые и уже отмеченные приёмы не изменятся.</p>
    {preview.replacesFuture&&<p>Эта правка заменит ранее запланированные будущие изменения.</p>}
    {preview.alreadySent&&<p>Уже отправленные уведомления нельзя отозвать.</p>}
    <div className="grid"><PreviewList title="Было" events={preview.before}/><PreviewList title="Станет" events={preview.after}/></div>
    <p className="muted small">Показаны ближайшие приёмы. Часовой пояс: {zone}.</p>
   </>:<p>Черновик не добавляет приёмы в расписание, пока курс не активирован.</p>}
  </div>
  <div className="preview-controls"><button type="button" onClick={close} disabled={busy}>Назад к правкам</button><button className="primary" type="button" disabled={busy} onClick={confirm}>{active?'Сохранить расписание':'Сохранить черновик'}</button></div>
 </dialog>;
}

function PreviewList({title,events}:{title:string;events:Event[]}){
 return <div><h4>{title}</h4>{events.length===0?<p className="muted">Нет приёмов</p>:<ul className="preview">{events.map(e=><li key={e.id}><div className="preview-line"><FormIcon form={e.form}/><b>{e.date} · {e.time}</b></div>{e.dose}</li>)}</ul>}</div>;
}
