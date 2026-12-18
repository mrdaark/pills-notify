import {test,expect} from '@playwright/test';
import type {AddressInfo} from 'node:net';
import {app} from '../../src/server/app.js';
import {Store} from '../../src/server/store.js';
import {checkedSpec} from '../../src/schedule.js';
import {login} from './session-fixture.js';
declare global { interface Window { permissionRequests:number } }
const date='2027-01-04';
const fixed=Date.parse(`${date}T06:00:00+03:00`);
const pw='synthetic-browser-verification';
async function iconPixels(page:import('@playwright/test').Page,src:string){
 return page.evaluate(async src=>{
  const image=new Image();image.src=src;await image.decode();
  const canvas=document.createElement('canvas'), size=image.naturalWidth;
  canvas.width=size;canvas.height=image.naturalHeight;
  const ctx=canvas.getContext('2d')!;ctx.drawImage(image,0,0);
  const bytes=ctx.getImageData(0,0,size,canvas.height).data;
  const sample=(x:number,y:number)=>[...bytes.slice((y*size+x)*4,(y*size+x)*4+4)];
  let minAlpha=255, artRadius=0;
  for(let y=0;y<canvas.height;y++)for(let x=0;x<size;x++){
   const i=(y*size+x)*4;
   minAlpha=Math.min(minAlpha,bytes[i+3]);
   if(bytes[i+3]>=240&&Math.abs(bytes[i]-9)+Math.abs(bytes[i+1]-15)+Math.abs(bytes[i+2]-29)>65){
    artRadius=Math.max(artRadius,Math.hypot((x+.5)/size-.5,(y+.5)/canvas.height-.5));
   }
  }
  return {size,height:canvas.height,minAlpha,artRadius,corner:sample(0,0),top:sample(size/2|0,Math.floor(size/32)),
   bottom:sample(size/2|0,size-1-Math.floor(size/32)),left:sample(Math.floor(size/32),size/2|0),right:sample(size-1-Math.floor(size/32),size/2|0)};
 },src);
}
let api:ReturnType<typeof app>;let db:Store;let address:string;let now:number;
test.beforeEach(async({context})=>{
 db=new Store(':memory:','Europe/Moscow');now=fixed;
 const net= await import('node:net');
 const probe=net.createServer(); await new Promise<void>(r=>probe.listen(0,'127.0.0.1',r));
 const port=(probe.address() as AddressInfo).port; await new Promise<void>((r,j)=>probe.close(e=>e?j(e):r()));
 address=`http://127.0.0.1:${port}`;
 api=app(db,{origin:address,user:'tester',password:pw,publicKey:'',staticRoot:'web/dist',now:()=>now});
 await api.listen({port,host:'127.0.0.1'});
 await login(context,address,'tester',pw);
 for (const [name,id] of [['Альфа','a'],['Бета','b']]){
  const spec=checkedSpec({name,start:date,length:{kind:'days',count:10},slots:[{id,time:'08:00',dose:'Тестовая запись'}]},true);
  const c=db.create(spec); db.revise(c.id,{spec,activate:true,effective:'today',revision:c.revision},fixed-3_600_000);
 }
});
test.afterEach(async({context})=>{
 await context.close();
 if(api)await api.close();
 if(db?.raw.open)db.raw.close();
});
test('marks individual events from the same time and persists after reload',async({page})=>{
 await page.goto(address);
 const a=page.getByRole('article').filter({hasText:'Альфа'}), b=page.getByRole('article').filter({hasText:'Бета'});
 await a.getByRole('button',{name:'Принял',exact:true}).click();
 await expect(a.getByText('Принято',{exact:true})).toBeVisible();
 await expect(b.getByRole('button',{name:'Принял',exact:true})).toBeVisible();
 await page.reload();await expect(a.getByText('Принято',{exact:true})).toBeVisible();
 await a.getByRole('button',{name:'Действия с отметкой'}).click();
 await a.getByRole('button',{name:'Отменить отметку'}).click();await expect(a.getByRole('button',{name:'Принял',exact:true})).toBeVisible();
});
test('centers the app icon during loading without hiding existing data on refresh',async({page})=>{
 const original=db.day(date).find(row=>row.name==='Альфа')!;
 db.mark(original.id,'taken',fixed,original);
 await page.setViewportSize({width:320,height:700});
 let release!:()=>void;
 let gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route(/\/api\/(info|day|courses)(?:\?|$)/u,async route=>{await gate;await route.continue().catch(()=>{});});
 const hold=()=>{gate=new Promise<void>(resolve=>{release=resolve;});};
 const loading=page.getByRole('status',{name:'Загрузка',exact:true});
 const icon=loading.locator('img');
 try{
  await page.goto(address);
  await expect(icon).toBeVisible();
  await expect(icon).toHaveAttribute('src','/icons/tabletochki-192.png');
  await expect(icon).toHaveCSS('border-radius','0px');
  expect((await iconPixels(page,'/icons/tabletochki-192.png')).corner[3]).toBe(0);
  await expect.poll(()=>icon.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const box=await icon.boundingBox(), area=await loading.boundingBox();
  expect(box!.x+box!.width/2).toBeCloseTo(area!.x+area!.width/2,0);
  expect(box!.y+box!.height/2).toBeCloseTo(area!.y+area!.height/2,0);
  await expect(icon).not.toHaveCSS('animation-name','none');
  release();await expect(page.getByRole('heading',{name:'08:00'})).toBeVisible();
  await expect(loading).toHaveCount(0);
  for(const name of ['Курсы','История']){
   hold();await page.getByRole('link',{name,exact:true}).click();
   await expect(icon).toBeVisible();
   await page.emulateMedia({reducedMotion:'reduce'});
   await expect(icon).toHaveCSS('animation-name','none');
   release();await expect(page.getByRole('heading',{name:'Альфа',exact:true})).toBeVisible();
   await expect(loading).toHaveCount(0);
  }
  hold();
  const refreshing=page.waitForRequest(req=>req.url().includes('/api/day?'));
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await refreshing;
  await expect(page.getByRole('heading',{name:'08:00'})).toBeVisible();
  await expect(loading).toHaveCount(0);
 }finally{release();}
});
test('ignores a stale notification privacy status after saving the toggle',async({page})=>{
 const endpoint='https://fcm.googleapis.com/fcm/send/testing-browser';
 db.putSubscription({endpoint,keys:{auth:'demo',p256dh:'demo'},detailed:false},fixed);
 await page.addInitScript(endpoint=>{
  const s={endpoint,keys:{auth:'demo',p256dh:'demo'}};
  PushManager.prototype.getSubscription=async()=>({...s,toJSON:()=>s}) as unknown as PushSubscription;
 },endpoint);
 await page.route('**/api/info',async route=>{
  const response=await route.fetch();await route.fulfill({response,json:{...await response.json(),publicKey:'demo'}});
 });
 // This fixture has no push provider; use the real database for the simulated write.
 await page.route('**/api/push/subscriptions',async route=>{
  const subscription=route.request().postDataJSON();db.putSubscription(subscription,fixed);
  await route.fulfill({json:{enabled:true,detailed:db.subscription(endpoint)?.detailed}});
 });
 await page.goto(address);
 await expect.poll(()=>page.evaluate(async()=>Boolean((await navigator.serviceWorker.getRegistration('/'))?.active))).toBe(true);
 await page.getByRole('link',{name:'Уведомления',exact:true}).click();
 const control=page.getByRole('checkbox',{name:'Показывать название и дозу'});
 await expect(control).toBeVisible();await expect(control).not.toBeChecked();
 let release!:()=>void, held!:()=>void;
 const gate=new Promise<void>(r=>{release=r;}), started=new Promise<void>(r=>{held=r;});
 await page.route('**/api/push/status',async route=>{
  const response=await route.fetch();held();await gate;await route.fulfill({response});
 },{times:1});
 try{
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await started;
  await control.click();await expect(control).toBeChecked();
  expect(db.subscription(endpoint)?.detailed).toBe(true);
  const old=page.waitForResponse('**/api/push/status');release();
  expect((await (await old).json()).detailed).toBe(false);
  await page.evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
  await expect(control).toBeChecked();
 }finally{release();}
});
test('keeps the edit icon beside a long course name on a narrow phone',async({page})=>{
 const name='ОченьДлинноеДемонстрационноеНазваниеКурсаБезПробелов'.repeat(2);
 db.create({name,length:{kind:'days',count:1},slots:[]});
 await page.setViewportSize({width:320,height:700});
 await page.goto(address+'/#/courses');
 const course=page.getByRole('article').filter({hasText:name});
 const edit=course.getByRole('button',{name:'Редактировать',exact:true});
 await expect(edit).toBeVisible();await expect(edit).toHaveText('');
 const button=await edit.boundingBox(), label=await course.locator('.course-copy').boundingBox();
 expect(button?.width).toBe(44);expect(button?.height).toBe(44);
 expect(button!.x).toBeGreaterThanOrEqual(label!.x+label!.width);
 expect(button!.y).toBeLessThan(label!.y+label!.height);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
 await edit.click();await expect(page.locator('#course-editor')).toBeFocused();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
});
test('combines course filters and sorts missing dates last on a narrow phone',async({page})=>{
 const completed={name:'Янтарь',form:'capsule',start:'2026-12-01',length:{kind:'days',count:1},slots:[{id:'dose',time:'09:00',dose:'Тест'}]};
 const c=db.create(completed);db.revise(c.id,{spec:completed,activate:true,effective:'today',revision:0},fixed-3_600_000);
 db.create({name:'Дельта',form:'capsule',approvalRequired:true,length:{kind:'months',count:1},slots:[]});
 db.create({name:'Гамма',form:'tablet',start:'2027-02-01',length:{kind:'months',count:1},slots:[]});
 await page.setViewportSize({width:320,height:700});
 await page.goto(address+'/#/courses');
 await page.getByText('Фильтры и сортировка',{exact:true}).click();
 const names=page.locator('.course h2');
 await page.getByRole('combobox',{name:'Статус',exact:true}).selectOption('review');
 await page.getByRole('combobox',{name:'Форма препарата',exact:true}).selectOption('capsule');
 await page.getByRole('combobox',{name:'Тип курса',exact:true}).selectOption('months');
 await expect(names).toHaveText(['Дельта']);
 await page.getByRole('combobox',{name:'Тип курса',exact:true}).selectOption('days');
 await expect(page.getByText('Курсы не найдены')).toBeVisible();
 await page.getByRole('button',{name:'Сбросить'}).click();
 await page.getByRole('combobox',{name:'Сортировка',exact:true}).selectOption('name-asc');
 await expect(names).toHaveText(['Альфа','Бета','Гамма','Дельта','Янтарь']);
 await page.getByRole('combobox',{name:'Сортировка',exact:true}).selectOption('start-desc');
 await expect(names).toHaveText(['Гамма','Альфа','Бета','Янтарь','Дельта']);
 await page.getByRole('combobox',{name:'Статус',exact:true}).selectOption('completed');
 await expect(names).toHaveText(['Янтарь']);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
});
test('edits an active course through preview and moves only its future slot',async({page})=>{
 await page.setViewportSize({width:320,height:700});
 await page.goto(address);
 await page.getByRole('link',{name:'Курсы',exact:true}).click();
 await page.getByRole('article').filter({hasText:'Альфа'}).getByRole('button',{name:'Редактировать'}).click();
 const form=page.getByRole('button',{name:'Свечи',exact:true});
 await form.click();await expect(form).toHaveAttribute('aria-pressed','true');
 await form.click();await expect(form).toHaveAttribute('aria-pressed','false');
 await form.click();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
 await page.getByLabel('Время слота 1', {exact:true}).fill('09:00');
 await page.getByLabel('Когда применить').selectOption('today');
 const toolbar=page.getByRole('group',{name:'Действия редактора'});
 const peek=toolbar.getByRole('button',{name:'Предпросмотр'}), save=toolbar.getByRole('button',{name:'Сохранить'});
 await expect(save).toHaveText('');
 const dialog=page.getByRole('dialog',{name:'Предпросмотр изменений'});
 await peek.click();await expect(dialog.getByText(/09:00/).first()).toBeVisible();
 await expect(dialog.getByRole('img',{name:'Свечи',exact:true}).first()).toBeVisible();
 await page.keyboard.press('Escape');await expect(dialog).toBeHidden();await expect(peek).toBeFocused();
 await save.click();await expect(dialog).toBeVisible();
 const sheet=await dialog.boundingBox();
 expect(sheet!.x).toBeGreaterThanOrEqual(0);expect(sheet!.x+sheet!.width).toBeLessThanOrEqual(320);
 expect(sheet!.y+sheet!.height).toBeCloseTo(700,0);
 expect(db.day(date).map(e=>e.time)).toEqual(['08:00','08:00']);
 await dialog.getByRole('button',{name:'Сохранить расписание'}).click();
 await expect(dialog).toBeHidden();
 await page.reload();
 await page.getByText('Фильтры и сортировка',{exact:true}).click();
 await page.getByRole('combobox',{name:'Форма препарата',exact:true}).selectOption({label:'Свечи'});
 await expect(page.getByRole('heading',{level:2})).toHaveText(['Альфа']);
 await page.getByRole('link',{name:'Сегодня',exact:true}).click();
 await expect(page.getByRole('heading',{name:'09:00'})).toBeVisible();
 const row=page.getByRole('article').filter({hasText:'Альфа'});
 const icon=row.getByRole('img',{name:'Свечи',exact:true});await expect(icon).toBeVisible();
 await expect.poll(()=>icon.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
 await row.getByRole('button',{name:'Принял',exact:true}).click();
 await expect(row.getByText('Принято',{exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'08:00'})).toBeVisible();
});
test('saves an inactive draft directly from the editor toolbar',async({page})=>{
 db.create({name:'Демо черновик',length:{kind:'days',count:1},slots:[]});
 await page.goto(address+'/#/courses');
 await page.getByRole('article').filter({hasText:'Демо черновик'}).getByRole('button',{name:'Редактировать'}).click();
 const editor=page.locator('#course-editor');
 await editor.getByRole('textbox',{name:'Название',exact:true}).fill('Переименованный черновик');
 await editor.getByRole('button',{name:'Сохранить',exact:true}).click();
 await expect(editor).toBeHidden();
 await expect(page.getByRole('dialog')).toHaveCount(0);
 await expect(page.getByRole('heading',{name:'Переименованный черновик'})).toBeVisible();
 expect(db.list().find(c=>c.spec.name==='Переименованный черновик')?.active).toBe(false);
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
 expect(manifest).toMatchObject({name:'Таблеточки',id:'/',display:'standalone',theme_color:'#090f1d',background_color:'#090f1d'});
 expect(manifest.icons.map(({purpose,sizes}:{purpose:string;sizes:string})=>({purpose,sizes}))).toEqual([
  {purpose:'any',sizes:'192x192'},{purpose:'any',sizes:'512x512'},
  {purpose:'maskable',sizes:'192x192'},{purpose:'maskable',sizes:'512x512'},
 ]);
 for(const icon of manifest.icons){
  const response=await page.request.get(new URL(icon.src,address).href);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toBe('image/png');
  const {size,height,minAlpha,artRadius,corner,top,bottom,left,right}=await iconPixels(page,icon.src);
  expect(icon.sizes).toBe(`${size}x${height}`);
  if(icon.purpose==='maskable'){
   expect(minAlpha).toBe(255);
   for(const pixel of [corner,top,bottom,left,right])expect(pixel).toEqual([9,15,29,255]);
   // The logo fills most of the canvas while staying inside the circle
   // guaranteed by the manifest spec. No separate padded foreground layer.
   expect(artRadius).toBeGreaterThan(.37);
   expect(artRadius).toBeLessThanOrEqual(.40);
  }else{
   expect(corner[3]).toBe(0);
   for(const edge of [top,bottom,left,right])expect(edge[3]).toBeGreaterThan(240);
  }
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
 await expect(a.getByText('Принято',{exact:true})).toBeVisible();
 await expect(a.getByRole('button',{name:'Отменить отметку'})).toBeHidden();
 await a.getByRole('button',{name:'Действия с отметкой'}).click();
 await a.getByRole('button',{name:'Отменить отметку'}).click();
 await expect(take).toBeFocused();
});
test('shows selected forms on Today for past slots and marks without changing history',async({page})=>{
 const legacy={name:'Гамма',injection:true,start:date,length:{kind:'days',count:2},slots:[{id:'dose',time:'08:00',dose:'Тест'}]};
 const course=db.create(legacy);db.revise(course.id,{spec:legacy,activate:true,effective:'today',revision:0},fixed-3_600_000);
 const courses=db.list(fixed);
 const original=db.day(date).find(e=>e.name==='Альфа')!;
 now=original.at+60_000;
 db.mark(original.id,'taken',original.at+1,original);
 for(const c of courses){
  const spec={...c.spec,form:c.spec.name==='Альфа'?'capsule':'tablet'};
  db.revise(c.id,{spec,activate:true,effective:'tomorrow',revision:c.revision},now);
 }
 await page.goto(address);
 const a=page.getByRole('article').filter({hasText:'Альфа'}), b=page.getByRole('article').filter({hasText:'Бета'});
 await expect(a.getByRole('img',{name:'Капсула',exact:true})).toBeVisible();
 await expect(a.getByText('Принято',{exact:true})).toBeVisible();
 await expect(b.getByRole('img',{name:'Таблетка',exact:true})).toBeVisible();
 await expect(b.getByRole('button',{name:'Принял',exact:true})).toBeVisible();
 const c=page.getByRole('article').filter({hasText:'Гамма'});
 await expect(c.getByRole('img',{name:'Инъекция',exact:true})).toBeVisible();
 await expect(c.getByRole('button',{name:'Введено',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Следующий день',exact:true}).click();
 await expect(page.getByLabel('Дата',{exact:true})).toHaveValue('2027-01-05');
 await expect(a.getByRole('img',{name:'Капсула',exact:true})).toBeVisible();
 await expect(a.getByRole('button',{name:'Принял',exact:true})).toBeVisible();
 await expect(b.getByRole('img',{name:'Таблетка',exact:true})).toBeVisible();
 await expect(c.getByRole('img',{name:'Таблетка',exact:true})).toBeVisible();
 await page.getByRole('link',{name:'История',exact:true}).click();
 await expect(a.getByRole('img',{name:'Форма не указана',exact:true})).toBeVisible();
 await expect(a.getByText('Принято',{exact:true})).toBeVisible();
 await expect(b).toHaveCount(0);
 expect(db.day(date).map(e=>[e.version,e.form,e.mark])).toEqual([[1,'unknown','taken'],[1,'unknown',null],[1,'injection',null]]);
});
test.describe('History journal',()=>{
 test.use({timezoneId:'UTC'});
 test('shows only today’s recorded statuses without Today’s edit controls',async({page})=>{
  now=Date.parse(`${date}T09:00:00+03:00`);
  await page.clock.install({time:now});
  const spec={name:'Гамма',start:date,length:{kind:'days',count:1},slots:[{id:'dose',time:'08:00',dose:'Тест'}]};
  const course=db.create(spec);db.revise(course.id,{spec,activate:true,effective:'today',revision:course.revision},fixed);
  const a=db.day(date).find(row=>row.name==='Альфа')!, c=db.day(date).find(row=>row.name==='Гамма')!;
  const stamp=Date.parse(`${date}T08:04:00+03:00`);
  db.mark(a.id,'taken',stamp,a);db.mark(c.id,'skipped',stamp,c);
  await page.goto(address);
  const alpha=page.getByRole('article').filter({hasText:'Альфа'}), beta=page.getByRole('article').filter({hasText:'Бета'});
  const gamma=page.getByRole('article').filter({hasText:'Гамма'});
  await expect(beta.getByRole('button',{name:'Принял',exact:true})).toBeEnabled();
  await expect(beta.getByRole('button',{name:'Пропустил',exact:true})).toBeEnabled();
  await expect(alpha.getByRole('button',{name:'Действия с отметкой'})).toBeEnabled();
  await page.getByRole('link',{name:'История',exact:true}).click();
  await expect(page.getByRole('heading',{name:'История'})).toBeVisible();
  await expect(page.getByLabel('Дата',{exact:true})).toHaveValue(date);
  await expect(alpha.getByText('Принято',{exact:true})).toBeVisible();
  await expect(gamma.getByText('Пропущено',{exact:true})).toBeVisible();
  await expect(beta).toHaveCount(0);
  await expect(page.getByRole('article').getByRole('button')).toHaveCount(0);
  await expect(alpha.locator('time')).toHaveText(/08:04/);
  await expect(alpha.locator('time')).toHaveAttribute('datetime',new Date(stamp).toISOString());
  await page.getByRole('link',{name:'Сегодня',exact:true}).click();
  await expect(beta.getByRole('button',{name:'Принял',exact:true})).toBeEnabled();
  await expect(alpha.getByRole('button',{name:'Действия с отметкой'})).toBeEnabled();
 });
 test('selects a different recorded day and shows an empty state for an unmarked schedule',async({page})=>{
  const previousDate='2027-01-03', nextDate='2027-01-05';
  const spec={name:'Вчерашняя запись',start:previousDate,length:{kind:'days',count:1},slots:[{id:'dose',time:'20:00',dose:'Тест'}]};
  const course=db.create(spec);db.revise(course.id,{spec,activate:true,effective:'today',revision:course.revision},fixed);
  const previous=db.day(previousDate).find(row=>row.courseId===course.id)!;
  db.mark(previous.id,'taken',previous.at+60_000,previous);
  const today=db.day(date).find(row=>row.name==='Альфа')!;
  db.mark(today.id,'taken',fixed,today);
  await page.goto(address+'/#/history');
  const picker=page.getByLabel('Дата',{exact:true});
  await expect(page.getByRole('heading',{name:'Альфа',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Следующий день',exact:true}).click();
  await expect(picker).toHaveValue(nextDate);
  await expect(page.getByRole('heading',{name:'Нет отметок',exact:true})).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(0);
  await picker.fill(previousDate);
  await expect(page.getByRole('heading',{name:spec.name,exact:true})).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(page.getByRole('article').getByText('Принято',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Следующий день',exact:true}).click();
  await expect(picker).toHaveValue(date);
  await expect(page.getByRole('heading',{name:'Альфа',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Предыдущий день',exact:true}).click();
  await expect(picker).toHaveValue(previousDate);
  await expect(page.getByRole('heading',{name:spec.name,exact:true})).toBeVisible();
 });
});
test('keeps short status badges beside the menu regardless of dose length',async({page})=>{
 const entries=[['Гамма','tablet','Тест','taken','Принято'],['Дельта','injection','Длинная тестовая инструкция '.repeat(5),'taken','Введено'],['Эпсилон','tablet','Демо','skipped','Пропущено']] as const;
 for(const [name,form,dose,status] of entries){
  const spec={name,form,start:date,length:{kind:'days',count:1},slots:[{id:'dose',time:'08:00',dose}]};
  const c=db.create(spec);db.revise(c.id,{spec,activate:true,effective:'today',revision:0},fixed-3_600_000);
  const row=db.day(date).find(e=>e.courseId===c.id)!;db.mark(row.id,status,row.at+1,row);
 }
 await page.setViewportSize({width:320,height:700});
 await page.goto(address);
 let right:number|undefined;
 for(const [name,,,,label] of entries){
  const row=page.getByRole('article').filter({hasText:name});
  const badge=row.locator('.intake-status');
  await expect(badge).toHaveText(label);
  await expect(badge.locator('svg')).toHaveCount(1);
  const bounds=await badge.boundingBox(), menu=await row.getByRole('button',{name:'Действия с отметкой'}).boundingBox();
  expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(menu!.x);
  expect(bounds!.y+bounds!.height/2).toBeCloseTo(menu!.y+menu!.height/2,0);
  if(right===undefined)right=bounds!.x+bounds!.width;
  else expect(bounds!.x+bounds!.width).toBeCloseTo(right,0);
 }
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
});
test('keeps marks available during polling but locks them through a write and its readback',async({page})=>{
 await page.clock.install({time:fixed});
 await page.goto(address);
 const a=page.getByRole('article').filter({hasText:'Альфа'});
 const take=a.getByRole('button',{name:'Принял',exact:true});
 await expect(take).toBeEnabled();
 let reads=0, writes=0, unblockPoll!:()=>void, unblockWrite!:()=>void, unblockReadback!:()=>void;
 const poll=new Promise<void>(r=>{unblockPoll=r;}), write=new Promise<void>(r=>{unblockWrite=r;}), readback=new Promise<void>(r=>{unblockReadback=r;});
 await page.route('**/api/day?*',async route=>{
  const gate=++reads===1?poll:readback;
  await gate;await route.continue().catch(()=>{});
 });
 await page.route('**/api/intake/**',async route=>{writes++;await write;await route.continue();});
 try{
  await page.clock.runFor(30_000);
  await expect.poll(()=>reads).toBe(1);
  await expect(take).toBeEnabled({timeout:750});
  await take.click();await expect.poll(()=>writes).toBe(1);
  await expect(take).toBeDisabled();
  unblockPoll();unblockWrite();
  await expect.poll(()=>reads).toBe(2);
  await expect(a.getByRole('button').first()).toBeDisabled();
  unblockReadback();
  await expect(a.getByText('Принято',{exact:true})).toBeVisible();
  await expect(a.getByRole('button',{name:'Действия с отметкой'})).toBeEnabled();
 }finally{unblockPoll();unblockWrite();unblockReadback();}
});
test('requires a successful readback after an outage or failed refresh',async({page,context})=>{
 await page.goto(address);
 const take=page.getByRole('article').filter({hasText:'Альфа'}).getByRole('button',{name:'Принял',exact:true});
 await expect(take).toBeEnabled();
 await context.setOffline(true);
 await expect(page.getByText(/Нет сети/)).toBeVisible();await expect(take).toBeDisabled();
 let reads=0, allowFailure!:()=>void, allowRecovery!:()=>void;
 const failure=new Promise<void>(r=>{allowFailure=r;}), recovery=new Promise<void>(r=>{allowRecovery=r;});
 await page.route('**/api/day?*',async route=>{
  if(++reads===1){await failure;await route.fulfill({status:503,json:{error:'Временная ошибка.'}});}
  else{await recovery;await route.continue().catch(()=>{});}
 });
 try{
  await context.setOffline(false);await expect.poll(()=>reads).toBe(1);
  await expect(take).toBeDisabled();allowFailure();
  const alert=page.getByRole('alert').filter({hasText:'Не удалось обновить график.'});
  await expect(alert).toBeVisible();await expect(take).toBeDisabled();
  await alert.getByRole('button',{name:'Повторить'}).click();await expect.poll(()=>reads).toBe(2);
  await expect(take).toBeDisabled();allowRecovery();
  await expect(take).toBeEnabled();
 }finally{allowFailure();allowRecovery();}
});
test('does not trust a pre-outage response after reconnecting in a hidden tab',async({page})=>{
 await page.goto(address);
 const take=page.getByRole('article').filter({hasText:'Альфа'}).getByRole('button',{name:'Принял',exact:true});
 await expect(take).toBeEnabled();
 let reads=0, captured=false, allowOld!:()=>void, allowFresh!:()=>void;
 const old=new Promise<void>(r=>{allowOld=r;}), fresh=new Promise<void>(r=>{allowFresh=r;});
 await page.route('**/api/day?*',async route=>{
  if(++reads===1){const response=await route.fetch();captured=true;await old;await route.fulfill({response}).catch(()=>{});}
  else{await fresh;await route.continue().catch(()=>{});}
 });
 try{
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect.poll(()=>captured).toBe(true);
  // Hold a real response across a simulated network transition without aborting it in Chromium.
  await page.evaluate(()=>{
   Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
   Object.defineProperty(navigator,'onLine',{configurable:true,value:false});window.dispatchEvent(new Event('offline'));
   Object.defineProperty(navigator,'onLine',{configurable:true,value:true});window.dispatchEvent(new Event('online'));
  });
  await expect(take).toBeDisabled();
  const delivered=page.waitForResponse('**/api/day?*');allowOld();await delivered;
  await page.evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
  await page.evaluate(()=>{
   Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});
   document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(()=>reads).toBe(2);
  await expect(take).toBeDisabled({timeout:750});allowFresh();
  await expect(take).toBeEnabled();
 }finally{allowOld();allowFresh();}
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
  await expect(updated.getByText('Принято',{exact:true})).toBeVisible();
  await page.bringToFront();
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  allowFirst();
  await expect.poll(()=>followup).toBe(2);
  await expect(a.getByRole('button',{name:'Принял',exact:true})).toBeDisabled();
  allowFollowup();
  await expect(a.getByText('Принято',{exact:true})).toBeVisible();
  await b.close();
 }finally{allowFirst();allowFollowup();}
});
