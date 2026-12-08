import {test,expect} from '@playwright/test';
import type {AddressInfo} from 'node:net';
import {app} from '../../src/server/app.js';
import {Store} from '../../src/server/store.js';
import {checkedSpec} from '../../src/schedule.js';
declare global { interface Window { permissionRequests:number } }
const date='2027-01-04';
const fixed=Date.parse(`${date}T06:00:00+03:00`);
const pw='synthetic-browser-verification';
let api:ReturnType<typeof app>;let db:Store;let address:string;
test.beforeEach(async({context})=>{
 db=new Store(':memory:','Europe/Moscow');
 const net= await import('node:net');
 const probe=net.createServer(); await new Promise<void>(r=>probe.listen(0,'127.0.0.1',r));
 const port=(probe.address() as AddressInfo).port; await new Promise<void>((r,j)=>probe.close(e=>e?j(e):r()));
 address=`http://127.0.0.1:${port}`;
 api=app(db,{origin:address,user:'tester',password:pw,publicKey:'',staticRoot:'web/dist',now:()=>fixed});
 await api.listen({port,host:'127.0.0.1'});
 await context.setHTTPCredentials({username:'tester',password:pw});
 for (const [name,id] of [['Альфа','a'],['Бета','b']]){
  const spec=checkedSpec({name,start:date,length:{kind:'days',count:10},slots:[{id,time:'08:00',dose:'Тестовая запись'}]},true);
  const c=db.create(spec); db.revise(c.id,{spec,activate:true,effective:'today',revision:c.revision},fixed-3_600_000);
 }
});
test.afterEach(async()=>{if(api)await api.close();if(db?.raw.open)db.raw.close();});
test('marks individual events from the same time and persists after reload',async({page})=>{
 await page.goto(address);
 const a=page.getByRole('article').filter({hasText:'Альфа'}), b=page.getByRole('article').filter({hasText:'Бета'});
 await a.getByRole('button',{name:'Принял',exact:true}).click();
 await expect(a.getByText('Отмечено: принято')).toBeVisible();
 await expect(b.getByRole('button',{name:'Принял',exact:true})).toBeVisible();
 await page.reload();await expect(a.getByText('Отмечено: принято')).toBeVisible();
 await a.getByRole('button',{name:'Действия с отметкой'}).click();
 await a.getByRole('button',{name:'Отменить отметку'}).click();await expect(a.getByRole('button',{name:'Принял',exact:true})).toBeVisible();
});
test('edits an active course through preview and moves only its future slot',async({page})=>{
 await page.goto(address);
 await page.getByRole('link',{name:'Курсы',exact:true}).click();
 await page.getByRole('article').filter({hasText:'Альфа'}).getByRole('link',{name:'Редактировать'}).click();
 const capsule=page.getByRole('button',{name:'Капсула',exact:true});
 await capsule.click();await expect(capsule).toHaveAttribute('aria-pressed','true');
 await capsule.click();await expect(capsule).toHaveAttribute('aria-pressed','false');
 await capsule.click();
 await page.getByLabel('Время слота 1', {exact:true}).fill('09:00');
 await page.getByLabel('Когда применить').selectOption('today');
 await page.getByRole('button',{name:'Предпросмотр'}).click();
 await expect(page.getByRole('region',{name:'Предпросмотр изменений'}).getByText(/09:00/).first()).toBeVisible();
 await page.getByRole('button',{name:'Сохранить расписание'}).click();
 await page.getByRole('link',{name:'Сегодня',exact:true}).click();
 await expect(page.getByRole('heading',{name:'09:00'})).toBeVisible();
 await expect(page.getByRole('article').filter({hasText:'Альфа'}).getByRole('img',{name:'Капсула'})).toBeVisible();
 await expect(page.getByRole('heading',{name:'08:00'})).toBeVisible();
});
test('serves the linked manifest, activates the real service worker and never prompts on load',async({page,context})=>{
 await page.addInitScript(()=>{
  const original=Notification.requestPermission.bind(Notification);
  window.permissionRequests=0;
  Notification.requestPermission=(...args)=>{window.permissionRequests++;return original(...args);};
 });
 await page.goto(address);
 await expect.poll(()=>page.evaluate(async()=>{
  const reg=await navigator.serviceWorker.getRegistration('/');return reg?.active?.scriptURL;
 })).toContain('/sw.js');
 const cdp=await context.newCDPSession(page);
 const result=await cdp.send('Page.getAppManifest');
 expect(result.errors).toEqual([]);
 const manifest=JSON.parse(result.data!);
 expect(manifest).toMatchObject({name:'Таблеточки',id:'/',display:'standalone',theme_color:'#090f1d'});
 for(const icon of manifest.icons){
  const response=await page.request.get(new URL(icon.src,address).href);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toBe('image/png');
 }
 await page.getByRole('link',{name:'Уведомления',exact:true}).click();
 await expect(page.getByText('Сервер Web Push пока не настроен.')).toBeVisible();
 expect(await page.evaluate(()=>window.permissionRequests)).toBe(0);
});
test('shows compact icon controls and reveals skip only after the appointment',async({page})=>{
 await page.clock.install({time:new Date(`${date}T07:59:55+03:00`)});
 await page.goto(address);
 const a=page.getByRole('article').filter({hasText:'Альфа'});
 const take=a.getByRole('button',{name:'Принял',exact:true});
 await expect(take).toBeVisible();
 await expect(take).toHaveText('');
 await expect(a.getByRole('button',{name:'Пропустил'})).toHaveCount(0);
 const box=await take.boundingBox();
 expect(box?.width).toBeGreaterThanOrEqual(44);
 expect(box?.height).toBeGreaterThanOrEqual(44);
 await page.clock.fastForward(7_000);
 await expect(a.getByRole('button',{name:'Пропустил'})).toBeVisible();
 await take.click();
 await expect(a.getByText('Отмечено: принято')).toBeVisible();
 await expect(a.getByRole('button',{name:'Отменить отметку'})).toBeHidden();
 await a.getByRole('button',{name:'Действия с отметкой'}).click();
 await a.getByRole('button',{name:'Отменить отметку'}).click();
 await expect(take).toBeFocused();
});
test('focus during a stale GET queues a fresh GET and does not expose stale actions',async({page,context})=>{
 await page.goto(address);
 const a=page.getByRole('article').filter({hasText:'Альфа'});
 await expect(a.getByRole('button',{name:'Принял',exact:true})).toBeEnabled();
 let first=0, followup=0, allowFirst!:()=>void, allowFollowup!:()=>void;
 const pending=new Promise<void>(r=>{allowFirst=r;});
 const latest=new Promise<void>(r=>{allowFollowup=r;});
 await page.route('**/api/day?*',async route=>{
  if(first===0){
   first++;
   const snapshot=await route.fetch();
   followup=1; // response already formed, not yet visible to the client
   await pending;
   await route.fulfill({response:snapshot}).catch(()=>{});
  }else{
   followup++;
   await latest;
   await route.continue().catch(()=>{});
  }
 });
 try {
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect.poll(()=>followup).toBe(1);
  const b=await context.newPage();
  await b.goto(address);
  const updated=b.getByRole('article').filter({hasText:'Альфа'});
  await updated.getByRole('button',{name:'Принял',exact:true}).click();
  await expect(updated.getByText('Отмечено: принято')).toBeVisible();
  await page.bringToFront();
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  allowFirst();
  await expect.poll(()=>followup).toBe(2);
  await expect(a.getByRole('button',{name:'Принял',exact:true})).toBeDisabled();
  allowFollowup();
  await expect(a.getByText('Отмечено: принято')).toBeVisible();
  await b.close();
 }finally{allowFirst();allowFollowup();}
});
