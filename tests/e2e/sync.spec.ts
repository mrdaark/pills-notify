import {expect,test} from '@playwright/test';
import type { AddressInfo } from 'node:net';
import {app} from '../../src/server/app.js';
import {Store} from '../../src/server/store.js';
import {login} from './session-fixture.js';
const day='2027-01-04';
const now=Date.parse(day+'T05:00:00+03:00');
const pw='synthetic-sync-verification';
test('refreshes a second tab on focus, visibility, reconnect and the visible polling interval',async({browser})=>{
 const db=new Store(':memory:','Europe/Moscow');
 const spec={name:'Демо',start:day,length:{kind:'days',count:2},slots:[{id:'a',time:'08:00',dose:'Первая доза'}]};
 const c=db.create(spec);
 db.revise(c.id,{spec,activate:true,effective:'today',revision:0},now);
 // The port is known before setting the exact write origin, even without an external server.
 const net=await import('node:net');
 const probe=net.createServer(); await new Promise<void>(r=>probe.listen(0,'127.0.0.1',r));
 const port=(probe.address() as AddressInfo).port; await new Promise<void>((r,j)=>probe.close(e=>e?j(e):r()));
 const address=`http://127.0.0.1:${port}`;
 const server=app(db,{origin:address,user:'tester',password:pw,publicKey:'',staticRoot:'web/dist',now:()=>now});
 await server.listen({port,host:'127.0.0.1'});
 const context=await browser.newContext();
 try{
  await login(context,address,'tester',pw);
  const a=await context.newPage(), b=await context.newPage();
  await a.clock.install({time:now});
  await a.goto(address); await expect(a.getByText('Первая доза')).toBeVisible();
  await b.goto(address); await b.getByRole('button',{name:'Принял',exact:true}).click();
  await expect(b.getByText('Принято',{exact:true})).toBeVisible();
  await a.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(a.getByText('Принято',{exact:true})).toBeVisible();
  await b.getByRole('button',{name:'Действия с отметкой'}).click();
  await b.getByRole('button',{name:'Отменить отметку'}).click();
  await expect(b.getByRole('button',{name:'Принял',exact:true})).toBeVisible();
  await a.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await expect(a.getByRole('button',{name:'Принял',exact:true})).toBeVisible();
  const revise=(dose:string,revision:number)=>db.revise(c.id,{spec:{...spec,slots:[{...spec.slots[0],dose}]},activate:true,effective:'today',revision},now+revision*1000);
  revise('Вторая доза',1);
  await a.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect(a.getByText('Вторая доза')).toBeVisible();
  revise('Третья доза',2);
  await a.clock.runFor(32_000);
  await expect(a.getByText('Третья доза')).toBeVisible();

  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await a.route('**/api/day?*',async route=>{
   calls++;
   if(calls===1)await gate;
   await route.continue().catch(()=>{});
  });
  try {
   await a.clock.runFor(28_000); // Second polling tick, start a slow response.
   await expect.poll(()=>calls).toBe(1);
   await expect(a.getByRole('button',{name:'Принял',exact:true})).toBeEnabled();
   revise('Четвёртая доза',3);
   await a.clock.runFor(31_000); // Third tick must not interrupt that refresh.
   expect(calls).toBe(1);
  } finally {release();}
  await expect(a.getByText('Четвёртая доза')).toBeVisible();
  await a.unroute('**/api/day?*');
  let finish!: () => void;
  const hanging = new Promise<void>(r=>{finish=r;});
  let hangingReads = 0;
  await a.route('**/api/day?*',async route=>{
   hangingReads++;
   await hanging;
   await route.continue().catch(()=>{});
  });
  try {
   await a.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await expect.poll(()=>hangingReads).toBe(1);
   await expect(a.getByRole('button',{name:'Принял',exact:true})).toBeDisabled({timeout:750});
   await a.evaluate(()=>{
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
   });
   await a.clock.runFor(46_000);
   await expect.poll(()=>hangingReads).toBe(2); // Superseded timeout starts one coalesced follow-up.
   const timeout=a.getByRole('alert').filter({hasText:'Не удалось обновить график. Сервер не ответил вовремя'});
   await expect(timeout).toHaveCount(0);
   await expect(a.getByRole('button',{name:'Принял',exact:true})).toBeDisabled();
   await a.clock.runFor(46_000);
   await expect(timeout).toBeVisible();
   await expect(a.getByRole('button',{name:'Принял',exact:true})).toBeDisabled();
  } finally {finish();}
 }finally{await context.close();await server.close();db.raw.close();}
});
