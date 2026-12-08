import {useEffect,useState} from 'react';
import {useQuery,type Info} from './api.js';
import {Day} from './screens/Day.js';
import {Courses} from './screens/Courses.js';
import {Notifications} from './screens/Notifications.js';
const readHash=()=>window.location.hash.slice(1)||'/today';

export function App(){
 const [hash,setHash]=useState(readHash);
 const [raw,params]=hash.split('?');
 const route=['/today','/courses','/history','/notifications'].includes(raw)?raw:'/today';
 const query=useQuery<Info>('/info');
 useEffect(()=>{
   const change=()=>setHash(readHash());window.addEventListener('hashchange',change);
   return ()=>window.removeEventListener('hashchange',change);
 },[]);
 useEffect(()=>{
  const refresh=()=>query.reload();
  const interval=window.setInterval(refresh,60_000);window.addEventListener('focus',refresh);
  return ()=>{window.clearInterval(interval);window.removeEventListener('focus',refresh);};
 },[]);
 const items=[['/today','Сегодня'],['/courses','Курсы'],['/history','История'],['/notifications','Уведомления']];
 const d=new URLSearchParams(params).get('date');
 return <><header className="top"><a className="brand" href="#/today"><span className="brand-icon" aria-hidden="true">✓</span>График приёма</a><p>Личное расписание</p></header>
  <nav className="nav" aria-label="Разделы">{items.map(([path,label])=><a key={path} href={`#${path}`} aria-current={path===route?'page':undefined}>{label}</a>)}</nav>
  <main id="main">
   {query.error&&<div className="notice error" role="alert">{query.error} <button type="button" onClick={query.reload}>Повторить</button></div>}
   {!query.data&&!query.error&&<p role="status">Загрузка…</p>}
   {query.data&& (route==='/courses'?<Courses info={query.data}/>:route==='/notifications'?<Notifications info={query.data}/>:<Day key={route} date={d&&/^\d{4}-\d{2}-\d{2}$/.test(d)?d:query.data.today} info={query.data} history={route==='/history'}/>)}
  </main><footer>Часовой пояс плана: {query.data?.zone??'—'}</footer></>;
}
