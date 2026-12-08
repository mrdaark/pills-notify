import {expect,it} from 'vitest';
import {parseDraft} from '../src/server/importer.js';
import {checkedSpec} from '../src/schedule.js';

const input=(tail='', warnings='', courseRows='| Альфа | 10 дней | — |')=>`# Тест
## 1. Ежедневный график
| Время | Препарат | Доза |
|---|---|---|
| 08:00 | Альфа | Утром |
${tail}

## 2. Продолжительность и количество препаратов
| Препарат | Курс | Количество |
|---|---|---|
${courseRows}

## 6. Уточнения
${warnings}`;
it('retains the last slot with or without either outer pipe',()=>{
 for(const row of ['| 20:00 | Альфа | Вечером','20:00 | Альфа | Вечером','20:00 | Альфа | Вечером |']){
  const result=parseDraft(input(row));
  expect(result.rows).toBe(2);
  expect(result.entries[0].spec.slots.map(s=>s.time)).toEqual(['08:00','20:00']);
 }
});
it('rejects short rows, a bad separator, and orphaned rows instead of partially importing',()=>{
 expect(()=>parseDraft(input('| 20:00 | Альфа'))).toThrow(/таблиц|строк/iu);
 expect(()=>parseDraft(input().replace('|---|---|---|','|---|---|'))).toThrow(/таблиц|строк/iu);
 expect(()=>parseDraft(input('\n| 20:00 | Альфа | Вечером'))).toThrow(/таблиц|строк/iu);
 expect(()=>parseDraft(input('\n20:00 Альфа Вечером'))).toThrow(/таблиц|строк/iu);
});
it('splits only unescaped pipes and keeps a literal pipe in the dose',()=>{
 const result=parseDraft(input(String.raw`| 20:00 | Альфа | А \| Б`));
 expect(result.entries[0].spec.slots[1].dose).toBe('А | Б');
});
it.each(['**Альфа:**','**Альфа**:','**альфа:**','**Альфа\u00a0 10 мг:**','АЛЬФА:'])('links unchecked labels in alternate forms: %s',label=>{
 const spec=parseDraft(input('',`- [ ] ${label} Уточнить схему.`)).entries[0].spec;
 expect(spec).toMatchObject({approvalRequired:true,approved:false,note:expect.stringContaining('Уточнить схему.')});
 expect(()=>checkedSpec({...spec,start:'2027-01-01'},true)).toThrow(/подтверди/iu);
});
it('retains nested warning conditions but not unrelated paragraphs after a blank', ()=>{
 const warning='- [ ] **Альфа:** Сверить назначение.\n  - Не начинать до подтверждения.\n\nРезультат анализа: SYNTHETIC-PRIVATE';
 const d=parseDraft(input('',warning)).entries[0].spec;
 expect(d.note).toContain('- Не начинать до подтверждения.');
 expect(d.note).not.toContain('SYNTHETIC-PRIVATE');
});
it('gates all courses when an unchecked composite label is only partially matched', ()=>{
 const warning='- [ ] **Альфа и Бтеа:** Не начинать оба курса.';
 const {entries}=parseDraft(input('| 09:00 | Бета | Тест |',warning,'| Альфа | 10 дней | — |\n| Бета | 10 дней | — |'));
 for(const {spec} of entries){
  expect(spec).toMatchObject({approvalRequired:true,note:expect.stringContaining('Альфа и Бтеа: Не начинать оба курса.')});
  expect(()=>checkedSpec({...spec,start:'2027-01-01'},true)).toThrow(/подтверди/iu);
 }
});
it('shows unknown or unlabelled unchecked items on every course and preserves checked semantics',()=>{
 const review='- [ ] **Не сопоставлено**: Сверить первое.\n- [ ] Сверить второе.\n  Подробность.\n- [x] **Альфа:** Закрыто.';
 const parsed=parseDraft(input('| 09:00 | Бета | Тест |',review,'| Альфа | 10 дней | — |\n| Бета | 10 дней | — |'));
 for(const {spec} of parsed.entries){
  expect(spec.approvalRequired).toBe(true);
  expect(spec.note).toMatch(/Сверить первое.*Сверить второе.*Подробность/su);
  expect(spec.note).not.toContain('Закрыто');
 }
});
