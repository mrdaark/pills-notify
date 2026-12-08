import {expect,it} from 'vitest';
import {parseDraft} from '../src/server/importer.js';
import {checkedSpec} from '../src/schedule.js';
const plan=(courses:string,extra='')=>`# Тест
## 1. Ежедневный график
| Время | Препарат | Дозировка |
|---|---|---|
| 08:00 | Альфа | Тестовая доза |
## 2. Продолжительность и количество препаратов
| Препарат | Курс | Количество |
|---|---|---|
${courses}
${extra}`;
it.each(['0,5 мл утром, ежедневно','1 таблетка, после еды, ежедневно','1 таблетка утром\nпосле еды.'])('preserves the full cyclic instruction: %s',instruction=>{
 const s=plan('| Альфа | 10 дней | — |\n| Бета | 3 месяца, по 21 дню в месяц | — |',`## 5. Отложено\n**Бета:** ${instruction}\n\n### Соседний блок\n- Прочая заметка`);
 const draft=parseDraft(s).entries[1].spec;
 expect(draft.slots[0]).toMatchObject({time:'',dose:instruction});
 expect(draft.approvalRequired).toBe(true);
});
it('leaves ambiguous instructions empty for manual entry, preserving both alternatives in the note',()=>{
 const s=plan('| Альфа | 10 дней | — |\n| Бета | 3 месяца, по 21 дню в месяц | — |','## 5. Отложено\n**Бета:** Первый вариант, утром.\n\n**Бета:** Второй вариант, вечером.');
 const d=parseDraft(s).entries[1].spec;
 expect(d.slots[0].dose).toBe('');
 expect(d.note).toContain('Первый вариант, утром.');
 expect(d.note).toContain('Второй вариант, вечером.');
 expect(()=>checkedSpec({...d,approved:true,length:{kind:'cycles',starts:['2027-01-01','2027-02-01','2027-03-01']},slots:[{...d.slots[0],time:'08:00'}]},true)).toThrow();
});
it('gates linked unchecked warnings including continuation lines, but not closed items',()=>{
 const d=parseDraft(plan('| Альфа 10 мг | 10 дней | — |','## 6. Что уточнить у врачей\n- [ ] **Альфа:** Уточнение.\n  Вторая строка.\n- [x] **Альфа:** Уже сверено.')).entries[0].spec;
 expect(d.approvalRequired).toBe(true);
 expect(d.note).toContain('Вторая строка.');
 expect(d.note).not.toContain('Уже сверено.');
 expect(()=>checkedSpec({...d,start:'2027-01-01'},true)).toThrow(/подтверди/iu);
 const closed=parseDraft(plan('| Альфа | 10 дней | — |','## 6. Что уточнить у врачей\n- [x] **Альфа:** Уже сверено.')).entries[0].spec;
 expect(closed.approvalRequired).toBe(false);
});
it('retains a warning associated with a formulation suffix',()=>{
 const s=plan('| Альфа XR | 10 дней | — |','## 6. Уточнения\n- [ ] **Альфа:** Подтвердить схему.').replace('| Альфа | Тестовая доза |','| Альфа XR | Тестовая доза |');
 const d=parseDraft(s).entries[0].spec;
 expect(d).toMatchObject({approvalRequired:true,note:'Подтвердить схему.'});
});
it('preserves bulleted and paragraph conditions in a cyclic instruction',()=>{
 const list='0,5 мл утром.\n\n- Только после подтверждения.\n- После еды.';
 const s=plan('| Альфа | 10 дней | — |\n| Бета | 3 месяца, по 21 дню в месяц | — |',`## 5. Отложено\n**Бета:** ${list}\n\n### Следующая тема\nНе относится к курсу.`);
 const d=parseDraft(s).entries[1].spec;
 expect(d.slots[0].dose).toBe(list);
 expect(d.approvalRequired).toBe(true);
});
it('separates decimal doses by parity without modifying decimal separators',()=>{
 const s=plan('| Альфа | 10 дней | — |').replace('Тестовая доза','0,5 мл по чётным числам, 0,25 мл по нечётным; после еды');
 expect(parseDraft(s).entries[0].spec.slots[0]).toMatchObject({dose:'0,5 мл по чётному числу; после еды',oddDose:'0,25 мл по нечётному числу; после еды'});
});
it.each([
 'По нечётным числам одна доза, по чётным согласовать',
 '0,5 мл по чётным числам, 0,25 мл по нечётным; 0,1 мл по нечётным',
 '0,5 мл по чётным; по нечётным дозу уточнить',
])('blocks activation of an ambiguous parity rule: %s',instruction=>{
 const s=plan('| Альфа | 10 дней | — |').replace('Тестовая доза',instruction);
 const d=parseDraft(s).entries[0].spec;
 expect(d).toMatchObject({approvalRequired:true,note:expect.stringContaining(instruction),slots:[{dose:''}]});
 expect(()=>checkedSpec({...d,start:'2027-01-01',approved:true},true)).toThrow();
});
it('rejects reusing a timed group for multiple course labels, regardless of row order or an exact match',()=>{
 for(const a of ['Альфа','Альфа 10 мг'])for(const reverse of [false,true]){
  const rows=[`| ${a} | 10 дней | — |`,'| Альфа 20 мг | 10 дней | — |'];
  expect(()=>parseDraft(plan((reverse?rows.reverse():rows).join('\n')))).toThrow(/неоднознач/iu);
 }
});
