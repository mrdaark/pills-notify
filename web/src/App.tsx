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
const tagFormat=/^[0-9a-f]{64}$/u;
const legacyLogout='signed-out';
type Session={initialInfo:Info|null;tag?:string;scope?:string;checkSameSession?:boolean;verified:boolean;restoreVersion:number;suspended:boolean};

export function App(){
 const [session,setSession]=useState<Session|null>(()=>({initialInfo:null,verified:false,restoreVersion:0,suspended:false}));
 const current=useRef(session),logoutInFlight=useRef(false);
 const channel=useRef<BroadcastChannel|null>(null), legacyChannel=useRef<BroadcastChannel|null>(null), retired=useRef(new Set<string>());
 const [expired,setExpired]=useState(false),[logoutPending,setLogoutPending]=useState(false),[logoutError,setLogoutError]=useState('');
 const [revokeUnknown,setRevokeUnknown]=useState(false);
 const leave=useCallback((from:Session|null,ended:boolean)=>{
  if(current.current!==from)return;
  current.current=null;
  setExpired(ended);setSession(null);setLogoutError('');
 },[]);
 const remember=useCallback((tag:string)=>{
  const recent=retired.current;
  recent.add(tag);
  if(recent.size>32)recent.delete(recent.values().next().value!);
 },[]);
 const shareInvalidation=useCallback((tag:string|undefined,scope=false)=>{
  if(!tag)return;
  remember(tag);
  channel.current?.postMessage({type:scope?'invalidate-scope':'invalidate',tag});
 },[remember]);
 const confirmedLogout=useCallback((originatingTag:string,revokedScope?:string)=>{
  // /info may have adopted another cookie in the same mounted tab since the
  // action began. Only immutable labels identify what the server revoked.
  if(revokedScope)shareInvalidation(revokedScope,true);
  else shareInvalidation(originatingTag);
  legacyChannel.current?.postMessage(legacyLogout);
  const active=current.current;
  if(!active||active.tag===originatingTag||(revokedScope&&active.scope===revokedScope))leave(active,false);
 },[leave,shareInvalidation]);
 useEffect(()=>{
  if(typeof BroadcastChannel!=='function')return;
  const bus=new BroadcastChannel('pills-notify:auth:v2');
  const legacy=new BroadcastChannel('pills-notify:auth');
  channel.current=bus;
  legacyChannel.current=legacy;
  bus.onmessage=({data})=>{
   if((data?.type!=='invalidate'&&data?.type!=='invalidate-scope')||typeof data.tag!=='string'||!tagFormat.test(data.tag))return;
   remember(data.tag);
   const active=current.current;
   if((data.type==='invalidate-scope'?active?.scope:active?.tag)===data.tag)leave(active,false);
  };
  legacy.onmessage=({data})=>{
   const from=current.current;
   if(data!==legacyLogout||!from)return;
   // An older bundle cannot identify the revoked session. Hide its peer's
   // private view until a fresh read confirms this exact session still works.
   const next={...from,initialInfo:null,checkSameSession:true,restoreVersion:from.restoreVersion+1};
   current.current=next;
   flushSync(()=>setSession(next));
  };
  return ()=>{channel.current=null;legacyChannel.current=null;bus.close();legacy.close();};
 },[leave,remember]);
 useEffect(()=>{
  function resetView(event:PageTransitionEvent){
   const from=current.current;
   if(!event.persisted||!from)return;
   // Strip the private DOM before it is cached; on restore mount a fresh /info query.
   // The tab may have missed a broadcast while frozen.
   const next={...from,initialInfo:null,restoreVersion:from.restoreVersion+1,suspended:event.type==='pagehide'};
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
  const requestTag=session.tag;
  try{
   const result=await api<T>(...args);
   if(current.current!==session)throw new ApiError(401,'Сеанс завершён.');
   if(args[0]==='/info'){
    const {sessionTag,scope}=result as Info;
    if(retired.current.has(sessionTag)||retired.current.has(scope)||(session.checkSameSession&&session.tag&&session.tag!==sessionTag))
     throw new ApiError(401,'Сеанс завершён.');
    session.checkSameSession=false;
    session.tag=sessionTag;
    session.scope=scope;
    session.verified=true;
   }
   return result;
  }catch(error){
   if(unauthorized(error)&&current.current===session&&session.tag===requestTag){
    if(!logoutInFlight.current)shareInvalidation(requestTag);
    leave(session,session.verified&&!logoutInFlight.current);
   }
   throw error;
  }
 },[session,leave,shareInvalidation]);
 function login(info:Info){
  shareInvalidation(info.replacedTag);
  if(retired.current.has(info.sessionTag)||retired.current.has(info.scope)){setExpired(true);return;}
  const next={initialInfo:info,tag:info.sessionTag,scope:info.scope,verified:true,restoreVersion:0,suspended:false};
  current.current=next;
  setExpired(false);setRevokeUnknown(false);setSession(next);
 }
 async function endAccess(all:boolean){
  if(!session||current.current!==session||logoutInFlight.current)return;
  const {tag:originatingTag,scope:originatingScope}=session;
  if(!originatingTag){setLogoutError('Не удалось проверить текущий сеанс. Обнови страницу и повтори.');return;}
  const operation=all?{operationId:crypto.randomUUID(),sessionTag:originatingTag}:undefined;
  const url=all?'/auth/revoke-all':'/auth/logout';
  logoutInFlight.current=true;setLogoutPending(true);setLogoutError('');setRevokeUnknown(false);
  try{
   // Only the full revoke is safe to retry after an ambiguous failure, and
   // only with the same operation ID and initiating session tag.
   for(let attempt=0;attempt<(all?2:1);attempt++){
    try{
     const result=await api<{revokedScope?:string}|undefined>(url,'POST',operation,AbortSignal.timeout(10_000));
     const revokedScope=result?.revokedScope;
     if(all&&typeof revokedScope==='string'&&tagFormat.test(revokedScope)&&revokedScope===originatingScope){confirmedLogout(originatingTag,revokedScope);return;}
     if(!all&&result===undefined){confirmedLogout(originatingTag);return;}
     break;
    }catch(error){
     if(error instanceof ApiError&&error.status<500)break;
    }
   }
   try{
    const readback=await api<Info>('/info','GET',undefined,AbortSignal.timeout(10_000));
    if(originatingScope&&tagFormat.test(readback.scope)&&readback.scope!==originatingScope){
     // A valid session in another generation proves the old generation was
     // retired, not that our POST returned a receipt. Preserve the fresh login.
     if(all)setRevokeUnknown(true);
     confirmedLogout(originatingTag,originatingScope);
     if(all&&current.current)setLogoutError('Прежние сеансы завершены. Подтверждение отключения устройств не получено.');
     return;
    }
   }catch(error){
    if(unauthorized(error)){
     // A 401 is sufficient to hide private data, but cannot prove that all
     // subscriptions were revoked rather than just this session expiring.
     if(all)setRevokeUnknown(true);
     confirmedLogout(originatingTag);return;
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
