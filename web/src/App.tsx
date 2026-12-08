import {useEffect,useState} from 'react';
import {useQuery,type Info} from './api.js';
import {Day} from './screens/Day.js';
import {Icon} from './Icons.js';
import {Loading} from './Loading.js';
import {Courses} from './screens/Courses.js';
import {Notifications} from './screens/Notifications.js';
const readHash=()=>window.location.hash.slice(1)||'/today';

export function App(){
 const [hash,setHash]=useState(readHash);
 const [raw,params]=hash.split('?');
 const route=['/today','/courses','/history','/notifications'].includes(raw)?raw:'/today';
 const query=useQuery<Info>('/info',true);
 useEffect(()=>{
   const change=()=>setHash(readHash());window.addEventListener('hashchange',change);
   return ()=>window.removeEventListener('hashchange',change);
 },[]);
 const items=[['/today','Сегодня','today'],['/courses','Курсы','courses'],['/history','История','history'],['/notifications','Уведомления','bell']] as const;
 const d=new URLSearchParams(params).get('date');
 return <><header className="top"><a className="brand" href="#/today"><img className="brand-icon" src="/icons/tabletochki-48.png" alt="" width="34" height="34"/>Таблеточки</a></header>
  <nav className="nav" aria-label="Разделы">{items.map(([path,label,icon])=><a key={path} href={`#${path}`} aria-current={path===route?'page':undefined}><Icon name={icon}/><span>{label}</span></a>)}</nav>
  <main id="main">
   {query.error&&<div className="notice error" role="alert">{query.error} <button type="button" onClick={query.reload}>Повторить</button></div>}
   {!query.data&&!query.error&&<Loading/>}
   {query.data&& (route==='/courses'?<Courses info={query.data}/>:route==='/notifications'?<Notifications info={query.data}/>:<Day key={route} date={d&&/^\d{4}-\d{2}-\d{2}$/.test(d)?d:query.data.today} info={query.data} history={route==='/history'}/>)}
  </main><footer>Часовой пояс плана: {query.data?.zone??'—'}</footer></>;
}
