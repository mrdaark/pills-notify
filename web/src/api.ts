import {createContext,useCallback,useContext,useEffect,useRef,useState} from 'react';
import type {Course,DayCard,Event,Revision} from '../../src/server/store.js';
export type {Course,DayCard,Event,Revision};
export type {Spec} from '../../src/schedule.js';
export type Info={today:string;zone:string;publicKey:string;sessionTag:string;scope:string;replacedTag?:string};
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
  const [needsSync, setNeedsSync] = useState(true);
  const [offline, setOffline] = useState(() => !navigator.onLine);
  const networkEpoch = useRef(0);
  const inflight = useRef<{ controller: AbortController; epoch: number } | null>(null);
  const refreshPending = useRef(false);
  const refresh = useCallback(() => {
    // An explicit refresh can supersede an in-flight read after a write.
    inflight.current?.controller.abort();
    inflight.current = null;
    refreshPending.current = false;
    setLoading(true);
    next(n => n + 1);
  }, []);
  const reload = useCallback(() => {
    setNeedsSync(true);
    refresh();
  }, [refresh]);

  useEffect(() => {
    const controller = new AbortController();
    const read = { controller, epoch: networkEpoch.current };
    inflight.current = read;
    const obsolete = () => read.epoch !== networkEpoch.current;
    const timeout = window.setTimeout(() => {
      if (inflight.current !== read) return;
      inflight.current = null;
      controller.abort();
      if (refreshPending.current) refresh();
      else {
        if (!obsolete()) {
          setNeedsSync(true);
          setError('Сервер не ответил вовремя.');
        }
        setLoading(false);
      }
    }, 45_000);
    setError('');
    setLoading(true);
    void request<T>(path, 'GET', undefined, controller.signal)
      .then(value => {
        if (controller.signal.aborted || refreshPending.current || obsolete()) return;
        setResult({ path, value, updatedAt: Date.now() });
        if (navigator.onLine) setNeedsSync(false);
      })
      .catch(e => {
        if (controller.signal.aborted || refreshPending.current || obsolete()) return;
        setNeedsSync(true);
        setError(message(e));
      })
      .finally(() => {
        window.clearTimeout(timeout);
        if (inflight.current === read) {
          inflight.current = null;
          if (refreshPending.current) refresh();
          else setLoading(false);
        }
      });
    return () => {
      window.clearTimeout(timeout);
      if (inflight.current === read) inflight.current = null;
      refreshPending.current = false;
      controller.abort();
    };
  }, [path, step, refresh, request]);

  useEffect(() => {
    if (!live) return;
    const visibleAndOnline = () => document.visibilityState === 'visible' && navigator.onLine;
    function refreshVisible() {
      if (!visibleAndOnline()) return;
      // Foreground observations require a fresh read before enabling actions.
      setNeedsSync(true);
      if (inflight.current?.epoch === networkEpoch.current) {
        // A newer foreground observation supersedes the older snapshot.
        refreshPending.current = true;
      } else refresh();
    }
    function networkChanged() {
      // A response from before a connection change does not certify fresh data.
      networkEpoch.current++;
      refreshPending.current = false;
      setOffline(!navigator.onLine);
      setNeedsSync(true);
      refreshVisible();
    }
    window.addEventListener('focus', refreshVisible);
    window.addEventListener('online', networkChanged);
    window.addEventListener('offline', networkChanged);
    document.addEventListener('visibilitychange', refreshVisible);
    // A scheduled tick is not a newer user observation. Slow responses can still complete.
    const interval = window.setInterval(() => {
      if (visibleAndOnline() && !inflight.current) refresh();
    }, 30_000);
    return () => {
      window.removeEventListener('focus', refreshVisible);
      window.removeEventListener('online', networkChanged);
      window.removeEventListener('offline', networkChanged);
      document.removeEventListener('visibilitychange', refreshVisible);
      window.clearInterval(interval);
    };
  }, [live, refresh]);

  const data = result?.path === path ? result : null;
  return { data: data?.value ?? null, updatedAt: data?.updatedAt ?? null, error, loading, needsSync: !data || needsSync, offline, reload };
}
