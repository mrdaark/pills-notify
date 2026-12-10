import {test,expect,type BrowserContext,type Page} from '@playwright/test';
import {createServer} from 'node:net';
import type {AddressInfo} from 'node:net';
import {checkedSpec} from '../../src/schedule.js';
import {app} from '../../src/server/app.js';
import {Store} from '../../src/server/store.js';

const credentials={username:'test',password:'synthetic-browser-auth'};
const date='2027-01-04';
const fixed=Date.parse('2027-01-05T06:00:00+03:00');
const hash=`/#/today?date=${date}`;
const name='Тестовый курс для входа';
const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/testing-auth',keys:{auth:'demo',p256dh:'demo'},detailed:false};
let db:Store;
let server:ReturnType<typeof app>;
let address:string;
let now:number;

const loginHeading=(page:Page)=>page.getByRole('heading',{name:'Вход',exact:true});
const signIn=(page:Page)=>page.getByRole('button',{name:'Войти',exact:true});
const signOut=(page:Page)=>page.getByRole('button',{name:'Выйти',exact:true});
const username=(page:Page)=>page.getByLabel('Имя пользователя',{exact:true});
const password=(page:Page)=>page.getByLabel('Пароль',{exact:true});
const remember=(page:Page)=>page.getByRole('checkbox',{name:'Запомнить меня на 30 дней',exact:true});
const privateItem=(page:Page)=>page.getByRole('heading',{name,exact:true});
async function submit(page:Page,secret=credentials.password){
 await username(page).fill(credentials.username);
 await password(page).fill(secret);
 await signIn(page).click();
}
async function openSession(page:Page){
 await page.goto(address+hash);
 await submit(page);
 await expect(privateItem(page)).toBeVisible();
}
async function openOfflinePeer(context:BrowserContext){
 const peer=await context.newPage();
 await peer.goto(address+hash);
 await expect(privateItem(peer)).toBeVisible();
 const cdp=await context.newCDPSession(peer);
 await cdp.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
 await expect.poll(()=>peer.evaluate(()=>navigator.onLine)).toBe(false);
 return peer;
}

test.beforeEach(async()=>{
 now=fixed;
 db=new Store(':memory:','Europe/Moscow');
 const probe=createServer();
 await new Promise<void>(resolve=>probe.listen(0,'127.0.0.1',resolve));
 const port=(probe.address() as AddressInfo).port;
 await new Promise<void>((resolve,reject)=>probe.close(error=>error?reject(error):resolve()));
 address=`http://127.0.0.1:${port}`;
 server=app(db,{origin:address,user:credentials.username,password:credentials.password,publicKey:'',staticRoot:'web/dist',now:()=>now});
 await server.listen({port,host:'127.0.0.1'});
 const spec=checkedSpec({name,start:date,length:{kind:'days',count:10},slots:[{id:'dose',time:'08:00',dose:'Тестовая запись'}]},true);
 const course=db.create(spec);
 db.revise(course.id,{spec,activate:true,effective:'today',revision:course.revision},Date.parse(`${date}T06:00:00+03:00`));
 db.putSubscription(subscription,fixed);
});
test.afterEach(async({context})=>{
 await context.close();
 if(server)await server.close();
 if(db?.raw.open)db.raw.close();
});

test('remembers a real login across pages and honors the notification date link',async({page,context,browser})=>{
 await page.setViewportSize({width:320,height:700});
 await page.goto(address+hash);
 await expect(loginHeading(page)).toBeVisible({timeout:3000});
 await expect(privateItem(page)).toHaveCount(0);
 await expect(page.getByRole('navigation')).toHaveCount(0);
 await expect(username(page)).toHaveAttribute('autocomplete','username');
 await expect(password(page)).toHaveAttribute('autocomplete','current-password');
 await expect(remember(page)).toBeChecked();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
 await submit(page);
 await expect(privateItem(page)).toBeVisible();
 await expect(page).toHaveURL(address+hash);
 await expect(page.getByLabel('Дата',{exact:true})).toHaveValue(date);
 expect(await page.evaluate(()=>({local:localStorage.length,session:sessionStorage.length}))).toEqual({local:0,session:0});
 const state=await context.storageState();
 expect(state.cookies).toHaveLength(1);
 expect(state.cookies[0].httpOnly).toBe(true);
 expect(state.cookies[0].expires).toBeGreaterThan(0);
 const restored=await browser.newContext({storageState:state});
 try{
  const next=await restored.newPage();
  await next.goto(address+hash);
  await expect(privateItem(next)).toBeVisible();
 }finally{await restored.close();}
});

test('can request a browser-session cookie instead of remembering the login',async({page,context})=>{
 await page.goto(address+hash);
 await remember(page).uncheck();
 await submit(page);
 await expect(privateItem(page)).toBeVisible();
 const cookies=await context.cookies(address);
 expect(cookies).toHaveLength(1);
 expect(cookies[0].expires).toBe(-1);
});

test('keeps the login form available after invalid credentials',async({page})=>{
 await page.goto(address+hash);
 const rejected=page.waitForResponse('**/api/auth/login');
 await submit(page,'synthetic-wrong-password');
 expect((await rejected).status()).toBe(401);
 await expect(page.getByRole('alert')).toContainText('Неверное имя пользователя или пароль');
 await expect(password(page)).toHaveValue('');
 await expect(signIn(page)).toBeEnabled();
 await expect(privateItem(page)).toHaveCount(0);
});

test('explains that a throttled login must wait before retrying',async({page})=>{
 await page.route('**/api/auth/login',route=>route.fulfill({status:429,headers:{'Retry-After':'60'},json:{error:'Слишком много попыток.'}}));
 await page.goto(address+hash);
 const throttled=page.waitForResponse('**/api/auth/login');
 await submit(page,'synthetic-wrong-password');
 expect((await throttled).status()).toBe(429);
 await expect(page.getByRole('alert')).toContainText('Слишком много попыток входа');
 await expect(privateItem(page)).toHaveCount(0);
});

test('offers a retry instead of a login prompt when the initial check is offline',async({page})=>{
 await page.route('**/api/info',route=>route.abort('internetdisconnected'));
 await page.goto(address+hash);
 await expect(page.getByRole('alert')).toContainText('Не удалось проверить вход');
 await expect(loginHeading(page)).toHaveCount(0);
 await page.unroute('**/api/info');
 await page.getByRole('button',{name:'Повторить',exact:true}).click();
 await expect(loginHeading(page)).toBeVisible();
});

test('signs out the session without removing the push subscription',async({page,context})=>{
 await openSession(page);
 const reply=page.waitForResponse('**/api/auth/logout');
 await signOut(page).click();
 expect((await reply).status()).toBe(204);
 await expect(loginHeading(page)).toBeVisible();
 await expect(privateItem(page)).toHaveCount(0);
 await expect(page.getByRole('navigation')).toHaveCount(0);
 expect((await context.request.get(address+'/api/info')).status()).toBe(401);
 expect(db.subscription(subscription.endpoint)).toBeTruthy();
 await page.reload();
 await expect(loginHeading(page)).toBeVisible();
});

test('confirmed logout clears private content in an offline peer tab',async({page,context})=>{
 await openSession(page);
 const peer=await openOfflinePeer(context);
 const reply=page.waitForResponse('**/api/auth/logout');
 await signOut(page).click();
 expect((await reply).status()).toBe(204);
 await expect(loginHeading(peer)).toBeVisible({timeout:3000});
 await expect(privateItem(peer)).toHaveCount(0);
 await expect(peer.getByRole('navigation')).toHaveCount(0);
 expect(await peer.evaluate(()=>({local:localStorage.length,session:sessionStorage.length}))).toEqual({local:0,session:0});
});

test('confirmed full revoke clears private content in an offline peer tab',async({page,context})=>{
 await openSession(page);
 const peer=await openOfflinePeer(context);
 await page.getByRole('link',{name:'Уведомления',exact:true}).click();
 page.once('dialog',dialog=>dialog.accept());
 const reply=page.waitForResponse('**/api/auth/revoke-all');
 await page.getByRole('button',{name:'Завершить все сеансы и отключить все устройства',exact:true}).click();
 expect((await reply).status()).toBe(204);
 await expect(loginHeading(page)).toBeVisible();
 await expect(loginHeading(peer)).toBeVisible({timeout:3000});
 await expect(privateItem(peer)).toHaveCount(0);
 await expect(peer.getByRole('navigation')).toHaveCount(0);
});

test('signs out an offline peer when a committed full revoke loses its response',async({page,context})=>{
 await openSession(page);
 const peer=await openOfflinePeer(context);
 await page.getByRole('link',{name:'Уведомления',exact:true}).click();
 await page.route('**/api/auth/revoke-all',async route=>{
  expect((await route.fetch()).status()).toBe(204);
  expect(db.subscription(subscription.endpoint)).toBeUndefined();
  await route.abort('connectionreset');
 });
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:'Завершить все сеансы и отключить все устройства',exact:true}).click();
 await expect(loginHeading(page)).toBeVisible({timeout:3000});
 await expect(page.getByText('Не удалось подтвердить отключение всех устройств.',{exact:false})).toBeVisible();
 await expect(loginHeading(peer)).toBeVisible({timeout:3000});
 await expect(privateItem(peer)).toHaveCount(0);
});

test('clears the screen when readback confirms a logout whose response was lost',async({page})=>{
 await openSession(page);
 await page.route('**/api/auth/logout',async route=>{
  expect((await route.fetch()).status()).toBe(204);
  await route.abort('connectionreset');
 });
 await signOut(page).click();
 await expect(loginHeading(page)).toBeVisible();
 await expect(privateItem(page)).toHaveCount(0);
});

test('notifies an offline peer when a local 401 beats the confirmation of a lost logout response',async({page,context})=>{
 await openSession(page);
 const peer=await openOfflinePeer(context);
 let release!:()=>void, held!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const started=new Promise<void>(resolve=>{held=resolve;});
 await page.route('**/api/auth/logout',async route=>{
  expect((await route.fetch()).status()).toBe(204);
  held();
  await gate;
  await route.abort('connectionreset');
 });
 try{
  await signOut(page).click();
  await started;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(loginHeading(page)).toBeVisible();
  await expect(signIn(page)).toBeDisabled();
  await expect(privateItem(peer)).toBeVisible();
  release();
  await expect(loginHeading(peer)).toBeVisible({timeout:3000});
  await expect(privateItem(peer)).toHaveCount(0);
 }finally{release();}
});

test('keeps restored private content unmounted until a fresh session check succeeds',async({page})=>{
 await openSession(page);
 let reads=0;
 await page.route('**/api/info',route=>{
  reads++;
  return route.abort('internetdisconnected');
 });
 // Dispatch the persisted lifecycle events explicitly: browsers can evict a real
 // BFCache entry for reasons unrelated to this application's restore guard.
 expect(await page.evaluate(text=>{
  window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
  return document.body.textContent?.includes(text);
 },name)).toBe(false);
 expect(await page.evaluate(text=>{
  window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
  return document.body.textContent?.includes(text);
 },name)).toBe(false);
 await expect(page.getByRole('alert')).toContainText('Не удалось проверить вход');
 expect(reads).toBeGreaterThan(0);
 await expect(privateItem(page)).toHaveCount(0);
 await expect(page.getByRole('navigation')).toHaveCount(0);
 await page.unroute('**/api/info');
 await page.getByRole('button',{name:'Повторить',exact:true}).click();
 await expect(privateItem(page)).toBeVisible();
});

test('keeps the screen when logout failed and the session is still valid',async({page})=>{
 await openSession(page);
 await page.route('**/api/auth/logout',route=>route.abort('connectionreset'),{times:1});
 await signOut(page).click();
 await expect(page.getByRole('alert')).toContainText('Не удалось подтвердить выход');
 await expect(privateItem(page)).toBeVisible();
 await expect(loginHeading(page)).toHaveCount(0);
 await signOut(page).click();
 await expect(loginHeading(page)).toBeVisible();
});

test('prevents a new login while an older logout can still clear the cookie',async({page})=>{
 await openSession(page);
 let release!:()=>void, held!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const started=new Promise<void>(resolve=>{held=resolve;});
 await page.route('**/api/auth/logout',async route=>{
  const response=await route.fetch();
  expect(response.status()).toBe(204);
  held();
  await gate;
  await route.fulfill({response});
 });
 try{
  await signOut(page).click();
  await started;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(loginHeading(page)).toBeVisible();
  await expect(signIn(page)).toBeDisabled();
  await expect(privateItem(page)).toHaveCount(0);
  release();
  await expect(signIn(page)).toBeEnabled();
  await submit(page);
  await expect(privateItem(page)).toBeVisible();
 }finally{release();}
});

test('unmounts private data on an expired schedule request without waiting for the info check',async({page})=>{
 await openSession(page);
 await page.route('**/api/info',route=>route.abort('internetdisconnected'));
 now=fixed+31*24*60*60*1000;
 const expired=page.waitForResponse(response=>response.url().includes('/api/day?')&&response.status()===401);
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expired;
 await expect(loginHeading(page)).toBeVisible();
 await expect(page.getByRole('status')).toContainText('Сеанс завершён');
 await expect(privateItem(page)).toHaveCount(0);
 await expect(page.getByRole('navigation')).toHaveCount(0);
 await expect(page).toHaveURL(address+hash);
});

test('ignores a delayed protected 401 from the previous login',async({page,context})=>{
 await openSession(page);
 let release!:()=>void, held!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const started=new Promise<void>(resolve=>{held=resolve;});
 await page.route('**/api/intake/*',async route=>{
  const response=await route.fetch();
  expect(response.status()).toBe(401);
  held();
  await gate;
  await route.fulfill({response});
 },{times:1});
 try{
  await context.clearCookies();
  await page.getByRole('button',{name:'Принял',exact:true}).click();
  await started;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(loginHeading(page)).toBeVisible();
  await submit(page);
  await expect(privateItem(page)).toBeVisible();
  const old=page.waitForResponse('**/api/intake/*');
  release();
  expect((await old).status()).toBe(401);
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await expect(privateItem(page)).toBeVisible();
  await expect(loginHeading(page)).toHaveCount(0);
 }finally{release();}
});
