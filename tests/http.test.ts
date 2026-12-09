import { expect,it } from 'vitest';
import { app } from '../src/server/app.js';
import { Store } from '../src/server/store.js';
import { sessionHeaders } from './session-fixture.js';
const origin='https://app.example.test';
const password='synthetic-test-password';
it('requires auth and same-origin writers, and rejects private push destinations',async()=>{
 const store=new Store(':memory:','Europe/Moscow');
 const api=app(store,{origin,user:'test',password,publicKey:''});
 try {
  expect((await api.inject('/api/info')).statusCode).toBe(401);
  const headers=await sessionHeaders(api,origin,'test',password);
  const info=await api.inject({url:'/api/info',headers});
  expect(info.statusCode).toBe(200); expect(info.headers['cache-control']).toBe('no-store');
  expect((await api.inject({method:'POST',url:'/api/courses',headers:{...headers,origin:'https://other.example.test'},payload:{}})).statusCode).toBe(403);
  expect((await api.inject({method:'POST',url:'/api/courses',headers,payload:{name:''}})).statusCode).toBe(400);
  expect((await api.inject({method:'POST',url:'/api/push/subscriptions',headers,payload:{endpoint:'https://127.0.0.1/push',keys:{auth:'x',p256dh:'xx'}}})).statusCode).toBe(400);
 } finally {await api.close();store.raw.close();}
});
