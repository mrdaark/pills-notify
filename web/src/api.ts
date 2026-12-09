import {createContext,useCallback,useContext,useEffect,useRef,useState} from 'react';
import type {Course,DayCard,Event,Revision} from '../../src/server/store.js';
export type {Course,DayCard,Event,Revision};
export type {Spec} from '../../src/schedule.js';
export type Info={today:string;zone:string;publicKey:string};
export type Preview={effectiveDate:string;lastDate:string|null;before:Event[];after:Event[];alreadySent:boolean;replacesFuture:boolean;previewToken:string};
export const message=(e:unknown)=>e instanceof Error?e.message:'Не удалось выполнить действие.';
export const fmt=(d:string)=>new Intl.DateTimeFormat('ru-RU',{dateStyle:'long',timeZone:'UTC'}).format(new Date(`${d}T12:00:00Z`));
export class ApiError extends Error{
 constructor(readonly status:number,text:string){super(text);}
}
export async function api<T>(url:string,method='GET',body?:unknown,signal?:AbortSignal):Promise<T>{
 const r=await fetch('/api'+url,{method,signal,mode:'same-origin',credentials:'same-origin',cache:'no-store',redirect:'error',...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
 if(!r.ok){const p=await r.json().catch(()=>null);throw new ApiError(r.status,typeof p?.error==='string'?p.error:`Сервер ответил ${r.status}.`);}
 if(r.status===204)return undefined as T;
 return r.json() as Promise<T>;
}
export const SessionApi=createContext<typeof api|null>(null);
export function useSessionApi(){
 const request=useContext(SessionApi);
 if(!request)throw new Error('Protected API requires a session scope.');
 return request;
}
export function useQuery<T>(path: string, live = false) {
  const request = useSessionApi();
  const [step, next] = useState(0);
  const [result, setResult] = useState<{ path: string; value: T; updatedAt: number } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(() => !navigator.onLine);
  const inflight = useRef<AbortController | null>(null);
  const refreshPending = useRef(false);
  const reload = useCallback(() => {
    refreshPending.current = false;
    setLoading(true);
    next(n => n + 1);
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    inflight.current = abort;
    const timeout = window.setTimeout(() => {
      if (inflight.current !== abort) return;
      inflight.current = null;
      abort.abort();
      if (refreshPending.current) reload();
      else {
        setError('Сервер не ответил вовремя.');
        setLoading(false);
      }
    }, 45_000);
    setError('');
    setLoading(true);
    void request<T>(path, 'GET', undefined, abort.signal)
      .then(value => {
        if (!abort.signal.aborted && !refreshPending.current) setResult({ path, value, updatedAt: Date.now() });
      })
      .catch(e => {
        if (!abort.signal.aborted && !refreshPending.current) setError(message(e));
      })
      .finally(() => {
        window.clearTimeout(timeout);
        if (inflight.current === abort) {
          inflight.current = null;
          if (refreshPending.current) reload();
          else setLoading(false);
        }
      });
    return () => {
      window.clearTimeout(timeout);
      if (inflight.current === abort) inflight.current = null;
      refreshPending.current = false;
      abort.abort();
    };
  }, [path, step, reload, request]);

  useEffect(() => {
    if (!live) return;
    const visibleAndOnline = () => document.visibilityState === 'visible' && navigator.onLine;
    function refreshVisible() {
      if (!visibleAndOnline()) return;
      if (inflight.current) refreshPending.current = true;
      else reload();
    }
    function networkChanged() {
      setOffline(!navigator.onLine);
      refreshVisible();
    }
    window.addEventListener('focus', refreshVisible);
    window.addEventListener('online', networkChanged);
    window.addEventListener('offline', networkChanged);
    document.addEventListener('visibilitychange', refreshVisible);
    // A scheduled tick is not a newer user observation. Slow responses can still complete.
    const interval = window.setInterval(() => {
      if (visibleAndOnline() && !inflight.current) reload();
    }, 30_000);
    return () => {
      window.removeEventListener('focus', refreshVisible);
      window.removeEventListener('online', networkChanged);
      window.removeEventListener('offline', networkChanged);
      document.removeEventListener('visibilitychange', refreshVisible);
      window.clearInterval(interval);
    };
  }, [live, reload]);

  const data = result?.path === path ? result : null;
  return { data: data?.value ?? null, updatedAt: data?.updatedAt ?? null, error, loading, offline, reload };
}
