import {useCallback,useEffect,useRef,useState} from 'react';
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
export function useQuery<T>(path: string, live = false) {
  const [step, next] = useState(0);
  const [result, setResult] = useState<{ path: string; value: T; updatedAt: number } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(() => !navigator.onLine);
  const inflight = useRef<AbortController | null>(null);
  const reload = useCallback(() => {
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
      setError('Сервер не ответил вовремя.');
      setLoading(false);
    }, 45_000);
    setError('');
    setLoading(true);
    void api<T>(path, 'GET', undefined, abort.signal)
      .then(value => {
        if (!abort.signal.aborted) setResult({ path, value, updatedAt: Date.now() });
      })
      .catch(e => {
        if (!abort.signal.aborted) setError(message(e));
      })
      .finally(() => {
        window.clearTimeout(timeout);
        if (inflight.current === abort) {
          inflight.current = null;
          setLoading(false);
        }
      });
    return () => {
      window.clearTimeout(timeout);
      if (inflight.current === abort) inflight.current = null;
      abort.abort();
    };
  }, [path, step]);

  useEffect(() => {
    if (!live) return;
    function refreshVisible() {
      if (document.visibilityState === 'visible' && navigator.onLine && !inflight.current) reload();
    }
    function networkChanged() {
      setOffline(!navigator.onLine);
      if (document.visibilityState === 'visible' && navigator.onLine) reload();
    }
    window.addEventListener('focus', refreshVisible);
    window.addEventListener('online', networkChanged);
    window.addEventListener('offline', networkChanged);
    document.addEventListener('visibilitychange', refreshVisible);
    const interval = window.setInterval(refreshVisible, 30_000);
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
