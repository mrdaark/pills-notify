import {useEffect,useState} from 'react';
import type {Course,Event,Revision} from '../../src/server/store.js';
export type {Course,Event,Revision};
export type {Spec} from '../../src/schedule.js';
export type Info={today:string;zone:string;publicKey:string};
export type Preview={effectiveDate:string;lastDate:string|null;before:Event[];after:Event[];alreadySent:boolean;replacesFuture:boolean;previewToken:string};
export const message=(e:unknown)=>e instanceof Error?e.message:'Не удалось выполнить действие.';
export const fmt=(d:string)=>new Intl.DateTimeFormat('ru-RU',{dateStyle:'long',timeZone:'UTC'}).format(new Date(`${d}T12:00:00Z`));
export async function api<T>(url:string,method='GET',body?:unknown,signal?:AbortSignal):Promise<T>{
 const r=await fetch('/api'+url,{method,signal,credentials:'same-origin',cache:'no-store',...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
 if(!r.ok){const p=await r.json().catch(()=>({})); throw new Error(p.error||`Сервер ответил ${r.status}.`);}
 return r.json() as Promise<T>;
}
export function useQuery<T>(path:string){
 const [step,refresh]=useState(0);
 const [data,setData]=useState<{path:string;value:T}|null>(null);
 const [error,setError]=useState('');
 const [loading,setLoading]=useState(true);
 useEffect(()=>{
  const abort=new AbortController();setError('');setLoading(true);
  void api<T>(path,'GET',undefined,abort.signal).then(value=>{if(!abort.signal.aborted)setData({path,value});})
   .catch(e=>{if(!abort.signal.aborted)setError(message(e));}).finally(()=>{if(!abort.signal.aborted)setLoading(false);});
  return ()=>abort.abort();
 },[path,step]);
 return {data:data?.path===path?data.value:null,error,loading,reload:()=>refresh(n=>n+1)};
}
