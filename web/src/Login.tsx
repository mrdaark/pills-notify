import {useEffect,useRef,useState,type FormEvent} from 'react';
import {api,ApiError,type Info} from './api.js';

export function Login({expired,blocked,revokeUnknown,onLogin}:{expired:boolean;blocked:boolean;revokeUnknown:boolean;onLogin:(info:Info)=>void}){
 const [pending,setPending]=useState(false),[error,setError]=useState('');
 const busy=useRef(false),heading=useRef<HTMLHeadingElement>(null),password=useRef<HTMLInputElement>(null);
 useEffect(()=>{heading.current?.focus();},[]);
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(busy.current||blocked)return;
  const fields=new FormData(event.currentTarget);
  busy.current=true;setPending(true);setError('');
  try{
   const info=await api<Info>('/auth/login','POST',{
    username:fields.get('username'),password:fields.get('password'),remember:fields.has('remember'),
   },AbortSignal.timeout(15_000));
   onLogin(info);
  }catch(e){
   if(password.current)password.current.value='';
   setError(e instanceof ApiError&&e.status===401?'Неверное имя пользователя или пароль.':
    e instanceof ApiError&&e.status===429?'Слишком много попыток входа. Подожди несколько минут и попробуй снова.':
    'Не удалось войти. Проверь подключение и попробуй снова.');
  }finally{busy.current=false;setPending(false);}
 }
 return <main className="login" id="main"><section className="panel stack" aria-labelledby="login-title">
  <h1 id="login-title" ref={heading} tabIndex={-1}>Вход</h1>
  {expired&&<p role="status" className="notice">Сеанс завершён. Войди снова, чтобы открыть приложение.</p>}
  {revokeUnknown&&<p role="alert" className="notice error">Сеанс завершён. Не удалось подтвердить отключение всех устройств. После входа проверь список устройств.</p>}
  <form method="post" className="stack" onSubmit={submit}>
   <label>Имя пользователя<input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required readOnly={pending||blocked}/></label>
   <label>Пароль<input ref={password} name="password" type="password" autoComplete="current-password" required readOnly={pending||blocked}/></label>
   <label className="check remember"><input name="remember" type="checkbox" defaultChecked disabled={pending||blocked} aria-describedby="remember-help"/> Запомнить меня на 30 дней</label>
   <p className="muted small" id="remember-help">Отметь только на личном устройстве.</p>
   {error&&<p className="notice error" role="alert">{error}</p>}
   <button className="primary" type="submit" disabled={pending||blocked}>{pending?'Вход…':'Войти'}</button>
  </form>
 </section></main>;
}
