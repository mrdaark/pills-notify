import {randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {app} from '../src/server/app.js';
import {pump,type Sender} from '../src/server/queue.js';
import {Store} from '../src/server/store.js';

const origin='https://demo.example.test',user='demo', password='synthetic-revocation-password';
const day='2027-01-04', at=(time:string)=>Date.parse(`${day}T${time}Z`);
const revokePath='/api/auth/revoke-all';
const info=(server:ReturnType<typeof app>,cookie:string)=>server.inject({url:'/api/info',headers:{cookie}});
async function operation(server:ReturnType<typeof app>,cookie:string){
 const session=await info(server,cookie);
 expect(session.statusCode).toBe(200);
 const {sessionTag,scope}=session.json<{sessionTag:string;scope:string}>();
 return {payload:{operationId:randomUUID(),sessionTag},scope};
}
const revoke=(server:ReturnType<typeof app>,payload:object,cookie?:string,source=origin)=>server.inject({
 method:'POST',url:revokePath,headers:{origin:source,...(cookie?{cookie}:{})},payload,
});
const receiptValue=(db:Store)=>db.raw.prepare("SELECT value FROM settings WHERE key='auth_revoke_receipts'").pluck().get() as string|undefined;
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
  expect((await first.inject({method:'POST',url:revokePath,headers})).statusCode).toBe(204);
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
  const {payload,scope}=await operation(first,firstCookie);
  db.putSubscription(device('lost'),at('07:00'));
  await pump(db,clock('08:00'),send);
  expect((await revoke(first,payload)).statusCode).toBe(401);
  expect((await revoke(first,payload,otherCookie)).statusCode).toBe(401);
  expect((await revoke(first,payload,firstCookie,'https://other.example.test')).statusCode).toBe(403);
  const done=await revoke(first,payload,firstCookie);
  expect(done.statusCode).toBe(200);expect(done.headers['set-cookie']).toBeUndefined();
  expect(done.json()).toEqual({revokedScope:scope});
  for(const cookie of [firstCookie,otherCookie])expect((await first.inject({url:'/api/info',headers:{cookie}})).statusCode).toBe(401);
  expect(db.raw.prepare('SELECT count(*) FROM subscriptions').pluck().get()).toBe(0);
  const token=sent[0]?.dose?.token;expect(token).toBeDefined();
  expect((await first.inject({method:'POST',url:'/api/push/action/take',headers:{origin},payload:{token}})).statusCode).toBe(409);
  expect(db.list()).toHaveLength(1);
  expect((await operation(first,await login())).scope).not.toBe(scope);
 }finally{await first.close();db.raw.close();}
});

it('confirms exact retries across app instances without revoking a new login or push state',async()=>{
 const {db,first,start,login,clock}=fixture();
 let second:ReturnType<typeof app>|undefined;
 try{
  clock('09:00');
  const old=await login(),{payload,scope}=await operation(first,old);
  const responses=await Promise.all([revoke(first,payload,old),revoke(first,payload,old)]);
  for(const response of responses){
   expect(response.statusCode).toBe(200);
   expect(response.json()).toEqual({revokedScope:scope});
   expect(response.headers['set-cookie']).toBeUndefined();
  }
  const stored=receiptValue(db);
  expect(stored).toBeDefined();
  expect(stored).not.toContain(payload.operationId);
  expect(stored).not.toContain(payload.sessionTag);
  second=start();
  const installed=await login(second), current=await operation(second,installed);
  const fresh=device('fresh');
  db.putSubscription(fresh,clock('09:00'));
  const action=db.issuePushAction(fresh.endpoint,db.day(day)[1],at('09:00'))!;
  for(const cookie of [old,undefined,installed]){
   const replay=await revoke(second,payload,cookie);
   expect(replay.statusCode).toBe(200);
   expect(replay.json()).toEqual({revokedScope:scope});
   expect(replay.headers['set-cookie']).toBeUndefined();
  }
  expect((await revoke(second,payload,undefined,'https://other.example.test')).statusCode).toBe(403);
  expect((await second.inject({method:'POST',url:revokePath,payload})).statusCode).toBe(403);
  expect((await revoke(second,{...payload,operationId:randomUUID()},installed)).statusCode).toBe(401);
  expect((await revoke(second,{...payload,sessionTag:current.payload.sessionTag},installed)).statusCode).toBe(409);
  expect((await info(second,installed)).json()).toMatchObject({scope:current.scope,sessionTag:current.payload.sessionTag});
  expect(db.subscription(fresh.endpoint)).toBeDefined();
  expect((await second.inject({method:'POST',url:'/api/push/action/take',headers:{origin},payload:{token:action}})).statusCode).toBe(204);
 }finally{await second?.close();await first.close();db.raw.close();}
});

it('does not interpret malformed modern requests as legacy revocations',async()=>{
 const {db,first,login}=fixture();
 try{
  const cookie=await login(),{payload}=await operation(first,cookie);
  for(const body of [{},{operationId:payload.operationId},{...payload,operationId:'not-a-uuid'},
   {...payload,sessionTag:payload.sessionTag+'\n'},{...payload,extra:true},[]]){
   expect((await revoke(first,body,cookie)).statusCode).toBe(400);
  }
  expect((await first.inject({method:'POST',url:revokePath,headers:{origin,cookie,'content-type':'application/json'},payload:'null'})).statusCode).toBe(400);
  expect((await info(first,cookie)).statusCode).toBe(200);
  expect(receiptValue(db)).toBeUndefined();
 }finally{await first.close();db.raw.close();}
});

it('accepts a legacy bodyless request only while its cookie is valid',async()=>{
 const {db,first,login}=fixture();
 try{
  const cookie=await login(),{scope}=await operation(first,cookie);
  const legacy=(cookie?:string)=>first.inject({method:'POST',url:revokePath,headers:{origin,...(cookie?{cookie}:{})}});
  expect((await legacy()).statusCode).toBe(401);
  const done=await legacy(cookie);
  expect(done.statusCode).toBe(204);expect(done.body).toBe('');expect(done.headers['set-cookie']).toBeUndefined();
  expect((await legacy(cookie)).statusCode).toBe(401);
  expect(receiptValue(db)).toBeUndefined();
  expect((await operation(first,await login())).scope).not.toBe(scope);
 }finally{await first.close();db.raw.close();}
});

it('expires and prunes a receipt without extending it on replay or touching newer access',async()=>{
 const {db,first,login,clock}=fixture();
 try{
  const original=await login(),{payload,scope}=await operation(first,original);
  expect((await revoke(first,payload,original)).statusCode).toBe(200);
  const fresh=await login();
  clock('07:04:59');
  expect((await revoke(first,payload)).json()).toEqual({revokedScope:scope});
  clock('07:05');
  const expired=await revoke(first,payload,fresh);
  expect(expired.statusCode).toBe(401);expect(expired.headers['set-cookie']).toBeUndefined();
  expect(receiptValue(db)).toBeUndefined();
  expect((await info(first,fresh)).statusCode).toBe(200);
 }finally{await first.close();db.raw.close();}
});

it('bounds receipt storage while retaining the newest operations',async()=>{
 const {db,first,login}=fixture();
 try{
  const inputs=[];
  for(let i=0;i<65;i++){
   const cookie=await login(),{payload}=await operation(first,cookie);
   inputs.push(payload);
   expect((await revoke(first,payload,cookie)).statusCode).toBe(200);
  }
  expect(JSON.parse(receiptValue(db)!)).toHaveLength(64);
  expect((await revoke(first,inputs[0])).statusCode).toBe(401);
  expect((await revoke(first,inputs.at(-1)!)).statusCode).toBe(200);
 }finally{await first.close();db.raw.close();}
});

it('rolls back access and scope changes when the receipt write fails',async()=>{
 const {db,first,login}=fixture();
 try{
  const cookie=await login(),{payload,scope}=await operation(first,cookie), sub=device('rollback');
  db.putSubscription(sub,at('07:00'));
  db.raw.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON settings WHEN NEW.key='auth_revoke_receipts'
   BEGIN SELECT RAISE(ABORT,'test receipt failure'); END`);
  expect((await revoke(first,payload,cookie)).statusCode).toBe(500);
  expect((await info(first,cookie)).json()).toMatchObject({scope,sessionTag:payload.sessionTag});
  expect(db.subscription(sub.endpoint)).toBeDefined();
  expect((await revoke(first,payload)).statusCode).toBe(401);
  db.raw.exec('DROP TRIGGER fail_receipt');
  expect((await revoke(first,payload,cookie)).json()).toEqual({revokedScope:scope});
 }finally{await first.close();db.raw.close();}
});
