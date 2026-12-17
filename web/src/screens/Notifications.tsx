import {useCallback,useEffect,useRef,useState} from 'react';
import {message,useQuery,useSessionApi,type Info} from '../api.js';
const supported='serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window&&window.isSecureContext;
function keyBytes(key:string){const s=key.replace(/-/g,'+').replace(/_/g,'/');const str=atob(s.padEnd(Math.ceil(s.length/4)*4,'='));return Uint8Array.from(str,c=>c.charCodeAt(0));}
async function worker(){
 const reg=await navigator.serviceWorker.getRegistration('/');
 if(reg?.active)return reg;
 throw new Error('Service Worker не готов. Обнови приложение и повтори.');
}
type Device={id:string;name:string;detailed:boolean;createdAt:string};
export function Notifications({info,onRevokeAll}:{info:Info;onRevokeAll:()=>Promise<void>}){
 const api=useSessionApi();
 const [sub,setSub]=useState<PushSubscription|null>(null),[enabled,setEnabled]=useState(false),[detailed,setDetailed]=useState<boolean|null>(false),[permission,setPermission]=useState<NotificationPermission>(supported?Notification.permission:'denied');
 const devices=useQuery<Device[]>('/push/devices',true);
 const [currentDevice,setCurrentDevice]=useState<string|undefined>();
 const missingFromList=enabled&&Boolean(currentDevice&&devices.data&&!devices.data.some(d=>d.id===currentDevice));
 const diagnostics=useQuery<{workerLastSeen:string|null;lastSuccessfulPush:string|null;pendingJobs:number;failedJobs24h:number;missedJobs24h:number;activeSubscriptions:number}>('/push/diagnostics',true);
 const [pending,setPending]=useState(false),[error,setError]=useState(''),[feedback,setFeedback]=useState(''),[statusError,setStatusError]=useState('');
 const statusVersion=useRef(0), saving=useRef(false);
 function startAction(){
  if(saving.current)return false;
  saving.current=true;++statusVersion.current;
  setPending(true);setError('');setFeedback('');setStatusError('');
  return true;
 }
 function finishAction(){saving.current=false;setPending(false);}
 const refresh=useCallback(async (afterSave?:{subscription:PushSubscription;requested:boolean})=>{
  if(saving.current)return;
  const version=++statusVersion.current;
  try {
   let s=afterSave?.subscription??null;
   if(!s){
    const registration=await navigator.serviceWorker.getRegistration('/');
    s=await registration?.pushManager.getSubscription()??null;
   }
   const state=s?await api<{enabled:boolean;detailed:boolean;deviceId?:string}>('/push/status','POST',{endpoint:s.endpoint}):{enabled:false,detailed:false,deviceId:undefined};
   if(version!==statusVersion.current)return;
   setCurrentDevice(state.deviceId);
   setSub(s);setEnabled(state.enabled);setDetailed(state.detailed);setPermission(Notification.permission);
   setStatusError(afterSave&&(!state.enabled||state.detailed!==afterSave.requested)?'Сервер не подтвердил изменение настройки приватности.':'');
  }catch(e){if(version===statusVersion.current)setStatusError(message(e));}
 },[api]);
 useEffect(()=>{
  if(!supported)return;
  const sync=()=>void refresh();
  sync();window.addEventListener('focus',sync);window.addEventListener('online',sync);
  return ()=>{++statusVersion.current;window.removeEventListener('focus',sync);window.removeEventListener('online',sync);};
 },[refresh]);
 useEffect(()=>{
  // A fresh device list can contradict the local PushManager subscription after
  // remote removal. Confirm with the status endpoint before offering actions.
  if(supported&&missingFromList&&!devices.loading&&!devices.error&&!pending)void refresh();
 },[missingFromList,devices.updatedAt,devices.loading,devices.error,pending,refresh]);
 async function changeDetails(value:boolean){
  if(!sub||!enabled||detailed===null||!startAction())return;
  const version=statusVersion.current;
  try {
   const saved=await api<{detailed:boolean}>('/push/subscriptions','POST',{...sub.toJSON(),detailed:value});
   setDetailed(saved.detailed);devices.reload();
   return;
  }catch{
   if(version!==statusVersion.current)return;
   // The server might have committed before the response was lost.
   setDetailed(null);
  }finally{finishAction();}
  void refresh({subscription:sub,requested:value});
 }
 async function run(action:'enable'|'disable'|'test'){
  if(!startAction())return;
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
    const state=await api<{deviceId:string}>('/push/subscriptions','POST',next.toJSON());
    setCurrentDevice(state.deviceId);devices.reload();diagnostics.reload();
    setEnabled(true);setDetailed(false);setFeedback('Уведомления подключены для этого устройства.');
   }else if(sub){
    if(action==='disable'){
     await api('/push/subscriptions','DELETE',{endpoint:sub.endpoint});setEnabled(false);
    setCurrentDevice(undefined);devices.reload();diagnostics.reload();
     await sub.unsubscribe();setSub(null);setDetailed(false);setFeedback('Уведомления отключены для этого устройства.');
    }else{
     await api('/push/test','POST',{endpoint:sub.endpoint});setFeedback('Сервис доставки принял тестовый пуш. Проверь, появился ли он на устройстве.');
    }
   }
  }catch(e){setError(message(e));}finally{finishAction();}
 }
 async function disconnect(device:Device){
  if(!window.confirm('Отключить уведомления на этом устройстве? Сеанс входа не завершится.')||!startAction())return;
  try{
   await api(`/push/devices/${device.id}`,'DELETE',undefined,AbortSignal.timeout(10_000));
   if(device.id===currentDevice){setCurrentDevice(undefined);setEnabled(false);setDetailed(false);}
   setFeedback('Устройство отключено от уведомлений.');
  }catch{setError('Не удалось подтвердить отключение. Проверь список устройств.');}
  finally{finishAction();devices.reload();diagnostics.reload();void refresh();}
 }
 async function revokeAll(){
  if(!window.confirm('Завершить все сеансы, включая этот, и отключить уведомления на всех устройствах? Курсы и история сохранятся.')||!startAction())return;
  try{await onRevokeAll();}finally{finishAction();}
 }
 return <><section className="title"><div><p className="kicker">Настройка</p><h1>Уведомления</h1><p className="muted">Для этого браузера и устройства.</p></div></section>
  <section className="panel stack"><h2>{missingFromList?'Статус подписки уточняется':enabled?'Подключены':'Не подключены'}</h2>
   {!supported?<p>Web Push недоступен. Открой приложение в Chrome на Android по HTTPS.</p>:<>
    {!info.publicKey&&<p className="notice">Сервер Web Push пока не настроен.</p>}
    {permission==='denied'&&<p className="notice">Уведомления запрещены. Проверь разрешения сайта и приложения в Android.</p>}
    <div className="actions">{missingFromList?<button disabled={pending||devices.offline} onClick={()=>void refresh()}>Проверить подписку</button>:enabled?<><button className="primary" disabled={pending||!info.publicKey} onClick={()=>void run('test')}>Тестовый пуш</button><button disabled={pending} onClick={()=>void run('disable')}>Отключить</button></>:<button className="primary" disabled={pending||!info.publicKey||permission==='denied'} onClick={()=>void run('enable')}>Включить уведомления</button>}</div>
   </>}
   {error&&<p role="alert" className="notice error">{error}</p>}{feedback&&<p role="status" className="notice">{feedback}</p>}
   {statusError&&(missingFromList||detailed!==null)&&<p role="alert" className="notice error">{statusError}</p>}
   {enabled&&!missingFromList&&<label className="check"><input type="checkbox" checked={detailed===true} ref={input=>{if(input)input.indeterminate=detailed===null;}} disabled={pending||detailed===null||!sub||!info.publicKey} aria-describedby={detailed===null?'push-privacy-unknown':undefined} onChange={e=>void changeDetails(e.target.checked)}/> Показывать название и дозу</label>}
   {enabled&&!missingFromList&&detailed===null&&<div className="notice"><p id="push-privacy-unknown" role="status">Не удалось подтвердить настройку приватности.</p><button disabled={pending} onClick={()=>void refresh()}>Проверить настройку</button></div>}
   <p className="muted">Подробные уведомления показывают название и дозу на экране блокировки. Для коротких инструкций доступна кнопка «Принял», для длинных нужно открыть расписание. Без этой настройки текст остаётся нейтральным.</p>
   <p className="muted small">Доставка и отображение кнопки зависят от браузера, сети и настроек Android.</p>
   <p className="muted">Для установки открой меню Chrome и выбери «Установить приложение» или «Добавить на главный экран».</p>
  </section>
  <section className="panel stack" aria-labelledby="push-devices-title">
   <h2 id="push-devices-title">Подключённые устройства</h2>
   <p className="muted">Здесь только устройства с уведомлениями, не список сеансов входа.</p>
   {devices.error&&<p role="alert" className="notice error">Список устройств не обновился. <button onClick={devices.reload}>Повторить</button></p>}
   {devices.data?.length===0&&<p>Нет подключённых устройств.</p>}
   {Boolean(devices.data?.length)&&<ul className="stack">
    {devices.data?.map(device=><li key={device.id}>
     <p><strong>{device.name}</strong>{device.id===currentDevice?' · это устройство':''}</p>
     <p className="muted small">{device.detailed?'Подробные':'Нейтральные'} · подключено {new Date(device.createdAt).toLocaleString('ru-RU')}</p>
     <button type="button" disabled={pending||devices.offline||Boolean(devices.error)} onClick={()=>void disconnect(device)}>Отключить</button>
    </li>)}
   </ul>}
   <button type="button" disabled={pending||devices.offline} onClick={()=>void revokeAll()}>Завершить все сеансы и отключить все устройства</button>
   <p className="muted small">Уже отправленные уведомления нельзя отозвать. Если устройство потеряно и пароль мог стать известен, смени пароль.</p>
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
