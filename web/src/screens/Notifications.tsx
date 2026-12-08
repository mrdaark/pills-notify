import {useEffect,useState} from 'react';
import {api,message,useQuery,type Info} from '../api.js';
const supported='serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window&&window.isSecureContext;
function keyBytes(key:string){const s=key.replace(/-/g,'+').replace(/_/g,'/');const str=atob(s.padEnd(Math.ceil(s.length/4)*4,'='));return Uint8Array.from(str,c=>c.charCodeAt(0));}
async function worker(){
 const reg=await navigator.serviceWorker.getRegistration('/');
 if(reg?.active)return reg;
 throw new Error('Service Worker не готов. Обнови приложение и повтори.');
}
export function Notifications({info}:{info:Info}){
 const [sub,setSub]=useState<PushSubscription|null>(null),[enabled,setEnabled]=useState(false),[permission,setPermission]=useState<NotificationPermission>(supported?Notification.permission:'denied');
 const diagnostics=useQuery<{workerLastSeen:string|null;lastSuccessfulPush:string|null;pendingJobs:number;failedJobs24h:number;missedJobs24h:number;activeSubscriptions:number}>('/push/diagnostics',true);
 const [pending,setPending]=useState(false),[error,setError]=useState(''),[feedback,setFeedback]=useState('');
 useEffect(()=>{
  if(!supported)return;
  let ignore=false;
  const refresh=async()=>{
   try {
    const r=await navigator.serviceWorker.getRegistration('/');
    const s=await r?.pushManager.getSubscription()??null;
    const state=s?await api<{enabled:boolean}>('/push/status','POST',{endpoint:s.endpoint}):{enabled:false};
    if(!ignore){setSub(s);setEnabled(state.enabled);setPermission(Notification.permission);}
   }catch(e){if(!ignore)setError(message(e));}
  };
  void refresh();window.addEventListener('focus',refresh);
  return ()=>{ignore=true;window.removeEventListener('focus',refresh);};
 },[]);
 async function run(action:'enable'|'disable'|'test'){
  setPending(true);setError('');setFeedback('');
  try{
   if(action==='enable'){
    const perm=await Notification.requestPermission();setPermission(perm);
    if(perm!=='granted')throw new Error('Разрешение не выдано. Проверь настройки уведомлений Chrome и Android.');
    const reg=await worker();let current=await reg.pushManager.getSubscription();
    if(current&&!enabled){
     await api('/push/subscriptions','DELETE',{endpoint:current.endpoint});
     await current.unsubscribe();current=null;
    }
    const next=current??await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:keyBytes(info.publicKey)});
    setSub(next);
    await api('/push/subscriptions','POST',next.toJSON());setEnabled(true);setFeedback('Уведомления подключены для этого устройства.');
   }else if(sub){
    if(action==='disable'){
     await api('/push/subscriptions','DELETE',{endpoint:sub.endpoint});setEnabled(false);
     await sub.unsubscribe();setSub(null);setFeedback('Уведомления отключены для этого устройства.');
    }else{
     await api('/push/test','POST',{endpoint:sub.endpoint});setFeedback('Сервис доставки принял тестовый пуш. Проверь, появился ли он на устройстве.');
    }
   }
  }catch(e){setError(message(e));}finally{setPending(false);}
 }
 return <><section className="title"><div><p className="kicker">Настройка</p><h1>Уведомления</h1><p className="muted">Для этого браузера и устройства.</p></div></section>
  <section className="panel stack"><h2>{enabled?'Подключены':'Не подключены'}</h2>
   {!supported?<p>Web Push недоступен. Открой приложение в Chrome на Android по HTTPS.</p>:<>
    {!info.publicKey&&<p className="notice">Сервер Web Push пока не настроен.</p>}
    {permission==='denied'&&<p className="notice">Уведомления запрещены. Проверь разрешения сайта и приложения в Android.</p>}
    <div className="actions">{enabled?<><button className="primary" disabled={pending||!info.publicKey} onClick={()=>void run('test')}>Тестовый пуш</button><button disabled={pending} onClick={()=>void run('disable')}>Отключить</button></>:<button className="primary" disabled={pending||!info.publicKey||permission==='denied'} onClick={()=>void run('enable')}>Включить уведомления</button>}</div>
   </>}
   {error&&<p role="alert" className="notice error">{error}</p>}{feedback&&<p role="status" className="notice">{feedback}</p>}
   <p className="muted">Названия препаратов и дозы не показываются в уведомлении. Доставка зависит от интернета, настроек браузера и Android.</p>
   <p className="muted">Для установки открой меню Chrome и выбери «Установить приложение» или «Добавить на главный экран».</p>
  </section>
  <section className="panel stack" aria-label="Диагностика доставки">
   <h2>Диагностика доставки</h2>
   {diagnostics.error&&<p role="alert" className="notice error">Диагностика не обновилась. <button onClick={diagnostics.reload}>Повторить</button></p>}
   {diagnostics.data&&<>
    <p>Последняя проверка воркера: {diagnostics.data.workerLastSeen?new Date(diagnostics.data.workerLastSeen).toLocaleString('ru-RU'):'нет данных'}</p>
    <p>Последний запланированный пуш, принятый сервисом доставки: {diagnostics.data.lastSuccessfulPush?new Date(diagnostics.data.lastSuccessfulPush).toLocaleString('ru-RU'):'нет данных'}</p>
    <p>В очереди: {diagnostics.data.pendingJobs} · Ошибок очереди за 24 ч: {diagnostics.data.failedJobs24h} · Пропущено за 24 ч вне очереди: {diagnostics.data.missedJobs24h} · Подписок на сервере: {diagnostics.data.activeSubscriptions}</p>
    <p className="muted small">Принятие сервисом не подтверждает показ уведомления на телефоне.</p>
   </>}
  </section></>;
}
