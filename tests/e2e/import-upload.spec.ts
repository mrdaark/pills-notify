import {expect,test} from '@playwright/test';
import type {AddressInfo} from 'node:net';
import {createServer} from 'node:net';
import {app} from '../../src/server/app.js';
import {Store} from '../../src/server/store.js';
import {login} from './session-fixture.js';

const date='2027-01-04',now=Date.parse(`${date}T06:00:00+03:00`);
const markdown=`## 1. График
| Время | Препарат | Доза |
|---|---|---|
| 08:00 | Демо загрузки | Тестовая запись |

## 2. Курсы
| Препарат | Курс | Количество |
|---|---|---|
| Демо загрузки | 10 дней | — |
`;
let db:Store,api:ReturnType<typeof app>;

test.beforeEach(async({context,page})=>{
 db=new Store(':memory:','Europe/Moscow');
 const probe=createServer();
 await new Promise<void>(resolve=>probe.listen(0,'127.0.0.1',resolve));
 const {port}=probe.address() as AddressInfo;
 await new Promise<void>((resolve,reject)=>probe.close(error=>error?reject(error):resolve()));
 const origin=`http://127.0.0.1:${port}`,password='synthetic-upload-browser';
 api=app(db,{origin,user:'tester',password,publicKey:'',staticRoot:'web/dist',now:()=>now});
 await api.listen({port,host:'127.0.0.1'});
 await login(context,origin,'tester',password);
 await page.setViewportSize({width:320,height:700});
 await page.goto(`${origin}/#/courses`);
});
test.afterEach(async({context})=>{
 await context.close();
 await api?.close();
 if(db?.raw.open)db.raw.close();
});
const file=(text:string)=>({name:'demo.md',mimeType:'text/markdown',buffer:Buffer.from(text)});

test('previews a Markdown file without writing, then saves new courses only as inactive drafts',async({page})=>{
 const open=page.getByRole('button',{name:'Загрузить назначения',exact:true});
 await open.click();
 const form=page.getByRole('dialog',{name:'Загрузить назначения'});
 await form.getByLabel('Файл Markdown').setInputFiles(file(markdown));
 await form.getByRole('button',{name:'Проверить файл'}).click();
 await expect(form.getByText('Демо загрузки',{exact:true})).toBeVisible();
 expect(db.list(now)).toEqual([]);
 await form.getByRole('button',{name:'Закрыть импорт'}).click();
 await expect(form).toHaveCount(0);
 await expect(open).toBeFocused();
 expect(db.list(now)).toEqual([]);

 await open.click();
 await form.getByLabel('Файл Markdown').setInputFiles(file(markdown));
 await form.getByRole('button',{name:'Проверить файл'}).click();
 await form.getByRole('button',{name:'Добавить черновики'}).click();
 await expect(form).toHaveCount(0);
 await expect(page.getByText('Добавлено черновиков: 1. Пропущено уже импортированных: 0.')).toBeVisible();
 const card=page.getByRole('article').filter({hasText:'Демо загрузки'});
 await expect(card.getByText('Нужно уточнение',{exact:true})).toBeVisible();
 expect(db.list(now)).toMatchObject([{active:false,recurrenceReviewRequired:true}]);
 expect(db.day(date)).toEqual([]);

 await open.click();
 await form.getByLabel('Файл Markdown').setInputFiles(file(markdown.replaceAll('Демо загрузки','ДЕМО  ЗАГРУЗКИ')));
 await form.getByRole('button',{name:'Проверить файл'}).click();
 await expect(form.getByText('Уже импортирован',{exact:true})).toBeVisible();
 await expect(form.getByRole('button',{name:'Добавить черновики'})).toBeDisabled();
 expect(db.list(now)).toHaveLength(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
});

test('a malformed file cannot be saved and does not leave an old preview active',async({page})=>{
 await page.getByRole('button',{name:'Загрузить назначения',exact:true}).click();
 const form=page.getByRole('dialog',{name:'Загрузить назначения'});
 const input=form.getByLabel('Файл Markdown'),check=form.getByRole('button',{name:'Проверить файл'});
 await input.setInputFiles(file(markdown));
 await check.click();
 await expect(form.getByRole('button',{name:'Добавить черновики'})).toBeEnabled();
 await input.setInputFiles(file('Таблиц нет.'));
 await expect(form.getByRole('button',{name:'Добавить черновики'})).toBeDisabled();
 await check.click();
 await expect(form.getByRole('alert')).toHaveText(/таблиц.*Markdown|не найдены обе таблицы/iu);
 expect(db.list(now)).toEqual([]);
});

test('rejects an oversized or non-UTF-8 file in the browser without sending it',async({page})=>{
 const posted:string[]=[];
 page.on('request',req=>{if(req.url().includes('/api/courses/import'))posted.push(req.url());});
 await page.getByRole('button',{name:'Загрузить назначения',exact:true}).click();
 const form=page.getByRole('dialog',{name:'Загрузить назначения'});
 const input=form.getByLabel('Файл Markdown'),check=form.getByRole('button',{name:'Проверить файл'});
 await input.setInputFiles(file('x'.repeat(65_537)));
 await expect(form.getByRole('alert')).toHaveText(/больше 64 КБ/iu);
 await expect(check).toBeDisabled();
 await input.setInputFiles({name:'invalid.md',mimeType:'text/markdown',buffer:Buffer.from([0xff,0xff])});
 await check.click();
 await expect(form.getByRole('alert')).toHaveText(/UTF-8/u);
 expect(posted).toEqual([]);
});
