import { DateTime, IANAZone } from 'luxon';
import { z } from 'zod';

export const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s => {
  const d=DateTime.fromISO(s,{zone:'UTC'});
  return d.isValid && d.year>=1900 && d.year<=2200 && d.toISODate()===s;
},'Некорректная дата');
const time=z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const text=(max:number)=>z.string().trim().min(1).max(max);
const positive=z.number().int().min(1).max(1500);
const slot=z.object({id:z.string().regex(/^[A-Za-z0-9_-]{1,60}$/),time:time.or(z.literal('')),dose:z.string().trim().max(800), oddDose:text(800).optional(),fromDay:positive.optional(),throughDay:positive.optional(),phaseReviewRequired:z.literal(true).optional()});
const length=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('days'),count:positive}),
 z.object({kind:z.literal('months'),count:z.number().int().min(1).max(48)}),
 z.object({kind:z.literal('end'),date:date.or(z.literal(''))}),
 z.object({kind:z.literal('cycles'),starts:z.array(date.or(z.literal(''))).max(3)})
]);
const medicineForm=z.enum(['tablet','capsule','injection','suppository','unknown']);
export type MedicineForm=z.infer<typeof medicineForm>;
// Old schedule versions and mark snapshots carry only the injection flag.
export function withMedicineForm<T extends {form?:MedicineForm;injection?:boolean}>(value:T){
 const form=value.form??(value.injection?'injection':'unknown');
 return {...value,form,injection:form==='injection'};
}
export const specSchema=z.object({name:text(120),note:z.string().trim().max(3000).default(''),start:date.or(z.literal('')).default(''),length,slots:z.array(slot).max(16),approvalRequired:z.boolean().default(false),approved:z.boolean().default(false),form:medicineForm.optional(),injection:z.boolean().optional()}).transform(withMedicineForm);
export type Spec=z.infer<typeof specSchema>;
export type Occurrence={id:string;courseId:string;slotId:string;name:string;date:string;time:string;dose:string;at:number;form:MedicineForm;injection:boolean};
export class ScheduleError extends Error {}

const civil=(d:string)=>DateTime.fromISO(d,{zone:'UTC'});
export const plusDays=(d:string,n:number)=>civil(d).plus({days:n}).toISODate()!;
export const localDate=(at:number,zone:string)=>DateTime.fromMillis(at,{zone}).toISODate()!;
export const validZone=(zone:string)=>zone==='UTC'||IANAZone.isValidZone(zone);
export function localInstant(d:string,t:string,zone:string):number|null {
  const plain=`${d}T${t}`;
  const value=DateTime.fromISO(plain,{zone});
  if(!value.isValid || value.toFormat("yyyy-MM-dd'T'HH:mm")!==plain) return null;
  return Math.min(...value.getPossibleOffsets().map(x=>x.toMillis()));
}
export function startOfDay(d:string,zone:string):number {
  const value=DateTime.fromISO(d,{zone}).startOf('day');
  return Math.min(...value.getPossibleOffsets().map(x=>x.toMillis()));
}

export function checkedSpec(input:unknown,active:boolean):Spec {
  const parsed=specSchema.safeParse(input);
  if(!parsed.success) throw new ScheduleError('Проверь поля курса: '+parsed.error.issues.map(x=>x.path.join('.')||'курс').join(', '));
  const s=parsed.data;
  if(new Set(s.slots.map(x=>x.id)).size!==s.slots.length) throw new ScheduleError('Слоты курса должны иметь разные идентификаторы.');
  if(s.slots.some(x=>(x.fromDay??1)>(x.throughDay??1500))) throw new ScheduleError('Неверные границы фазы.');
  if(!active) return s;
  if(s.approvalRequired && !s.approved) throw new ScheduleError('Сначала подтверди уточнённую схему назначения.');
  if(s.slots.some(x=>x.phaseReviewRequired && x.fromDay===undefined && x.throughDay===undefined)) throw new ScheduleError('Укажи границы фазы для слотов с неоднозначным ограничением.');
 if(s.slots.length===0 || s.slots.some(x=>!x.time || !x.dose)) throw new ScheduleError('Укажи время и описание для каждого приёма.');
  if(s.length.kind==='cycles') {
    const starts = s.length.starts;
    if(starts.length!==3 || starts.some((x,i)=>!x || (i>0 && x<=plusDays(starts[i-1],20)))) throw new ScheduleError('Укажи три даты начала циклов без пересечения 21-дневных окон.');
    s.start=starts[0];
  } else {
    if(!s.start) throw new ScheduleError('Укажи фактическую дату начала курса.');
    if(s.length.kind==='end' && (!s.length.date || s.length.date<s.start)) throw new ScheduleError('Последняя дата приёма не может быть раньше начала.');
    if(s.length.kind==='months' && civil(s.start).plus({months:s.length.count}).year>2200) throw new ScheduleError('Граница курса выходит за диапазон календаря.');
  }
  const end=lastDay(s)!;
  if(!date.safeParse(end).success)throw new ScheduleError('Граница курса выходит за диапазон календаря.');
  const phaseLimit=s.length.kind==='cycles'?21:civil(end).diff(civil(s.start),'days').days+1;
  if(s.slots.some(x=>(x.fromDay??1)>phaseLimit))throw new ScheduleError('Фаза одного из слотов начинается за границей курса или цикла.');
  return s;
}

export function lastDay(s:Spec):string|null {
  if(!s.start) return null;
  switch(s.length.kind) {
   case 'days': return plusDays(s.start,s.length.count-1);
   case 'months': return civil(s.start).plus({months:s.length.count}).minus({days:1}).toISODate();
   case 'end': return s.length.date||null;
   case 'cycles': return s.length.starts[2] ? plusDays(s.length.starts[2],20) : null;
  }
}
export function occurrences(courseId:string,s:Spec,d:string,zone:string):Occurrence[] {
  const end=lastDay(s);
  if(!end||d<s.start||d>end)return [];
  const phaseStart=s.length.kind==='cycles'?s.length.starts.find(from=>d>=from&&d<=plusDays(from,20)):s.start;
  if(!phaseStart)return [];
  const day=civil(d); const number=day.diff(civil(phaseStart),'days').days+1;
  const {form,injection}=withMedicineForm(s);
  return s.slots.flatMap(slot=>{
    if(number<(slot.fromDay??1)||number>(slot.throughDay??Infinity))return [];
    const at=localInstant(d,slot.time,zone);
    if(at===null)return [];
    return [{id:`${courseId}:${d}:${slot.id}`,courseId,slotId:slot.id,name:s.name,date:d,time:slot.time,dose:day.day%2===1&&slot.oddDose?slot.oddDose:slot.dose,at,form,injection}];
  });
}
