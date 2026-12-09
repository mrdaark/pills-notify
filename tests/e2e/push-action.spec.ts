import {test,expect} from '@playwright/test';
import {createServer} from 'node:net';
import type {AddressInfo} from 'node:net';
import {app} from '../../src/server/app.js';
import {Store} from '../../src/server/store.js';
import {pump,type Sender} from '../../src/server/queue.js';
import {login} from './session-fixture.js';

const date='2027-01-04', at=(t:string)=>Date.parse(`${date}T${t}+03:00`), now=at('08:01:00');
const user='test', password='synthetic-notification-password';
const endpoint='https://fcm.googleapis.com/fcm/send/testing-browser';

test('closed-page worker displays a per-dose action and records just that dose after logout',async({page,context})=>{
 const db=new Store(':memory:','Europe/Moscow');
 const net=createServer();await new Promise<void>(r=>net.listen(0,'127.0.0.1',r));
 const port=(net.address() as AddressInfo).port;await new Promise<void>(r=>net.close(()=>r()));
 const address=`http://127.0.0.1:${port}`;
 const api=app(db,{origin:address,user,password,publicKey:'',staticRoot:'web/dist',now:()=>now});
 try{
  await api.listen({port,host:'127.0.0.1'});
  await login(context,address,user,password);
  await context.grantPermissions(['notifications'],{origin:address});
  for(const name of ['Альфа','Бета']){
   const spec={name,start:date,length:{kind:'days',count:1},slots:[{id:'dose',time:'08:00',dose:name==='Альфа'?'Тестовая доза':'Длинная инструкция '.repeat(20)+'Важное условие.'}]};
   const c=db.create(spec);db.revise(c.id,{spec,activate:true,effective:'today',revision:0},at('06:00:00'));
  }
  db.putSubscription({endpoint,keys:{auth:'demo',p256dh:'demo'},detailed:true},at('06:01:00'));
  await page.goto(address);
  await expect.poll(()=>page.evaluate(async()=>Boolean((await navigator.serviceWorker.getRegistration('/'))?.active))).toBe(true);
  const worker=context.serviceWorkers()[0];
  expect(worker).toBeDefined();
  await page.close();
  expect((await context.request.post(`${address}/api/auth/logout`,{headers:{origin:address}})).status()).toBe(204);
  expect((await context.request.get(`${address}/api/info`)).status()).toBe(401);
  // Chromium headless denies persistent OS notifications from a closed tab even after
  // granting permission. Stub only the native UI: real worker handlers and fetch run.
  const payloads:Parameters<Sender>[1][]=[];
  await pump(db,now,async(_s,p)=>{payloads.push(p);});
  expect(payloads).toHaveLength(2);
  const rendered=await worker.evaluate(async ([payload,long])=>{
   const scope=globalThis as unknown as {registration:ServiceWorkerRegistration;dispatchEvent(e:Event):boolean};
   let work:Promise<unknown>|undefined;
   let note:{title:string;body?:string;tag?:string;data?:unknown;actions?:unknown;close():void}|undefined;
   scope.registration.showNotification=async(title,options)=>{note={title,...options,close(){note=undefined;}};};
   const emit=async(type:string,fields:object)=>{
    work=undefined;
    scope.dispatchEvent(Object.assign(new Event(type),{...fields,waitUntil:(p:Promise<unknown>)=>{work=p;}}));
    await work;
   };
   const push=()=>emit('push',{data:{json:()=>payload}});
   const click=()=>emit('notificationclick',{action:'take',notification:note});
   await push();
   const first=note;
   await click();const afterSuccess=note?.body??null;
   await push();await click();const afterReplay=note?.body??null;
   await emit('push',{data:{json:()=>({test:true,demoAction:true,tag:'intake-test'})}});
   const demo=note;
   await emit('notificationclick',{action:'demo-take',notification:demo});
   const feedback=note?.body;
   await emit('push',{data:{json:()=>long}});
   return {title:first?.title,body:first?.body,actions:first?.actions,afterSuccess,afterReplay,
    demo:{title:demo?.title,actions:demo?.actions,feedback},long:note};
  },payloads);
  expect(rendered).toMatchObject({title:'Альфа',body:'08:00 · Тестовая доза',actions:[{action:'take',title:'Принял'}],afterSuccess:null,afterReplay:'Отметка не подтверждена. Открой расписание и проверь её.',
   demo:{title:'Тестовый приём',actions:[{action:'demo-take',title:'Принял'}],feedback:'Кнопка работает. Расписание не изменилось.'}});
  expect(rendered.long).toMatchObject({title:'Бета',body:'08:00 · Открой расписание, чтобы прочитать инструкцию.',data:{route:`/#/today?date=${date}`}});
  expect(rendered.long).not.toHaveProperty('actions');
  expect(rendered.long?.data).not.toHaveProperty('token');
  expect(db.day(date).map(e=>e.mark)).toEqual(['taken',null]);
  expect(context.pages()).toHaveLength(0);
 }finally{await api.close();db.raw.close();}
});
