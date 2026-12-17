import {useEffect,useRef,useState} from 'react';
import {fmt,message,useQuery,useSessionApi,type DayCard,type Event,type Info} from '../api.js';
import {FormIcon,Icon} from '../Icons.js';
import {Loading} from '../Loading.js';

export function Day({date,info,history}:{date:string;info:Info;history:boolean}){
 const api=useSessionApi();
 const day=useQuery<DayCard[]>(`/day?date=${encodeURIComponent(date)}`,true);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[now,setNow]=useState(Date.now);
 const [menu,setMenu]=useState<string|null>(null);
 const focusAfter=useRef<string|null>(null), buttons=useRef(new Map<string,HTMLButtonElement>());
 const disabled=busy||day.needsSync||day.offline||Boolean(day.error);
 const rows=(history?day.data?.filter(e=>e.mark==='taken'||e.mark==='skipped'):day.data)??[];
 const groups=new Map<string,DayCard[]>();
 for(const row of rows){const group=groups.get(row.time);if(group)group.push(row);else groups.set(row.time,[row]);}
 const taken=rows.filter(e=>e.mark==='taken').length, skipped=rows.filter(e=>e.mark==='skipped').length;
 const nextAt=rows.find(e=>e.mark===null&&e.at>=now)?.at;
 const markTime=history?new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:info.zone}):undefined;
 useEffect(()=>{
  if(history)return;
  const sync=()=>setNow(Date.now());
  const timeout=window.setTimeout(sync,Math.max(1,Math.min(60_000,(nextAt??Infinity)-Date.now()+1)));
  window.addEventListener('focus',sync);document.addEventListener('visibilitychange',sync);
  return ()=>{window.clearTimeout(timeout);window.removeEventListener('focus',sync);document.removeEventListener('visibilitychange',sync);};
 },[history,now,nextAt]);
 useEffect(()=>{setMenu(null);focusAfter.current=null;},[date]);
 useEffect(()=>{
  const sw=navigator.serviceWorker;
  const refresh=(e:MessageEvent)=>{if(e.data?.type==='dose-marked')day.reload();};
  sw?.addEventListener('message',refresh);
  return ()=>sw?.removeEventListener('message',refresh);
 },[day.reload]);
 useEffect(()=>{
  if(disabled||!focusAfter.current)return;
  const button=buttons.current.get(focusAfter.current);
  focusAfter.current=null;
  if(button&&(document.activeElement===document.body||button.closest('article')?.contains(document.activeElement)))button.focus();
 },[day.data,disabled]);
 async function mark(row:Event,status:Event['mark']){
  if(history||disabled||(status==='skipped'&&Date.now()<=row.at))return;
  focusAfter.current=row.id;setMenu(null);setBusy(true);setError('');
  try {await api(`/intake/${encodeURIComponent(row.id)}`,'PUT',{status,version:row.version,markRevision:row.markRevision});day.reload();}
  catch(e){setError(message(e));day.reload();}finally{setBusy(false);}
 }
 function go(d:string){location.hash=`#/${history?'history':'today'}?date=${d}`;}
 const validDate=date.length===10&&!Number.isNaN(Date.parse(date));
 function step(n:number){const d=new Date(`${date}T00:00:00Z`);d.setUTCDate(d.getUTCDate()+n);go(d.toISOString().slice(0,10));}
 function mainButton(id:string,node:HTMLButtonElement|null){if(node)buttons.current.set(id,node);else buttons.current.delete(id);}
 return <>
  <section className="title day-title"><div><h1>{history?'История':date===info.today?'Сегодня':'Приёмы'}</h1><p className="muted">{validDate?fmt(date):date}</p></div>
   <div className="date-tools">
    <button className="icon-button" type="button" title="Предыдущий день" aria-label="Предыдущий день" disabled={!validDate} onClick={()=>step(-1)}><Icon name="left"/></button>
    <input type="date" aria-label="Дата" value={date} onChange={e=>{if(e.target.value)go(e.target.value);}}/>
    <button className="icon-button" type="button" title="Следующий день" aria-label="Следующий день" disabled={!validDate} onClick={()=>step(1)}><Icon name="right"/></button>
   </div>
  </section>
  {day.offline&&<p role="alert" className="notice error">Нет сети. {history?(day.data?'Показаны последние загруженные отметки.':'Не удалось загрузить отметки.'):'Показан последний загруженный график; отметки отключены.'}</p>}
  {day.error&&!day.offline&&<p role="alert" className="notice error">Не удалось обновить {history?'историю':'график'}. {day.error} <button onClick={day.reload}>Повторить</button></p>}
  {error&&<p role="alert" className="notice error">{error}</p>}
  {!day.data&&day.loading&&<Loading/>}
  {day.data&&(!history||rows.length>0)&&<p className="day-stats" aria-live="polite">Принято: <strong>{taken}{!history&&` из ${rows.length}`}</strong>{(history||skipped>0)&&<span> · Пропущено: {skipped}</span>}</p>}
  {!history&&rows.length>0&&<div className="segments" aria-hidden="true">{rows.map(e=><span key={e.id} className={e.mark??undefined}/>)}</div>}
  {day.data&&rows.length===0&&<div className="panel empty">{history?<><h2>Нет отметок</h2><p>На эту дату нет отметок о приёмах или пропусках.</p></>:<><h2>Приёмов нет</h2><p>На эту дату нет активных курсов.</p><a href="#/courses">Открыть курсы</a></>}</div>}
  {[...groups].map(([time,list])=><section className="slot" key={time}><h2>{time}</h2><div className="intake-group">{list.map(row=>{
   const takeLabel=row.injection?'Введено':'Принял';
   const status=row.mark==='taken'?(row.injection?'Введено':'Принято'):'Пропущено';
   const stamp=markTime&&row.markedAt!==null?new Date(row.markedAt):null;
   return <article key={row.id} className="intake-row">
    <FormIcon form={(!history?row.displayForm:undefined)??row.form??(row.injection?'injection':'unknown')}/>
    <div className="intake-copy"><h3>{row.name}</h3><p className="dose intake-dose">{row.dose}</p>
     {stamp&&<p className="intake-dose">Отметка: <time dateTime={stamp.toISOString()}>{markTime?.format(stamp)}</time></p>}
    </div>
    <div className="intake-actions">
    {row.mark&&<span className={`intake-status ${row.mark}`}><Icon name={row.mark==='taken'?'check':'skip'} size={14}/>{status}</span>}
    {!history&&(row.mark?<div className="row-menu" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setMenu(null);}} onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();setMenu(null);buttons.current.get(row.id)?.focus();}}}>
     <button ref={node=>mainButton(row.id,node)} type="button" className="icon-button" aria-label="Действия с отметкой" title="Действия с отметкой" aria-expanded={menu===row.id} disabled={disabled} onClick={()=>setMenu(menu===row.id?null:row.id)}><Icon name="more"/></button>
     {menu===row.id&&<div className="row-menu-panel"><button type="button" disabled={disabled} onClick={()=>void mark(row,null)}><Icon name="undo" size={18}/>Отменить отметку</button></div>}
    </div>:<>
     <button ref={node=>mainButton(row.id,node)} type="button" className="icon-button take" aria-label={takeLabel} title={takeLabel} disabled={disabled} onClick={()=>void mark(row,'taken')}><span><Icon name="check"/></span></button>
     {now>row.at&&<button type="button" className="icon-button pass" aria-label="Пропустил" title="Пропустил" disabled={disabled} onClick={()=>void mark(row,'skipped')}><span><Icon name="skip"/></span></button>}
    </>)}</div>
   </article>;
  })}</div></section>)}
  {day.updatedAt!==null&&<p className="sync-stamp muted small">Обновлено: {new Date(day.updatedAt).toLocaleTimeString('ru-RU',history?{timeZone:info.zone}:undefined)}</p>}
 </>;
}
