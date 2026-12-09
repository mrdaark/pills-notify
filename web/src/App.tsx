import {useCallback,useEffect,useRef,useState} from 'react';
import {api,ApiError,SessionApi,useQuery,type Info} from './api.js';
import {Day} from './screens/Day.js';
import {Icon} from './Icons.js';
import {Loading} from './Loading.js';
import {Login} from './Login.js';
import {Courses} from './screens/Courses.js';
import {Notifications} from './screens/Notifications.js';
const readHash=()=>window.location.hash.slice(1)||'/today';
const unauthorized=(error:unknown)=>error instanceof ApiError&&error.status===401;
type Session={initialInfo:Info|null;verified:boolean};

export function App(){
 const [session,setSession]=useState<Session|null>(()=>({initialInfo:null,verified:false}));
 const current=useRef(session),logoutInFlight=useRef(false);
 const [expired,setExpired]=useState(false),[logoutPending,setLogoutPending]=useState(false),[logoutError,setLogoutError]=useState('');
 const leave=useCallback((from:Session,ended:boolean)=>{
  if(current.current!==from)return;
  current.current=null;
  setExpired(ended);setSession(null);setLogoutError('');
 },[]);
 const sessionApi=useCallback(async <T,>(...args:Parameters<typeof api>):Promise<T>=>{
  // Bind requests to the mounted session, not to whichever cookie is current when they finish.
  if(!session||current.current!==session)throw new ApiError(401,'Сеанс завершён.');
  try{
   const result=await api<T>(...args);
   session.verified=true;
   return result;
  }catch(error){
   if(unauthorized(error))leave(session,session.verified&&!logoutInFlight.current);
   throw error;
  }
 },[session,leave]);
 function login(info:Info){
  const next={initialInfo:info,verified:true};
  current.current=next;
  setExpired(false);setSession(next);
 }
 async function logout(){
  if(!session||current.current!==session||logoutInFlight.current)return;
  logoutInFlight.current=true;setLogoutPending(true);setLogoutError('');
  try{
   try{
    const result=await api<unknown>('/auth/logout','POST',undefined,AbortSignal.timeout(10_000));
    if(result===undefined){leave(session,false);return;}
   }catch{/* The session might already be revoked even if the response was lost. */}
   if(current.current!==session)return;
   try{
    await api<Info>('/info','GET',undefined,AbortSignal.timeout(10_000));
   }catch(error){
    if(unauthorized(error)){leave(session,false);return;}
   }
   if(current.current===session)setLogoutError('Не удалось подтвердить выход. Попробуй ещё раз.');
  }finally{logoutInFlight.current=false;setLogoutPending(false);}
 }
 if(!session)return <><Header/><Login expired={expired} blocked={logoutPending} onLogin={login}/></>;
 return <SessionApi.Provider value={sessionApi}>
  <ProtectedApp initialInfo={session.initialInfo} logout={logout} logoutPending={logoutPending} logoutError={logoutError}/>
 </SessionApi.Provider>;
}

function Header({logout,pending=false}:{logout?:()=>void;pending?:boolean}){
 const brand=<><img className="brand-icon" src="/icons/tabletochki-48.png" alt="" width="34" height="34"/>Таблеточки</>;
 return <header className="top">{logout?<>
  <a className="brand" href="#/today">{brand}</a>
  <button className="sign-out" type="button" disabled={pending} onClick={logout}>{pending?'Выход…':'Выйти'}</button>
 </>:<span className="brand">{brand}</span>}</header>;
}

function ProtectedApp({initialInfo,logout,logoutPending,logoutError}:{initialInfo:Info|null;logout:()=>void;logoutPending:boolean;logoutError:string}){
 const [hash,setHash]=useState(readHash);
 const [raw,params]=hash.split('?');
 const route=['/today','/courses','/history','/notifications'].includes(raw)?raw:'/today';
 const query=useQuery<Info>('/info',true);
 const info=query.data??initialInfo;
 useEffect(()=>{
  const change=()=>setHash(readHash());window.addEventListener('hashchange',change);
  return ()=>window.removeEventListener('hashchange',change);
 },[]);
 const items=[['/today','Сегодня','today'],['/courses','Курсы','courses'],['/history','История','history'],['/notifications','Уведомления','bell']] as const;
 const d=new URLSearchParams(params).get('date');
 return <><Header logout={info?logout:undefined} pending={logoutPending}/>
  {info&&<nav className="nav" aria-label="Разделы">{items.map(([path,label,icon])=><a key={path} href={`#${path}`} aria-current={path===route?'page':undefined}><Icon name={icon}/><span>{label}</span></a>)}</nav>}
  <main id="main">
   {logoutError&&<p className="notice error auth-notice" role="alert">{logoutError}</p>}
   {query.error&&<div className="notice error auth-notice" role="alert"><span>{info?'Не удалось обновить сведения о приложении.':'Не удалось проверить вход. Проверь подключение.'}</span><button type="button" onClick={query.reload}>Повторить</button></div>}
   {!info&&!query.error&&<Loading/>}
   {info&&(route==='/courses'?<Courses info={info}/>:route==='/notifications'?<Notifications info={info}/>:<Day key={route} date={d&&/^\d{4}-\d{2}-\d{2}$/.test(d)?d:info.today} info={info} history={route==='/history'}/>)}
  </main>{info&&<footer><p>Часовой пояс плана: {info.zone}</p><p>Выход не отключает уведомления на этом устройстве.</p></footer>}</>;
}
