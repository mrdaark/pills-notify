import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect, it} from 'vitest';
import {app} from '../src/server/app.js';
import {Store} from '../src/server/store.js';

const origin='https://demo.example.test', username='demo', password='synthetic-example-password';
const time=Date.parse('2027-01-04T06:00:00Z'), hour=3_600_000;
const start=(db:Store, now=()=>time, options={origin,password})=>app(db,{...options,user:username,publicKey:'',now,staticRoot:'web/public'});
const login=(server:ReturnType<typeof app>,remember=true,secret=password,source=origin)=>server.inject({method:'POST',url:'/api/auth/login',headers:{origin:source},payload:{username,password:secret,remember}});
const cookie=(r:Awaited<ReturnType<typeof login>>)=>String(r.headers['set-cookie']).split(';')[0];
const info=(server:ReturnType<typeof app>,value:string)=>server.inject({url:'/api/info',headers:{cookie:value}});

it('serves the PWA shell assets before login but does not accept Basic for private API',async()=>{
 const db=new Store(':memory:','UTC'), server=start(db);
 try{
  expect((await server.inject('/sw.js')).statusCode).toBe(200);
  expect((await server.inject('/icons/tablet.svg')).statusCode).toBe(200);
  const denied=await server.inject({url:'/api/info',headers:{authorization:'Basic '+Buffer.from(`${username}:${password}`).toString('base64')}});
  expect(denied.statusCode).toBe(401);
  expect(denied.headers).not.toHaveProperty('www-authenticate');
  expect(denied.headers['cache-control']).toBe('no-store');
  expect((await server.inject('/api/push/diagnostics')).statusCode).toBe(401);
  expect((await server.inject('/api/courses')).statusCode).toBe(401);
 }finally{await server.close();db.raw.close();}
});

it('persists a remembered HTTPS session in SQLite across reopen and invalidates it on password change',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'pills-session-')),file=join(dir,'demo.sqlite');
 let db=new Store(file,'UTC'), now=time, server=start(db,()=>now);
 try{
  const logged=await login(server), session=cookie(logged);
  expect(logged.statusCode).toBe(200);expect(logged.json()).toMatchObject({zone:'UTC',today:'2027-01-04'});
  expect(logged.headers['set-cookie']).toMatch(/^__Host-[^=]+=.+; Path=\/; HttpOnly; SameSite=Lax; Secure; Max-Age=2592000$/u);
  const stored=db.raw.prepare('SELECT token_hash FROM auth_sessions').pluck().get();
  expect(stored).toMatch(/^[a-f0-9]{64}$/u);
  expect(session).not.toContain(stored);
  const {sessionTag}=logged.json();
  expect(sessionTag).toMatch(/^[a-f0-9]{64}$/u);
  expect(sessionTag).not.toBe(stored);
  expect((await info(server,session)).json()).toMatchObject({sessionTag});
  expect((await info(server,session.replace(/=.*/u,`=${sessionTag.slice(0,43)}`))).statusCode).toBe(401);
  await server.close();db.raw.close();
  db=new Store(file,'UTC');server=start(db,()=>now);
  now+=29*24*hour;expect((await info(server,session)).statusCode).toBe(200);
  const changed=start(db,()=>now,{origin,password:'different-synthetic-password'});
  let changedSession:string;
  try{
   expect((await info(changed,session)).statusCode).toBe(401);
   expect((await info(server,session)).statusCode).toBe(401);
   changedSession=cookie(await login(changed,true,'different-synthetic-password'));
   expect((await info(changed,changedSession)).statusCode).toBe(200);
  }finally{await changed.close();}
  await server.close();server=start(db,()=>now);
  expect((await info(server,session)).statusCode).toBe(401);
  expect((await info(server,changedSession)).statusCode).toBe(401);
  const fresh=cookie(await login(server));
  now+=30*24*hour;expect((await info(server,fresh)).statusCode).toBe(401);
 }finally{await server.close();db.raw.close();rmSync(dir,{recursive:true,force:true});}
});

it('refuses to start non-loopback HTTP sessions',()=>{
 const db=new Store(':memory:','UTC');
 try{expect(()=>start(db,()=>time,{origin:'http://demo.example.test',password})).toThrow(/HTTPS|loopback/u);}
 finally{db.raw.close();}
});

it('uses a browser-session cookie for opt-out and revokes it on logout, with exact Origin checks',async()=>{
 const local='http://127.0.0.1:8080',db=new Store(':memory:','UTC');let now=time;
 const server=start(db,()=>now,{origin:local,password});
 try{
  expect((await login(server,false,password,origin)).statusCode).toBe(403);
  const logged=await login(server,false,password,local), first=cookie(logged);
  expect(logged.statusCode).toBe(200);
  expect(logged.headers['set-cookie']).not.toMatch(/Secure|Max-Age|Domain/iu);
  expect(first).not.toMatch(/^__Host-/u);
  const request=(source:string,session=first)=>server.inject({method:'POST',url:'/api/auth/logout',headers:{origin:source,cookie:session}});
  expect((await request(origin)).statusCode).toBe(403);
  expect((await info(server,first)).statusCode).toBe(200);
  const ended=await request(local);
  expect(ended.statusCode).toBe(204);expect(ended.headers['set-cookie']).toBeUndefined();
  expect((await info(server,first)).statusCode).toBe(401);
  expect((await request(local)).statusCode).toBe(204);
  const second=cookie(await login(server,false,password,local));
  now+=12*hour;expect((await info(server,second)).statusCode).toBe(401);
 }finally{await server.close();db.raw.close();}
});

it('rotates a session on login without logging out other browsers',async()=>{
 const db=new Store(':memory:','UTC'), server=start(db);
 try{
  const first=cookie(await login(server)), other=cookie(await login(server));
  const replacement=await server.inject({method:'POST',url:'/api/auth/login',headers:{origin,cookie:first},payload:{username,password,remember:true}});
  expect(replacement.statusCode).toBe(200);
  expect(cookie(replacement)).not.toBe(first);
  expect((await info(server,first)).statusCode).toBe(401);
  expect((await info(server,other)).statusCode).toBe(200);
  expect((await info(server,`${other}; ${cookie(replacement)}`)).statusCode).toBe(401);
  expect((await info(server,cookie(replacement))).statusCode).toBe(200);
 }finally{await server.close();db.raw.close();}
});

it('does not lock out the owner after ten failures but enforces the higher global cap across restarts',async()=>{
 const db=new Store(':memory:','UTC');let now=time, server=start(db,()=>now);
 try{
  const fail=()=>login(server,true,'wrong-synthetic-password');
  for(let i=0;i<10;i++)expect((await fail()).statusCode).toBe(401);
  expect((await login(server)).statusCode).toBe(200);
  for(let i=10;i<120;i++)expect((await fail()).statusCode).toBe(401);
  await server.close();server=start(db,()=>now);
  const denied=await login(server);
  expect(denied.statusCode).toBe(429);expect(denied.headers['retry-after']).toBe('300');
  expect((await fail()).statusCode).toBe(429);
  now+=5*60_000;expect((await login(server)).statusCode).toBe(200);
 }finally{await server.close();db.raw.close();}
});
