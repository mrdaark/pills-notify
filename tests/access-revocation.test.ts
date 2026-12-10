import {expect,it} from 'vitest';
import {app} from '../src/server/app.js';
import {pump,type Sender} from '../src/server/queue.js';
import {Store} from '../src/server/store.js';

const origin='https://demo.example.test',user='demo', password='synthetic-revocation-password';
const day='2027-01-04', at=(time:string)=>Date.parse(`${day}T${time}Z`);
const device=(marker:string)=>({endpoint:`https://fcm.googleapis.com/fcm/send/testing-${marker}`,keys:{auth:Buffer.alloc(16,87).toString('base64url'),p256dh:Buffer.concat([Buffer.of(4),Buffer.alloc(64,23)]).toString('base64url')},detailed:true});
function fixture(){
 const db=new Store(':memory:','UTC');let now=at('07:00');
 const row=db.create({name:'Демо',start:day,length:{kind:'days',count:1},slots:[{id:'one',time:'08:00',dose:'Тест'},{id:'two',time:'09:00',dose:'Тест'}]});
 db.revise(row.id,{spec:row.spec,activate:true,effective:'today',revision:0},at('06:00'));
 const sent:Parameters<Sender>[1][]=[];
 const send:Sender=async(_sub,payload)=>{sent.push(payload);};
 const start=(secret=password)=>app(db,{origin,user,password:secret,publicKey:'demo',send,now:()=>now});
 const first=start();
 const login=async (server=first,secret=password)=>{
  const r=await server.inject({method:'POST',url:'/api/auth/login',headers:{origin},payload:{username:user,password:secret,remember:true}});
  expect(r.statusCode).toBe(200);return String(r.headers['set-cookie']).split(';')[0];
 };
 return {db,first,start,login,send,sent,clock:(value:string)=>now=at(value)};
}

it('revokes old quick actions and all future delivery on password rotation, but not on ordinary logout',async()=>{
 const {db,first,start,login,send,sent,clock}=fixture();
 const subscription=device('lost');
 let rotated:ReturnType<typeof app>|undefined;
 try{
  const old=await login();db.putSubscription(subscription,at('07:00'));
  await pump(db,clock('08:00'),send);
  const token=sent[0]?.dose?.token;
  expect(token).toBeDefined();
  expect((await first.inject({method:'POST',url:'/api/auth/logout',headers:{origin,cookie:old}})).statusCode).toBe(204);
  expect(db.subscription(subscription.endpoint)?.detailed).toBe(true);
  expect(db.raw.prepare('SELECT count(*) FROM push_actions').pluck().get()).toBe(1);
  const active=await login();
  rotated=start('new-synthetic-revocation-password');
  expect((await rotated.inject({url:'/api/info',headers:{cookie:active}})).statusCode).toBe(401);
  expect((await rotated.inject({method:'POST',url:'/api/push/action/take',headers:{origin},payload:{token}})).statusCode).toBe(409);
  expect(db.day(day)[0].mark).toBeNull();
  expect(db.subscription(subscription.endpoint)).toBeUndefined();
  await pump(db,clock('09:00'),send);
  expect(sent).toHaveLength(1);
 }finally{await rotated?.close();await first.close();db.raw.close();}
});

it('lists safe device descriptors and remotely removes only the chosen subscription',async()=>{
 const {db,first,login,send,sent,clock}=fixture();
 const lost=device('lost'),other=device('current');
 try{
  const cookie=await login(),headers={origin,cookie};
  db.putSubscription(lost,at('07:00'));db.putSubscription(other,at('07:01'));
  await pump(db,clock('08:00'),send);
  const response=await first.inject({url:'/api/push/devices',headers});
  expect((await first.inject('/api/push/devices')).statusCode).toBe(401);
  expect(response.statusCode).toBe(200);
  expect(response.body).not.toContain(lost.endpoint);expect(response.body).not.toContain(lost.keys.auth);
  const list=response.json();expect(list).toHaveLength(2);
  const descriptor=list.find((d:{createdAt:string})=>d.createdAt===new Date(at('07:00')).toISOString());
  expect(descriptor).toMatchObject({id:expect.stringMatching(/^[a-f0-9]{64}$/u),detailed:true});
  const path=`/api/push/devices/${descriptor.id}`;
  expect((await first.inject({method:'DELETE',url:path,headers:{cookie,origin:'https://other.example.test'}})).statusCode).toBe(403);
  expect((await first.inject({method:'DELETE',url:path,headers})).statusCode).toBe(204);
  expect((await first.inject({method:'DELETE',url:path,headers})).statusCode).toBe(204);
  expect(db.subscription(lost.endpoint)).toBeUndefined();
  expect(db.subscription(other.endpoint)).toBeDefined();
  // A delayed privacy write must not re-enroll a revoked device.
  expect((await first.inject({method:'POST',url:'/api/push/subscriptions',headers,payload:lost})).statusCode).toBe(409);
  expect(db.subscription(lost.endpoint)).toBeUndefined();
  expect(db.raw.prepare('SELECT count(*) FROM push_actions').pluck().get()).toBe(1);
  await pump(db,clock('09:00'),send);expect(sent).toHaveLength(3);
 }finally{await first.close();db.raw.close();}
});

it.each(['create','edit','mark'] as const)('rejects a protected %s write paused before the handler when access is revoked',async kind=>{
 const {db,first,login,clock}=fixture();
 const course=db.list()[0];
 const event=db.day(day)[0];
 const draft={...course.spec,name:'Не должно записаться'};
 const input=kind==='create'?{method:'POST' as const,url:'/api/courses',payload:draft}:
  kind==='edit'?{method:'PUT' as const,url:`/api/courses/${course.id}`,payload:{spec:draft,activate:false,revision:course.revision,effective:'tomorrow'}}:
  {method:'PUT' as const,url:`/api/intake/${event.id}`,payload:{status:'taken',version:event.version,markRevision:event.markRevision}};
 let resume!:()=>void, paused!:()=>void;
 const hold=new Promise<void>(r=>{resume=r;}), waiting=new Promise<void>(r=>{paused=r;});
 first.addHook('preHandler',async req=>{if(req.headers['x-test-hold']){paused();await hold;}});
 try{
  const cookie=await login(),headers={origin,cookie};clock('08:01');
  let payload:object=input.payload;
  if(kind==='edit'){
   const preview=await first.inject({method:'POST',url:`${input.url}/preview`,headers,payload});
   expect(preview.statusCode).toBe(200);
   payload={...payload,previewToken:preview.json().previewToken};
  }
  const write=first.inject({...input,payload,headers:{...headers,'x-test-hold':'yes'}}).then(response=>response);
  await waiting;
  expect((await first.inject({method:'POST',url:'/api/auth/revoke-all',headers})).statusCode).toBe(204);
  resume();
  expect((await write).statusCode).toBe(401);
  expect(db.list().map(c=>c.spec.name)).toEqual(['Демо']);
  expect(db.day(day)[0].mark).toBeNull();
 }finally{resume();await first.close();db.raw.close();}
});

it('fully revokes every session and subscription without changing the configured credentials',async()=>{
 const {db,first,login,send,sent,clock}=fixture();
 try{
  const firstCookie=await login(),otherCookie=await login();
  db.putSubscription(device('lost'),at('07:00'));
  await pump(db,clock('08:00'),send);
  const revoke=(cookie:string,source=origin)=>first.inject({method:'POST',url:'/api/auth/revoke-all',headers:{cookie,origin:source}});
  expect((await revoke('')).statusCode).toBe(401);
  expect((await revoke(firstCookie,'https://other.example.test')).statusCode).toBe(403);
  const done=await revoke(firstCookie);
  expect(done.statusCode).toBe(204);expect(done.headers['set-cookie']).toMatch(/Max-Age=0/u);
  for(const cookie of [firstCookie,otherCookie])expect((await first.inject({url:'/api/info',headers:{cookie}})).statusCode).toBe(401);
  expect(db.raw.prepare('SELECT count(*) FROM subscriptions').pluck().get()).toBe(0);
  const token=sent[0]?.dose?.token;expect(token).toBeDefined();
  expect((await first.inject({method:'POST',url:'/api/push/action/take',headers:{origin},payload:{token}})).statusCode).toBe(409);
  expect(db.list()).toHaveLength(1);
  expect(await login()).toMatch(/^__Host-/u);
 }finally{await first.close();db.raw.close();}
});
