import {expect,it} from 'vitest';
import {parseDraft} from '../src/server/importer.js';
const plan=`# Тест
## 1. Ежедневный график
| Время | Препарат | Дозировка |
|---|---|---|
| 08:00 | Альфа | Тест A по чётным числам, Тест B по нечётным; только после подтверждения |
## 2. Продолжительность и количество препаратов
| Препарат | Курс | Количество |
|---|---|---|
| Альфа | 3 месяца | — |
| Бета (тест) | 3 месяца, по 21 дню в месяц | — |
## 5. Последовательность
### После завершения другого курса
**Бета (тест):** Тестовая запись утром, ежедневно 3 недели каждого месяца.
## 6. Что уточнить у врачей
- [ ] **Альфа:** Консультация.
`;
it('imports alternate doses and an untimed cyclic draft without product-specific constants',()=>{
 const {entries,rows}=parseDraft(plan);
 expect(rows).toBe(1);
 expect(entries[0].spec).toMatchObject({approvalRequired:true,approved:false,slots:[{dose:'Тест A по чётному числу; только после подтверждения',oddDose:'Тест B по нечётному числу; только после подтверждения'}]});
 expect(entries[1].spec).toMatchObject({start:'',approvalRequired:true,approved:false,length:{kind:'cycles',starts:['','','']},slots:[{time:'',dose:'Тестовая запись утром, ежедневно 3 недели каждого месяца.'}]});
});
