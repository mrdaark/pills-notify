import {test,expect,type Page} from '@playwright/test';
import {createServer} from 'node:net';
import type {AddressInfo} from 'node:net';
import {app} from '../../src/server/app.js';
import {Store} from '../../src/server/store.js';
import {login} from './session-fixture.js';

const fixed=Date.parse('2027-01-04T06:00:00+03:00');
const endpoint='https://fcm.googleapis.com/fcm/send/testing-privacy';
const subscription={endpoint,keys:{auth:Buffer.alloc(16,1).toString('base64url'),p256dh:Buffer.concat([Buffer.of(4),Buffer.alloc(64,2)]).toString('base64url')}};
const credentials={username:'test',password:'synthetic-privacy-check'};
let db:Store;
let api:ReturnType<typeof app>;

const privacyToggle=(page:Page)=>page.getByRole('checkbox',{name:'Показывать название и дозу'});
const retryStatus=(page:Page)=>page.getByRole('button',{name:'Проверить настройку',exact:true});

test.beforeEach(async({page,context})=>{
 db=new Store(':memory:','Europe/Moscow');
 const probe=createServer();
 await new Promise<void>(resolve=>probe.listen(0,'127.0.0.1',resolve));
 const port=(probe.address() as AddressInfo).port;
 await new Promise<void>(resolve=>probe.close(()=>resolve()));
 const address=`http://127.0.0.1:${port}`;
 api=app(db,{origin:address,user:credentials.username,password:credentials.password,publicKey:'demo',staticRoot:'web/dist',now:()=>fixed,
  send:async()=>{throw new Error('This fixture must not send real push notifications');}});
 await api.listen({port,host:'127.0.0.1'});
 await login(context,address,credentials.username,credentials.password);
 db.putSubscription({...subscription,detailed:false},fixed);
 // Replace only the real provider subscription. HTTP writes and status reads use the real app and database.
 await page.addInitScript(s=>{
  PushManager.prototype.getSubscription=async()=>({...s,toJSON:()=>s}) as unknown as PushSubscription;
 },subscription);
 await page.route('**/api/push/subscriptions',async route=>{
  const response=await route.fetch();
  expect(response.ok()).toBe(true);
  expect(db.subscription(endpoint)?.detailed).toBe(true);
  // The app committed the POST but Chromium never receives its response.
  await route.abort('connectionreset');
 },{times:1});
 await page.goto(address);
 await expect.poll(()=>page.evaluate(async()=>Boolean((await navigator.serviceWorker.getRegistration('/'))?.active))).toBe(true);
 await page.getByRole('link',{name:'Уведомления',exact:true}).click();
 await expect(privacyToggle(page)).toBeEnabled();
 await expect(privacyToggle(page)).not.toBeChecked();
});

test.afterEach(async()=>{if(api)await api.close();if(db?.raw.open)db.raw.close();});

test('reads back the saved privacy preference after the write response is lost',async({page})=>{
 const control=privacyToggle(page);
 const status=page.waitForResponse('**/api/push/status');
 await control.click();
 expect(await (await status).json()).toMatchObject({enabled:true,detailed:true});
 await expect(control).toBeChecked();
 await expect(control).toBeEnabled();
 await expect(retryStatus(page)).toHaveCount(0);
 expect(db.subscription(endpoint)?.detailed).toBe(true);
});

test('a background devices refresh reconciles a remotely disconnected browser',async({page})=>{
 await page.clock.install({time:fixed});
 await page.reload();
 await expect(page.getByRole('heading',{name:'Подключены',exact:true})).toBeVisible();
 await expect(page.getByText('это устройство',{exact:false})).toBeVisible();
 db.removeSubscription(endpoint);
 let release!:()=>void;
 const gate=new Promise<void>(r=>{release=r;});
 await page.route('**/api/push/status',async route=>{await gate;await route.continue().catch(()=>{});},{times:1});
 const verified=page.waitForResponse('**/api/push/status',{timeout:5000}).catch(()=>null);
 try{
  await page.clock.runFor(30_000);
  await expect(page.getByText('Нет подключённых устройств.',{exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Статус подписки уточняется',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Тестовый пуш',exact:true})).toHaveCount(0);
  await expect(privacyToggle(page)).toHaveCount(0);
  release();
  const status=await verified;
  expect(status,'the devices list must trigger a status check').not.toBeNull();
  expect(await status!.json()).toMatchObject({enabled:false});
  await expect(page.getByRole('heading',{name:'Не подключены',exact:true})).toBeVisible();
 }finally{release();}
});

for(const trigger of ['manual retry','browser focus','network reconnect'] as const){
 test(`recovers an indeterminate privacy preference on ${trigger}`,async({page,context})=>{
  const control=privacyToggle(page);
  await page.route('**/api/push/status',route=>route.abort('connectionreset'),{times:1});
  const statusFailed=page.waitForEvent('requestfailed',{predicate:request=>request.url().endsWith('/api/push/status')});
  await control.click();
  await statusFailed;
  await expect(control).toHaveJSProperty('indeterminate',true);
  await expect(control).toBeDisabled();
  await expect(page.getByText('Не удалось подтвердить настройку приватности.')).toBeVisible();
  await expect(retryStatus(page)).toBeEnabled();
  expect(db.subscription(endpoint)?.detailed).toBe(true);

  if(trigger==='manual retry')await retryStatus(page).click();
  if(trigger==='browser focus')await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  if(trigger==='network reconnect'){
   await context.setOffline(true);
   await expect.poll(()=>page.evaluate(()=>navigator.onLine)).toBe(false);
   await context.setOffline(false);
  }
  await expect(control).toBeChecked();
  await expect(control).toHaveJSProperty('indeterminate',false);
  await expect(control).toBeEnabled();
  await expect(retryStatus(page)).toHaveCount(0);
 });
}
