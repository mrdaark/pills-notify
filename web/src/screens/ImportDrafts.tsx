import {useEffect,useRef,useState,type FormEvent} from 'react';
import {message,useSessionApi} from '../api.js';
import {Icon} from '../Icons.js';

const limit=64*1024;
const example=`## 1. График
| Время | Препарат | Доза |
|---|---|---|
| 08:00 | Пример | Текст назначения |

## 2. Курсы
| Препарат | Курс | Количество |
|---|---|---|
| Пример | 10 дней | — |`;
type Preview={courses:{name:string;existing:boolean;requiresClarification:boolean}[];dailyRows:number};
type Checked={markdown:string;preview:Preview};
export type ImportResult={newDrafts:number;skipped:number};

export function ImportDrafts({close,saved}:{close:()=>void;saved:(result:ImportResult)=>void}){
 const api=useSessionApi();
 const ref=useRef<HTMLDialogElement>(null);
 const running=useRef(false);
 const [file,setFile]=useState<File|null>(null),[checked,setChecked]=useState<Checked|null>(null);
 const [error,setError]=useState(''),[busy,setBusy]=useState<'check'|'save'|null>(null);
 useEffect(()=>{
  const dialog=ref.current;
  if(!dialog)return;
  dialog.showModal();return ()=>dialog.close();
 },[]);
 function select(next:File|null){
  setChecked(null);setError('');setFile(null);
  if(!next)return;
  if(!next.size){setError('Файл пуст.');return;}
  if(next.size>limit){setError('Файл больше 64 КБ. Раздели назначения на несколько файлов.');return;}
  setFile(next);
 }
 async function check(e:FormEvent){
  e.preventDefault();
  if(running.current||!file)return;
  running.current=true;setBusy('check');setError('');setChecked(null);
  try{
   const bytes=await file.arrayBuffer();
   let markdown:string;
   try{markdown=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
   catch{setError('Файл должен быть сохранён в кодировке UTF-8.');return;}
   const preview=await api<Preview>('/courses/import/preview','POST',{markdown},AbortSignal.timeout(15_000));
   setChecked({markdown,preview});
  }catch(err){setError(message(err));}
  finally{running.current=false;setBusy(null);}
 }
 async function save(){
  if(running.current||!checked||checked.preview.courses.every(c=>c.existing))return;
  running.current=true;setBusy('save');setError('');
  try{saved(await api<ImportResult>('/courses/import','POST',{markdown:checked.markdown},AbortSignal.timeout(15_000)));}
  catch(err){setError(`${message(err)} Если ответ потерялся, повтор импорта не создаст дубликаты.`);}
  finally{running.current=false;setBusy(null);}
 }
 const fresh=checked?.preview.courses.filter(c=>!c.existing).length??0;
 return <dialog ref={ref} className="preview-sheet import-sheet" aria-labelledby="import-title" aria-busy={!!busy} onCancel={e=>{e.preventDefault();if(!running.current)close();}}>
  <header><h2 id="import-title">Загрузить назначения</h2><button className="icon-button" type="button" aria-label="Закрыть импорт" title="Закрыть импорт" onClick={close} disabled={!!busy}><Icon name="skip"/></button></header>
  <div className="preview-content stack">
   <p>Выбери файл Markdown с таблицами графика и курсов. Импорт добавляет только черновики: расписание и уведомления не включатся автоматически.</p>
   <details className="import-example"><summary>Пример формата файла</summary><pre>{example}</pre></details>
   <form onSubmit={check} className="stack">
    <label>Файл Markdown<input type="file" accept=".md,.markdown,text/markdown,text/plain" disabled={!!busy} onChange={e=>select(e.currentTarget.files?.[0]??null)}/></label>
    <p className="muted small">UTF-8, до 64 КБ. Приложение сохранит черновики, а не исходный файл.</p>
    <button type="submit" disabled={!!busy||!file}>{busy==='check'?'Проверяем…':'Проверить файл'}</button>
   </form>
   {error&&<p role="alert" className="notice error">{error}</p>}
   {checked&&<section aria-labelledby="import-found" className="stack">
    <h3 id="import-found">Результат проверки файла</h3>
    <p role="status">Новых курсов: {fresh}. Уже импортировано: {checked.preview.courses.length-fresh}. Строк графика: {checked.preview.dailyRows}.</p>
    <ul className="preview import-results">{checked.preview.courses.map(c=><li key={c.name}>
     <strong>{c.name}</strong><p className="muted small">{c.existing?'Уже импортирован':c.requiresClarification?'Черновик — нужны уточнения':'Черновик — нужно сверить график'}</p>
    </li>)}</ul>
   </section>}
  </div>
  <div className="preview-controls"><button type="button" onClick={close} disabled={!!busy}>Отмена</button><button type="button" className="primary" disabled={!!busy||!fresh} onClick={()=>void save()}>{busy==='save'?'Добавляем…':'Добавить черновики'}</button></div>
 </dialog>;
}
