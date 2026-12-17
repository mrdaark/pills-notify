import {expect,test} from '@playwright/test';
import type {AddressInfo} from 'node:net';
import {createServer} from 'node:net';
import {app} from '../../src/server/app.js';
import {parseDraft,saveDrafts} from '../../src/server/importer.js';
import {Store} from '../../src/server/store.js';
import {login} from './session-fixture.js';

const date='2027-01-04', now=Date.parse(`${date}T06:00:00+03:00`);
const markdown=`## 1. График
| Время | Препарат | Доза |
|---|---|---|
| 08:00 | Демо импорта | Тестовая запись |

## 2. Курсы
| Препарат | Курс | Количество |
|---|---|---|
| Демо импорта | 10 дней | — |
`;

test('reviews the generated daily recurrence and previews an imported schedule before activation',async({context,page})=>{
 const db=new Store(':memory:','Europe/Moscow');
 const probe=createServer();
 await new Promise<void>(resolve=>probe.listen(0,'127.0.0.1',resolve));
 const {port}=probe.address() as AddressInfo;
 await new Promise<void>((resolve,reject)=>probe.close(error=>error?reject(error):resolve()));
 const origin=`http://127.0.0.1:${port}`, password='synthetic-recurrence-browser';
 const api=app(db,{origin,user:'tester',password,publicKey:'',staticRoot:'web/dist',now:()=>now});
 try{
  expect(saveDrafts(db,parseDraft(markdown).entries)).toBe(1);
  await api.listen({port,host:'127.0.0.1'});
  await login(context,origin,'tester',password);
  await page.goto(origin);
  await page.getByRole('link',{name:'Курсы',exact:true}).click();
  const course=page.getByRole('article').filter({hasText:'Демо импорта'});
  await expect(course.getByText('Нужно уточнение',{exact:true})).toBeVisible();
  await course.getByRole('button',{name:'Редактировать'}).click();
  await expect(page.getByText(/каждый слот повторяется ежедневно/iu)).toBeVisible();
  await expect(page.getByText(/не активируй курс/iu)).toBeVisible();
  const review=page.getByRole('checkbox',{name:/ежедневн.*исходн/iu});
  await expect(review).not.toBeChecked();
  await page.getByRole('checkbox',{name:'Активировать курс после сохранения'}).check();
  await page.getByLabel('Фактическая дата начала').fill(date);
  const save=page.getByRole('button',{name:'Сохранить',exact:true});
  await save.click();
  await expect(page.getByRole('alert')).toHaveText(/ежедневн/iu);
  expect(db.day(date)).toEqual([]);

  await review.check();
  await page.getByLabel('Время слота 1').fill('09:00');
  await expect(review).not.toBeChecked();
  await review.check();
  await save.click();
  const preview=page.getByRole('dialog',{name:'Предпросмотр изменений'});
  await expect(preview.getByText(`${date} · 09:00`,{exact:true})).toBeVisible();
  expect(db.day(date)).toEqual([]);
  await preview.getByRole('button',{name:'Сохранить расписание'}).click();
  await expect(course.getByText('Активен',{exact:true})).toBeVisible();
  expect(db.day(date)).toMatchObject([{time:'09:00',dose:'Тестовая запись'}]);
 }finally{
  await context.close();
  await api.close();
  db.raw.close();
 }
});
