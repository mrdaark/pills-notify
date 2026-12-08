import {createHash} from 'node:crypto';
import {checkedSpec,ScheduleError,type Spec} from '../schedule.js';

const clean=(s:string)=>s.replace(/\*\*/g,'').trim();
function section(raw:string,n:number){
 const sections=raw.split(/^## /mu);
 return sections.find(s=>s.startsWith(n+'. '))??'';
}
function table(raw:string):string[][] {
 return raw.split(/\r?\n/u).filter(l=>/^\|.*\|\s*$/u.test(l)).slice(2).map(l=>l.trim().slice(1,-1).split('|').map(clean));
}
export function parseDraft(raw:string):{rows:number;entries:{source:string;spec:Spec}[]} {
 const slots=table(section(raw,1)), courses=table(section(raw,2));
 if(!slots.length||!courses.length)throw new ScheduleError('В Markdown не найдены обе таблицы.');
 const rows=new Map<string,Spec['slots']>();
 for(const row of slots){
  const [time,name,dose,...other]=row;
  if(!name||!dose||other.length||!/^\d{2}:\d{2}$/u.test(time))throw new ScheduleError('Нераспознанная строка ежедневного графика.');
  const list=rows.get(name)??[];
  const phase=/,\s*только первые (\d+) (?:день|дня|дней)/iu.exec(dose);
  const spec={id:`slot-${list.length+1}`,time,dose:phase?dose.replace(phase[0],''):dose,...(phase?{throughDay:Number(phase[1])}:{})};
  const parity=/^([^,;]+?) по чётным числам,\s*([^,;.]+?) по нечётным(?: числам)?(?=$|[,;.])/iu.exec(spec.dose);
  list.push(parity?{...spec,dose:spec.dose.replace(parity[0],()=>`${parity[1]} по чётному числу`),oddDose:spec.dose.replace(parity[0],()=>`${parity[2]} по нечётному числу`)}:spec);
  rows.set(name,list);
 }
 const warnings=[...section(raw,6).matchAll(/^- \[ \] \*\*(.+?):\*\*\s*(.+)$/gmu)].map(m=>[m[1],m[2]]);
 const seen=new Set<string>(), matched=new Set<string>();
 const entries=courses.map(([name,course,_count,...other])=>{
  if(!name||!course||other.length||seen.has(name))throw new ScheduleError('Неверная или повторная строка таблицы курсов.');
  seen.add(name);
  const timedName=rows.has(name)?name:[...rows.keys()].find(n=>name.startsWith(n+' ')&&/^\d+ (?:мг|МЕ)$/u.test(name.slice(n.length+1)));
  if(timedName) matched.add(timedName);
  let times=(timedName?rows.get(timedName):undefined)??[];
  const note=warnings.filter(([names])=>names.split(' и ').some(n=>n===name||name.startsWith(n+' ')||name.endsWith(' '+n))).map(([,warning])=>warning);
  let length:Spec['length']; let gated=false;
  const days=/^(\d+) (?:день|дня|дней)$/u.exec(course);
  const months=/^(\d+) (?:месяц|месяца|месяцев)$/u.exec(course);
  if(days) length={kind:'days',count:Number(days[1])};
  else if(months) length={kind:'months',count:Number(months[1])};
  else if(course==='3 месяца, по 21 дню в месяц'){
   const instructions=[...section(raw,5).matchAll(/^\*\*(.+?):\*\*[ \t]*([^,\r\n]+),/gmu)].filter(m=>clean(m[1])===name);
   if(times.length||instructions.length!==1)throw new ScheduleError('Нужно однозначное описание отложенного курса в разделе 5 и без строк в ежедневном графике.');
   length={kind:'cycles',starts:['','','']}; times=[{id:'slot-1',time:'',dose:instructions[0][2].trim()}];
   note.unshift('Отложенный курс: подтверди условия начала по исходному назначению и задай три даты начала циклов.');gated=true;
  } else throw new ScheduleError('Не удалось однозначно определить длительность курса.');
  if(!times.length)throw new ScheduleError('У курса не найдено расписание.');
  const doseRequires=times.some(x=>/только после.{0,25}(уточн|подтвержд)|уточнить доз/iu.test(x.dose));
  const spec=checkedSpec({name,length,slots:times,approvalRequired:gated||doseRequires,approved:false,injection:times.some(x=>/внутримышечно/iu.test(x.dose)),note:note.join('\n')},false);
  if(spec.injection)spec.note=['Инъекции выполняет медицинский работник.',spec.note].filter(Boolean).join('\n');
  return {source:'md:'+createHash('sha256').update(name).digest('hex'),spec};
 });
 if([...rows.keys()].some(n=>!matched.has(n)))throw new ScheduleError('В ежедневном графике есть препарат без строки в таблице курсов.');
 return {rows:slots.length,entries};
}
