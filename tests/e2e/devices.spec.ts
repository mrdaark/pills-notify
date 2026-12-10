import {expect,test} from '@playwright/test';
import type {AddressInfo} from 'node:net';
import {app} from '../../src/server/app.js';
import {Store} from '../../src/server/store.js';
import {login} from './session-fixture.js';

const credentials={username:'test',password:'synthetic-devices-check'};
const fixed=Date.parse('2027-01-04T06:00:00+03:00');
const device=(platform:string)=>({endpoint:`https://fcm.googleapis.com/fcm/send/testing-${platform}`,keys:{auth:'demo',p256dh:'demo'},deviceName:platform,detailed:platform==='Android'});

test('removes a selected device and confirms full revocation before signing out',async({page,context,browser})=>{
 const db=new Store(':memory:','Europe/Moscow');
 // Reserve the ephemeral listener once to construct the matching application Origin.
 const probe=app(db,{origin:'http://127.0.0.1:8080',user:credentials.username,password:credentials.password,publicKey:'demo',now:()=>fixed});
 let api:ReturnType<typeof app>|undefined;
 const other=await browser.newContext();
 try{
  await probe.listen({port:0,host:'127.0.0.1'});
  const port=(probe.server.address() as AddressInfo).port;
  await probe.close();
  const origin=`http://127.0.0.1:${port}`;
  api=app(db,{origin,user:credentials.username,password:credentials.password,publicKey:'demo',staticRoot:'web/dist',now:()=>fixed});
  await api.listen({port,host:'127.0.0.1'});
  db.putSubscription(device('Android'),fixed-1000);db.putSubscription(device('Linux'),fixed);
  await login(context,origin,credentials.username,credentials.password);
  await login(other,origin,credentials.username,credentials.password);
  await page.goto(`${origin}/#/notifications`);
  const devices=page.getByRole('region',{name:'Подключённые устройства'});
  const remote=devices.getByRole('listitem').filter({hasText:'Android'});
  await expect(remote).toContainText('Подробные');
  page.once('dialog',dialog=>dialog.accept());
  await remote.getByRole('button',{name:'Отключить',exact:true}).click();
  await expect(remote).toHaveCount(0);
  expect(db.subscription(device('Android').endpoint)).toBeUndefined();
  expect(db.subscription(device('Linux').endpoint)).toBeDefined();
  const revoke=devices.getByRole('button',{name:'Завершить все сеансы и отключить все устройства'});
  page.once('dialog',dialog=>dialog.dismiss());
  await revoke.click();
  await expect(devices.getByText('Linux')).toBeVisible();
  expect((await other.request.get(`${origin}/api/info`)).status()).toBe(200);
  page.once('dialog',dialog=>dialog.accept());
  await revoke.click();
  await expect(page.getByRole('heading',{name:'Вход',exact:true})).toBeVisible();
  expect(db.subscription(device('Linux').endpoint)).toBeUndefined();
  expect((await other.request.get(`${origin}/api/info`)).status()).toBe(401);
 }finally{await probe.close();await other.close();await api?.close();db.raw.close();}
});
