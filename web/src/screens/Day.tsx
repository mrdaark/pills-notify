import {useState} from 'react';
import {api,fmt,message,useQuery,type Event,type Info} from '../api.js';

export function Day({date,info,history}:{date:string;info:Info;history:boolean}){
 const day=useQuery<Event[]>(`/day?date=${encodeURIComponent(date)}`,true);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const disabled=busy||day.loading||day.offline||Boolean(day.error);
 const groups=new Map<string,Event[]>();
 for(const row of day.data??[])groups.set(row.time,[...(groups.get(row.time)??[]),row]);
 const marked=day.data?.filter(e=>e.mark!==null).length??0;
 async function mark(row:Event,status:Event['mark']){
  setBusy(true);setError('');
  try {await api(`/intake/${encodeURIComponent(row.id)}`,'PUT',{status,version:row.version,markRevision:row.markRevision});day.reload();}
  catch(e){setError(message(e));day.reload();}finally{setBusy(false);}
 }
 return <>
  <section className="title"><div><p className="kicker">{history?'Журнал':'Расписание'}</p><h1>{history?'История':date===info.today?'Сегодня':'Приёмы'}</h1><p className="muted">{date.length===10&&!Number.isNaN(Date.parse(date))?fmt(date):date}</p></div>
   <label>Дата<input type="date" value={date} onChange={e=>{if(e.target.value)location.hash=`#/${history?'history':'today'}?date=${e.target.value}`;}}/></label>
  </section>
  {day.offline&&<p role="alert" className="notice error">Нет сети. Показан последний загруженный график; отметки отключены.</p>}
  {day.error&&!day.offline&&<p role="alert" className="notice error">Не удалось обновить график. {day.error} <button onClick={day.reload}>Повторить</button></p>}
  {day.updatedAt!==null&&<p className="muted small">Обновлено: {new Date(day.updatedAt).toLocaleTimeString('ru-RU')}</p>}
  {error&&<p role="alert" className="notice error">{error}</p>}
  {!day.data&&day.loading&&<p role="status">Загрузка…</p>}
  {day.data&&<p className="muted" aria-live="polite">{marked} из {day.data.length} с отметкой</p>}
  {day.data?.length===0&&<div className="panel empty"><h2>Приёмов нет</h2><p>На эту дату нет активных курсов.</p><a href="#/courses">Открыть курсы</a></div>}
  {[...groups].map(([time,list])=><section className="slot" key={time}><h2>{time}</h2><div className="cards">{list.map(row=><article key={row.id} className={'panel intake '+(row.mark??'')}>
    <div><h3>{row.name}</h3><p className="dose">{row.dose}</p></div>
    {row.mark?<p className="badge">{row.mark==='taken'?(row.injection?'Отмечено: введено':'Отмечено: принято'):'Отмечено: пропущено'}</p>:<p className="muted small">{row.at<Date.now()?'Нет отметки':'По графику'}</p>}
    <div className="actions">{row.mark?<button disabled={disabled} onClick={()=>void mark(row,null)}>Отменить отметку</button>:<><button className="primary" disabled={disabled} onClick={()=>void mark(row,'taken')}>{row.injection?'Введено':'Принял'}</button><button disabled={disabled} onClick={()=>void mark(row,'skipped')}>Пропустил</button></>}</div>
  </article>)}</div></section>)}
 </>;
}
