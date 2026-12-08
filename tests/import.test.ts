import {expect,it} from 'vitest';
import {parseDraft} from '../src/server/importer.js';
const markdown=`# Тест
## 1. Ежедневный график
| Время | Препарат | Дозировка |
|---|---|---|
| 08:00 | Альфа | Тест A |
| 14:00 | Альфа | Тест B, только первые 21 день |
| 20:00 | Бета | Тест C, только после уточнения |
## 2. Продолжительность и количество препаратов
| Препарат | Курс | Количество |
|---|---|---|
| Альфа | 42 дня | игнорировать |
| Бета | 3 месяца | игнорировать |
## 3. Календарь
## 6. Что уточнить у врачей
- [ ] **Бета:** Сверить тестовую схему.
## 7. Игнорировать
ИНДИВИДУАЛЬНОЕ ПОЛЕ`;
it('imports starts as blank, flags unresolved doses and preserves phases, omits unrelated sections',()=>{
 const parsed=parseDraft(markdown); expect(parsed.rows).toBe(3); expect(parsed.entries).toHaveLength(2);
 expect(parsed.entries[0].spec.slots[1].throughDay).toBe(21);
 expect(parsed.entries[0].spec.start).toBe('');
 expect(parsed.entries[1].spec).toMatchObject({approvalRequired:true,approved:false,note:expect.stringContaining('Сверить тестовую')});
 expect(JSON.stringify(parsed)).not.toContain('ИНДИВИДУАЛЬНОЕ');
});
it('rejects source rows that do not match courses and unsupported recurrence',()=>{
 expect(()=>parseDraft(markdown.replace('| Бета | 3 месяца','| Гамма | 3 месяца'))).toThrow();
 expect(()=>parseDraft(markdown.replace('42 дня','не определён'))).toThrow();
});
