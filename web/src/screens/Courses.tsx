import {useState,type FormEvent} from 'react';
import {FormIcon,formNames} from '../Icons.js';
import {api,fmt,message,useQuery,type Course,type Event,type Info,type Preview,type Revision,type Spec} from '../api.js';

function blankSlot():Spec['slots'][number]{return {id:crypto.randomUUID(),time:'',dose:''};}
const mode=(kind:Spec['length']['kind']):Spec['length']=>kind==='days'?{kind,count:1}:kind==='months'?{kind,count:1}:kind==='cycles'?{kind,starts:['','','']}:{kind,date:''};

export function Courses({info}:{info:Info}){
 const courses=useQuery<Course[]>('/courses',true);
 const [selected,setSelected]=useState<Course|null>(null),[adding,setAdding]=useState(false),[name,setName]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 async function create(e:FormEvent){
  e.preventDefault();setError('');setBusy(true);
  try {const c=await api<Course>('/courses','POST',{name,length:{kind:'days',count:1},slots:[blankSlot()]});setAdding(false);setName('');setSelected(c);courses.reload();}
  catch(err){setError(message(err));}finally{setBusy(false);}
 }
 return <>
  <section className="title"><div><p className="kicker">Настройка</p><h1>Курсы</h1><p className="muted">Часы, даты и правила приёма.</p></div><button className="primary" onClick={()=>setAdding(!adding)}>{adding?'Отмена':'Новый курс'}</button></section>
  {courses.error&&<p role="alert" className="notice error">{courses.error}</p>}
  {courses.loading&&!courses.data&&<p role="status">Загрузка…</p>}
  {adding&&<form className="panel stack" onSubmit={create}><label>Название курса<input value={name} onChange={e=>setName(e.target.value)} required maxLength={120}/></label>
   {error&&<p role="alert" className="notice error">{error}</p>}<button type="submit" disabled={busy}>Создать черновик</button></form>}
  {selected&&<Editor key={`${selected.id}:${selected.revision}`} course={selected} info={info} close={()=>setSelected(null)} saved={()=>{setSelected(null);courses.reload();}}/>}
  {courses.data?.length===0&&<div className="panel empty"><h2>Пока нет курсов</h2><p>Добавь курс вручную или импортируй план через команду на сервере.</p></div>}
  <div className="cards">{courses.data?.map(c=>{
   const state=c.active?(c.lastDate&&c.lastDate<info.today?'Завершён':'Активен'):(c.spec.approvalRequired&&!c.spec.approved?'Нужно уточнение':'Черновик');
   return <article className="panel course" key={c.id}><div className="course-copy"><FormIcon form={c.spec.form}/><div><p className="badge">{state}{c.hasFutureRevision?' · есть будущая правка':''}</p><h2>{c.spec.name}</h2><p className="muted small">{c.spec.start?`Старт: ${fmt(c.spec.start)}`:'Дата старта не задана'}</p></div></div>
    <a className="button" href="#course-editor" onClick={e=>{e.preventDefault();setSelected(c);requestAnimationFrame(()=>document.getElementById('course-editor')?.scrollIntoView({block:'start'}));}}>Редактировать</a></article>;
  })}</div>
 </>;
}

function Editor({course,info,close,saved}:{course:Course;info:Info;close:()=>void;saved:()=>void}){
 const [spec,setSpec]=useState<Spec>(()=>structuredClone(course.spec));
 const [effective,setEffective]=useState<'today'|'tomorrow'>(course.active?'tomorrow':'today');
 const [activate,setActivate]=useState(course.active), [preview,setPreview]=useState<Preview|null>(null);
 const [error,setError]=useState(''),[busy,setBusy]=useState(false);
 const update=(patch:Partial<Spec>)=>{setSpec(s=>({...s,...patch}));setPreview(null);setError('');};
 const slot=(i:number,patch:Partial<Spec['slots'][number]>)=>update({slots:spec.slots.map((s,n)=>n===i?{...s,...patch}:s)});
 const payload:Revision={activate,effective,spec,revision:course.revision};
 async function submit(action:'preview'|'save'){
  setError('');setBusy(true);
  try {
   if(action==='preview')setPreview(await api<Preview>(`/courses/${course.id}/preview`,'POST',payload));
   else{await api<Course>(`/courses/${course.id}`,'PUT',{...payload,previewToken:preview?.previewToken});saved();}
  }catch(e){setError(message(e));setPreview(null);}finally{setBusy(false);}
 }
 return <form id="course-editor" className="panel editor stack" onSubmit={e=>{e.preventDefault();void submit('preview');}}>
  <div className="split"><div><p className="kicker">Редактор</p><h2>{course.spec.name}</h2></div><button type="button" onClick={close}>Закрыть</button></div>
  {spec.note&&<p className="notice preserve">{spec.note}</p>}
  <label>Название<input value={spec.name} maxLength={120} required onChange={e=>update({name:e.target.value})}/></label>
  <fieldset className="form-picker"><legend>Форма препарата</legend><div className="form-choices">
   {(['tablet','capsule','injection'] as const).map(form=><button type="button" key={form} aria-pressed={spec.form===form} onClick={()=>{const next=spec.form===form?'unknown':form;update({form:next,injection:next==='injection'});}}><FormIcon form={form} decorative/>{formNames[form]}</button>)}
  </div></fieldset>
  <div className="grid">
   <label>Тип курса<select value={spec.length.kind} onChange={e=>update({length:mode(e.target.value as Spec['length']['kind'])})}>
    <option value="days">Дни</option><option value="months">Календарные месяцы</option><option value="end">До даты включительно</option><option value="cycles">Три цикла по 21 дню</option>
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
   <details open={s.fromDay!==undefined||s.throughDay!==undefined||s.oddDose!==undefined||undefined}><summary>Фаза и доза по нечётным числам</summary><div className="grid extra">
    <label>С дня<input type="number" min="1" max="1500" value={s.fromDay??''} onChange={e=>slot(i,{fromDay:e.target.value?Number(e.target.value):undefined})}/></label>
    <label>По день включительно<input type="number" min="1" max="1500" value={s.throughDay??''} onChange={e=>slot(i,{throughDay:e.target.value?Number(e.target.value):undefined})}/></label>
    <label>Доза по нечётным числам<textarea maxLength={800} value={s.oddDose??''} onChange={e=>slot(i,{oddDose:e.target.value||undefined})}/></label>
   </div></details><button type="button" className="small remove" onClick={()=>update({slots:spec.slots.filter((_,n)=>n!==i)})}>Удалить слот</button>
  </fieldset>)}
  <button type="button" disabled={spec.slots.length>=16} onClick={()=>update({slots:[...spec.slots,blankSlot()]})}>Добавить слот</button>
  {spec.approvalRequired&&<label className="check"><input type="checkbox" checked={spec.approved} onChange={e=>update({approved:e.target.checked})}/> Уточнения по назначению получены, схема подтверждена</label>}
  {!course.active&&<label className="check"><input type="checkbox" checked={activate} onChange={e=>{setActivate(e.target.checked);setPreview(null);setError('');}}/> Активировать курс после сохранения</label>}
  {activate&&<label>Когда применить<select value={effective} onChange={e=>{setEffective(e.target.value as 'today'|'tomorrow');setPreview(null);setError('');}}><option value="today">Сегодня, только к будущим приёмам</option><option value="tomorrow">Завтра</option></select></label>}
  {error&&<p className="notice error" role="alert">{error}</p>}
  <div className="actions"><button type="submit" disabled={busy}>Предпросмотр</button>{!activate&&!course.active&&<button type="button" className="primary" disabled={busy} onClick={()=>void submit('save')}>Сохранить черновик</button>}</div>
  {preview&&<section aria-label="Предпросмотр изменений" className="notice stack" aria-live="polite"><h3>Предпросмотр изменений</h3>
    <p>Применить: {fmt(preview.effectiveDate)}{preview.lastDate?` · Последний день: ${fmt(preview.lastDate)}`:''}. Прошлые и уже отмеченные приёмы не изменятся.</p>
    {preview.replacesFuture&&<p>Эта правка заменит ранее запланированные будущие изменения.</p>}
    {preview.alreadySent&&<p>Уже отправленные уведомления нельзя отозвать.</p>}
    <div className="grid"><PreviewList title="Было" events={preview.before}/><PreviewList title="Станет" events={preview.after}/></div>
    <p className="muted small">Предпросмотр показывает ближайшие приёмы. Часовой пояс: {info.zone}.</p>
    {activate&&<button className="primary" type="button" disabled={busy} onClick={()=>void submit('save')}>Сохранить расписание</button>}
  </section>}
 </form>;
}

function PreviewList({title,events}:{title:string;events:Event[]}){
 return <div><h4>{title}</h4>{events.length===0?<p className="muted">Нет приёмов</p>:<ul className="preview">{events.map(e=><li key={e.id}><div className="preview-line"><FormIcon form={e.form}/><b>{e.date} · {e.time}</b></div>{e.dose}</li>)}</ul>}</div>;
}
