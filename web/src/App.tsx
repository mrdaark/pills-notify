import {useCallback,useEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import {api,ApiError,SessionApi,useQuery,type Info} from './api.js';
import {Day} from './screens/Day.js';
import {Icon} from './Icons.js';
import {Loading} from './Loading.js';
import {Login} from './Login.js';
import {Courses} from './screens/Courses.js';
import {Notifications} from './screens/Notifications.js';
const readHash=()=>window.location.hash.slice(1)||'/today';
const unauthorized=(error:unknown)=>error instanceof ApiError&&error.status===401;
const logoutMessage='signed-out';
type Session={initialInfo:Info|null;verified:boolean;restoreVersion:number;suspended:boolean};

export function App(){
 const [session,setSession]=useState<Session|null>(()=>({initialInfo:null,verified:false,restoreVersion:0,suspended:false}));
 const current=useRef(session),logoutInFlight=useRef(false);
 const channel=useRef<BroadcastChannel|null>(null);
 const [expired,setExpired]=useState(false),[logoutPending,setLogoutPending]=useState(false),[logoutError,setLogoutError]=useState('');
 const [revokeUnknown,setRevokeUnknown]=useState(false);
 const leave=useCallback((from:Session|null,ended:boolean)=>{
  if(current.current!==from)return;
  current.current=null;
  setExpired(ended);setSession(null);setLogoutError('');
 },[]);
 const confirmedLogout=useCallback(()=>{
  leave(current.current,false);
  // Server confirmation still matters to peers if a local 401 cleared this view first.
  channel.current?.postMessage(logoutMessage);
 },[leave]);
 useEffect(()=>{
  if(typeof BroadcastChannel!=='function')return;
  const bus=new BroadcastChannel('pills-notify:auth');
  channel.current=bus;
  bus.onmessage=event=>{if(event.data===logoutMessage)leave(current.current,false);};
  return ()=>{channel.current=null;bus.close();};
 },[leave]);
 useEffect(()=>{
  function resetView(event:PageTransitionEvent){
   const from=current.current;
   if(!event.persisted||!from)return;
   // Strip the private DOM before it is cached; on restore mount a fresh /info query.
   // The tab may have missed a broadcast while frozen.
   const next={initialInfo:null,verified:from.verified,restoreVersion:from.restoreVersion+1,suspended:event.type==='pagehide'};
   current.current=next;
   flushSync(()=>setSession(next));
  }
  window.addEventListener('pagehide',resetView);
  window.addEventListener('pageshow',resetView);
  return ()=>{
   window.removeEventListener('pagehide',resetView);
   window.removeEventListener('pageshow',resetView);
  };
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
  const next={initialInfo:info,verified:true,restoreVersion:0,suspended:false};
  current.current=next;
  setExpired(false);setRevokeUnknown(false);setSession(next);
 }
 async function endAccess(all:boolean){
  if(!session||current.current!==session||logoutInFlight.current)return;
  logoutInFlight.current=true;setLogoutPending(true);setLogoutError('');setRevokeUnknown(false);
  try{
   try{
    const result=await api<unknown>(all?'/auth/revoke-all':'/auth/logout','POST',undefined,AbortSignal.timeout(10_000));
    if(result===undefined){confirmedLogout();return;}
   }catch{/* The session might already be revoked even if the response was lost. */}
   try{
    await api<Info>('/info','GET',undefined,AbortSignal.timeout(10_000));
   }catch(error){
    if(unauthorized(error)){
     // A 401 is sufficient to hide private data, but cannot prove that all
     // subscriptions were revoked rather than just this session expiring.
     if(all)setRevokeUnknown(true);
     confirmedLogout();return;
    }
   }
   if(current.current)setLogoutError(all?'Не удалось подтвердить полный отзыв доступа. Проверь подключение и повтори.':'Не удалось подтвердить выход. Попробуй ещё раз.');
  }finally{logoutInFlight.current=false;setLogoutPending(false);}
 }
 if(!session)return <><Header/><Login expired={expired} blocked={logoutPending} revokeUnknown={revokeUnknown} onLogin={login}/></>;
 if(session.suspended)return <><Header/><main id="main"><Loading/></main></>;
 return <SessionApi.Provider value={sessionApi}>
  <ProtectedApp key={session.restoreVersion} initialInfo={session.initialInfo} logout={()=>void endAccess(false)} logoutPending={logoutPending} logoutError={logoutError} revokeAll={()=>endAccess(true)}/>
 </SessionApi.Provider>;
}

function Header({logout,pending=false}:{logout?:()=>void;pending?:boolean}){
 const brand=<><img className="brand-icon" src="/icons/tabletochki-48.png" alt="" width="34" height="34"/>Таблеточки</>;
 return <header className="top">{logout?<>
  <a className="brand" href="#/today">{brand}</a>
  <button className="sign-out" type="button" disabled={pending} onClick={logout}>{pending?'Выход…':'Выйти'}</button>
 </>:<span className="brand">{brand}</span>}</header>;
}

function ProtectedApp({initialInfo,logout,logoutPending,logoutError,revokeAll}:{initialInfo:Info|null;logout:()=>void;logoutPending:boolean;logoutError:string;revokeAll:()=>Promise<void>}){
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
   {info&&(route==='/courses'?<Courses info={info}/>:route==='/notifications'?<Notifications info={info} onRevokeAll={revokeAll}/>:<Day key={route} date={d&&/^\d{4}-\d{2}-\d{2}$/.test(d)?d:info.today} info={info} history={route==='/history'}/>)}
  </main>{info&&<footer><p>Часовой пояс плана: {info.zone}</p><p>Выход не отключает уведомления на этом устройстве.</p></footer>}</>;
}
