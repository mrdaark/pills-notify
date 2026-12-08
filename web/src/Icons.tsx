import type {MedicineForm} from '../../src/schedule.js';

const shapes={
 check:<path d="m5 12 4.5 4.5L19 7"/>,
 edit:<path d="m4 15 11-11a3.5 3.5 0 0 1 5 5L9 20l-6 1zM14 5l5 5"/>,
 save:<><path d="M5 3h12l4 4v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M7 3v6h10V3M7 21v-8h10v8"/></>,
 eye:<><path d="M2 12s3.7-6.5 10-6.5S22 12 22 12s-3.7 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/></>,
 skip:<path d="m6.5 6.5 11 11m0-11-11 11"/>,
 more:<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></g>,
 undo:<path d="M9 5 4 10l5 5M5 10h10a5 5 0 0 1 0 10h-3"/>,
 left:<path d="m14.5 6-6 6 6 6"/>, right:<path d="m9.5 6 6 6-6 6"/>,
 today:<><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7.5 3v4m9-4v4M3 10h18m-12 5 2 2 4-4"/></>,
 courses:<g transform="rotate(42 12 12)"><rect x="6.4" y="1.6" width="11.2" height="20.8" rx="5.6"/><path d="M6.4 12h11.2"/></g>,
 history:<path d="M3 11a9 9 0 1 1 2.5 7.3M3 5.5V11h5.5M12 7v5l3 2"/>,
 bell:<path d="M5.5 10a6.5 6.5 0 0 1 13 0c0 3 .6 4.7 2 6.2.5.7.1 1.8-.9 1.8H4.4c-1 0-1.4-1.1-.9-1.8 1.4-1.5 2-3.2 2-6.2ZM10 21q2 2 4 0M12 2v1"/>,
};
export function Icon({name,size=22}:{name:keyof typeof shapes;size?:number}){
 return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shapes[name]}</svg>;
}
export const formNames:Record<MedicineForm,string>={tablet:'Таблетка',capsule:'Капсула',injection:'Инъекция',suppository:'Свечи',unknown:'Форма не указана'};
export function FormIcon({form,decorative=false}:{form:MedicineForm;decorative?:boolean}){
 return <img className="medicine-icon" width="24" height="24" src={`/icons/${form}.svg`} alt={decorative?'':formNames[form]} title={decorative?undefined:formNames[form]}/>;
}
