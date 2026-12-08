import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {resolve} from 'node:path';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import {z} from 'zod';
import {date,localDate,ScheduleError} from '../schedule.js';
import {Conflict,NotFound,Store,type Revision} from './store.js';
import {isGone,type Sender} from './queue.js';
import {endpoint,pushSchema} from './push.js';
import {pushDiagnostics} from './diagnostics.js';

type Options={origin:string;user:string;password:string;publicKey:string;send?:Sender;staticRoot?:string;now?:()=>number};
const digest=(token:string)=>createHash('sha256').update(token).digest();
const revision=z.object({spec:z.record(z.string(),z.unknown()),activate:z.boolean(),revision:z.number().int().nonnegative(),effective:z.enum(['today','tomorrow'])});
export function app(store:Store,o:Options){
 const server=Fastify({bodyLimit:64*1024,logger:false});
 const expected=digest(`${o.user}:${o.password}`), clock=o.now??Date.now;
 const previewKey=randomBytes(32);
 function signPreview(id:string,p:Revision,preview:ReturnType<Store['preview']>){
  // eligibleFrom is an internal dispatch timestamp, not a displayed difference.
  const proof=JSON.stringify([id,p.spec,p.activate,p.revision,p.effective,preview],(key,value)=>key==='eligibleFrom'?undefined:value);
  return createHmac('sha256',previewKey).update(proof).digest('hex');
 }
 const testAfter=new Map<string,number>();
 const takeAction='/api/push/action/take';
 server.addHook('onRequest',async (req,reply)=>{
  reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff')
   .header('Referrer-Policy','no-referrer').header('X-Frame-Options','DENY')
   .header('Content-Security-Policy',"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'; img-src 'self' data:");
  if(req.method==='POST'&&req.routeOptions.url===takeAction){
   if(req.headers.origin!==o.origin)return reply.code(403).send({error:'Источник запроса не совпадает с адресом приложения.'});
   return;
  }
  const auth=req.headers.authorization;
  const token=auth?.match(/^Basic ([A-Za-z0-9+/=]+)$/i)?.[1];
  if(!token||!timingSafeEqual(expected,digest(Buffer.from(token,'base64').toString('utf8'))))
   return reply.header('WWW-Authenticate','Basic realm="Medication", charset="UTF-8"').code(401).send({error:'Требуется вход.'});
  if(!['GET','HEAD','OPTIONS'].includes(req.method)&&req.headers.origin!==o.origin)
   return reply.code(403).send({error:'Источник запроса не совпадает с адресом приложения.'});
 });
 server.setErrorHandler((err,request,reply)=>{
  if(err instanceof z.ZodError)return reply.code(400).send({error:'Проверь данные запроса.'});
  if(err instanceof ScheduleError)return reply.code(400).send({error:err.message});
  if(err instanceof Conflict)return reply.code(409).send({error:err.message});
  if(err instanceof NotFound)return reply.code(404).send({error:err.message});
  if(typeof err==='object'&&err&&'statusCode' in err&&typeof err.statusCode==='number'&&err.statusCode>=400&&err.statusCode<500)
   return reply.code(err.statusCode).send({error:'Некорректный запрос.'});
  console.error('Internal error',request.method); // No medical data, endpoint, request URL or headers.
  return reply.code(500).send({error:'Ошибка сервера.'});
 });
 const param=(v:unknown)=>z.object({id:z.string().min(1).max(200)}).parse(v).id;
 server.get('/api/info', async()=>({zone:store.zone,today:localDate(clock(),store.zone),publicKey:o.publicKey}));
 server.get('/api/day', async req=>store.dayCards(z.object({date}).parse(req.query).date,clock()));
 server.get('/api/courses',async()=>store.list(clock()));
 server.post('/api/courses',async(req,reply)=>reply.code(201).send(store.create(req.body)));
 server.post('/api/courses/:id/preview',async req=>{
  const id=param(req.params), change=revision.parse(req.body);
  const preview=store.preview(id,change,clock());
  return {...preview,previewToken:signPreview(id,change,preview)};
 });
 server.put('/api/courses/:id',async req=>{
  const id=param(req.params),{previewToken,...change}=revision.extend({previewToken:z.string().regex(/^[0-9a-f]{64}$/).optional()}).parse(req.body);
  return store.revise(id,change,clock(),preview=>{
   const expected=signPreview(id,change,preview);
   if(!previewToken||!timingSafeEqual(Buffer.from(previewToken,'hex'),Buffer.from(expected,'hex')))
    throw new Conflict('Изменения больше не совпадают с предпросмотром. Открой предпросмотр заново.');
  });
 });
 server.put('/api/intake/:id',async req=>{
  const payload=req.body;
  if(payload&&typeof payload==='object'&&'markedAt' in payload&&!('markRevision' in payload))
   throw new Conflict('Интерфейс обновился. Перезагрузи страницу перед отметкой.');
  const {status,...expected}=z.object({status:z.enum(['taken','skipped']).nullable(),version:z.number().int().nonnegative(),markRevision:z.number().int().nonnegative()}).parse(req.body);
  return store.mark(param(req.params),status,clock(),expected);
 });
 server.post(takeAction,{bodyLimit:1024},async(req,reply)=>{
  const {token}=z.strictObject({token:z.string().regex(/^[A-Za-z0-9_-]{43}$/u)}).parse(req.body);
  if(!store.takeFromPush(token,clock()))return reply.code(409).send({error:'Отметка не применена. Проверь расписание.'});
  return reply.code(204).send();
 });
 server.get('/api/push/diagnostics',async()=>pushDiagnostics(store.raw,clock()));
 server.post('/api/push/subscriptions',async(req,reply)=>{
  const s=pushSchema.parse(req.body);
  if(!o.send)return reply.code(503).send({error:'Сервер Web Push пока не настроен.'});
  store.putSubscription(s,clock());return {enabled:true,detailed:s.detailed};
 });
 server.post('/api/push/status',async req=>{
  const sub=store.subscription(z.object({endpoint}).parse(req.body).endpoint);
  return {enabled:Boolean(sub),detailed:sub?.detailed===true};
 });
 server.delete('/api/push/subscriptions',async req=>{
  store.removeSubscription(z.object({endpoint}).parse(req.body).endpoint);return {enabled:false};
 });
 server.post('/api/push/test',async(req,reply)=>{
  const url=z.object({endpoint}).parse(req.body).endpoint;
  const sub=store.subscription(url);
  if(!sub||!o.send)return reply.code(409).send({error:'Сначала подключи уведомления.'});
  const now=clock();
  if(now<(testAfter.get(url)??0))return reply.code(429).send({error:'Подожди 15 секунд перед повтором.'});
  testAfter.set(url,now+15_000);
  try {await o.send(sub,{tag:'intake-test',date:localDate(now,store.zone),test:true,...(sub.detailed?{demoAction:true}:{})},60);return {accepted:true};}
  catch(err){if(isGone(err)){store.removeSubscription(url);return reply.code(409).send({error:'Подписка истекла. Подключи уведомления снова.'});}
   return reply.code(502).send({error:'Сервис доставки не принял тестовый пуш.'});}
 });
 if(o.staticRoot)server.register(fastifyStatic,{root:resolve(o.staticRoot),cacheControl:false,index:'index.html'});
 return server;
}
