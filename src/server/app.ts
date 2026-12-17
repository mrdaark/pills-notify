import {isUtf8} from 'node:buffer';
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {resolve} from 'node:path';
import Fastify,{errorCodes,type FastifyRequest} from 'fastify';
import fastifyStatic from '@fastify/static';
import {z} from 'zod';
import {date,localDate,ScheduleError} from '../schedule.js';
import {Conflict,NotFound,Store,type Revision} from './store.js';
import {isGone,type Sender} from './queue.js';
import {endpoint,pushSchema} from './push.js';
import {pushDiagnostics} from './diagnostics.js';
import {sessions} from './sessions.js';
import {parseDraft,previewDrafts,saveDrafts} from './importer.js';

type Options={origin:string;user:string;password:string;publicKey:string;send?:Sender;staticRoot?:string;now?:()=>number};
const publicAssets=/^\/(?:index\.html|sw\.js|manifest\.webmanifest|(?:assets|icons)\/[^?#]+)?$/u;
const loginData=z.strictObject({username:z.string().min(1).max(1024),password:z.string().min(1).max(8192),remember:z.boolean()});
const revokeData=z.strictObject({operationId:z.uuidv4(),sessionTag:z.string().length(64).regex(/^[a-f0-9]+$/u)});
const importData=z.strictObject({markdown:z.string()});
const importBytes=64*1024;
// JSON can represent one ASCII byte as a six-byte Unicode escape.
const importRoute={bodyLimit:6*importBytes+1024};
const invalidMarkdown=()=>new ScheduleError('Загрузи непустой Markdown в кодировке UTF-8.');
function parseUpload(body:unknown){
 const {markdown}=importData.parse(body);
 if(Buffer.byteLength(markdown,'utf8')>importBytes)throw new errorCodes.FST_ERR_CTP_BODY_TOO_LARGE();
 // In Unicode mode a matched surrogate is necessarily unpaired.
 if(!markdown.trim()||/[\u0000\uFFFD\uD800-\uDFFF]/u.test(markdown))throw invalidMarkdown();
 return parseDraft(markdown);
}
function deviceName(agent:string|undefined){
 if(!agent)return 'Устройство';
 if(agent.includes('Android'))return 'Android';
 if(/iPhone|iPad/u.test(agent))return 'iPhone / iPad';
 if(agent.includes('Windows'))return 'Windows';
 if(agent.includes('Macintosh'))return 'Mac';
 if(agent.includes('Linux'))return 'Linux';
 return 'Устройство';
}
const revision=z.object({spec:z.record(z.string(),z.unknown()),activate:z.boolean(),revision:z.number().int().nonnegative(),effective:z.enum(['today','tomorrow'])});
class SessionRequired extends Error {}

export function app(store:Store,o:Options){
 const server=Fastify({bodyLimit:64*1024,logger:false});
 const auth=sessions(store.raw,o), clock=o.now??Date.now;
 // Check the cookie again under the same SQLite write lock as the mutation.
 // Body parsing and other hooks can yield after the early onRequest check.
 const protectedWrite=<T,>(req:FastifyRequest,write:()=>T)=>store.raw.transaction(()=>{
  if(!auth.authorized(req.headers.cookie,clock()))throw new SessionRequired();
  return write();
 }).immediate();
 const info=()=>({zone:store.zone,today:localDate(clock(),store.zone),publicKey:o.publicKey});
 const previewKey=randomBytes(32);
 function signPreview(id:string,p:Revision,preview:ReturnType<Store['preview']>){
  // eligibleFrom is an internal dispatch timestamp, not a displayed difference.
  const proof=JSON.stringify([id,p.spec,p.activate,p.revision,p.effective,preview],(key,value)=>key==='eligibleFrom'?undefined:value);
  return createHmac('sha256',previewKey).update(proof).digest('hex');
 }
 const testAfter=new Map<string,number>();
 const takeAction='/api/push/action/take', login='/api/auth/login', logout='/api/auth/logout', revokeAll='/api/auth/revoke-all';
 server.addHook('onRequest',async (req,reply)=>{
  reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff')
   .header('Referrer-Policy','no-referrer').header('X-Frame-Options','DENY')
   .header('Content-Security-Policy',"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'; img-src 'self' data:");
  const read=req.method==='GET'||req.method==='HEAD';
  const route=req.routeOptions.url;
  // Public assets are matched only on the static plugin route, never on a private API route.
  if(read&&route==='/*'&&publicAssets.test(req.url.split('?')[0]))return;
  // Full revocation authenticates a first execution inside its transaction; an
  // exact receipt lookup may succeed after the original cookie has been revoked.
  const publicPost=req.method==='POST'&&(route===takeAction||route===login||route===logout||route===revokeAll);
  if(!publicPost&&!auth.authorized(req.headers.cookie,clock()))return reply.code(401).send({error:'Требуется вход.'});
  if(!read&&req.method!=='OPTIONS'&&req.headers.origin!==o.origin)
   return reply.code(403).send({error:'Источник запроса не совпадает с адресом приложения.'});
 });
 server.setErrorHandler((err,request,reply)=>{
  if(err instanceof SessionRequired)return reply.code(401).send({error:'Требуется вход.'});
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
 server.post(login,{bodyLimit:16*1024},async(req,reply)=>{
  const outcome=auth.login(loginData.parse(req.body),req.headers.cookie,clock());
  if(outcome.kind==='limited')return reply.header('Retry-After',outcome.retry).code(429).send({error:'Слишком много попыток. Попробуй позже.'});
  if(outcome.kind==='stale')return reply.code(503).send({error:'Настройки входа изменились. Попробуй позже.'});
  if(outcome.kind==='invalid')return reply.code(401).send({error:'Неверное имя пользователя или пароль.'});
  return reply.header('Set-Cookie',outcome.cookie).send({...info(),sessionTag:outcome.sessionTag,scope:outcome.scope,replacedTag:outcome.replacedTag});
 });
 server.post(logout,async(req,reply)=>{
  // Revocation is authoritative. Never send a late cookie deletion that might
  // remove a new login installed in another tab while this reply was in flight.
  auth.logout(req.headers.cookie);
  return reply.code(204).send();
 });
 server.post(revokeAll,{bodyLimit:1024},async(req,reply)=>{
  const operation=req.body===undefined?undefined:revokeData.parse(req.body);
  const outcome=auth.revokeAll(req.headers.cookie,clock,operation);
  if(outcome.kind==='unauthorized')throw new SessionRequired();
  if(outcome.kind==='conflict')throw new Conflict('Запрос отзыва доступа не совпадает с исходным.');
  // A late response must not delete a newer session cookie in the browser.
  if(!operation)return reply.code(204).send();
  return {revokedScope:outcome.revokedScope};
 });
 server.get('/api/info', async(req,reply)=>{
  const session=auth.sessionView(req.headers.cookie,clock());
  if(!session)return reply.code(401).send({error:'Требуется вход.'});
  return {...info(),...session};
 });
 server.get('/api/day', async req=>store.dayCards(z.object({date}).parse(req.query).date,clock()));
 server.get('/api/courses',async()=>store.list(clock()));
 server.post('/api/courses',async(req,reply)=>reply.code(201).send(protectedWrite(req,()=>store.create(req.body))));
 server.register(async upload=>{
  // Only these routes need raw bytes before JSON decoding; keep other parsers unchanged.
  upload.removeAllContentTypeParsers();
  const parseJson=upload.getDefaultJsonParser('error','error');
  upload.addContentTypeParser<Buffer>('application/json',{parseAs:'buffer'},(req,body,done)=>{
   if(!isUtf8(body))return done(invalidMarkdown());
   parseJson(req,body.toString('utf8'),done);
  });
  upload.post('/api/courses/import/preview',importRoute,async req=>previewDrafts(store,parseUpload(req.body)));
  upload.post('/api/courses/import',importRoute,async req=>{
   const {entries}=parseUpload(req.body);
   const newDrafts=protectedWrite(req,()=>saveDrafts(store,entries));
   return {newDrafts,skipped:entries.length-newDrafts};
  });
 });
 server.post('/api/courses/:id/preview',async req=>{
  const id=param(req.params), change=revision.parse(req.body);
  const preview=store.preview(id,change,clock());
  return {...preview,previewToken:signPreview(id,change,preview)};
 });
 server.put('/api/courses/:id',async req=>{
  const id=param(req.params),{previewToken,...change}=revision.extend({previewToken:z.string().regex(/^[0-9a-f]{64}$/).optional()}).parse(req.body);
  return protectedWrite(req,()=>store.revise(id,change,clock(),preview=>{
   const expected=signPreview(id,change,preview);
   if(!previewToken||!timingSafeEqual(Buffer.from(previewToken,'hex'),Buffer.from(expected,'hex')))
    throw new Conflict('Изменения больше не совпадают с предпросмотром. Открой предпросмотр заново.');
  }));
 });
 server.put('/api/intake/:id',async req=>{
  const payload=req.body;
  if(payload&&typeof payload==='object'&&'markedAt' in payload&&!('markRevision' in payload))
   throw new Conflict('Интерфейс обновился. Перезагрузи страницу перед отметкой.');
  const {status,...expected}=z.object({status:z.enum(['taken','skipped']).nullable(),version:z.number().int().nonnegative(),markRevision:z.number().int().nonnegative()}).parse(req.body);
  return protectedWrite(req,()=>store.mark(param(req.params),status,clock(),expected));
 });
 server.post(takeAction,{bodyLimit:1024},async(req,reply)=>{
  const {token}=z.strictObject({token:z.string().regex(/^[A-Za-z0-9_-]{43}$/u)}).parse(req.body);
  if(!store.takeFromPush(token,clock()))return reply.code(409).send({error:'Отметка не применена. Проверь расписание.'});
  return reply.code(204).send();
 });
 server.get('/api/push/diagnostics',async()=>pushDiagnostics(store.raw,clock()));
 server.get('/api/push/devices',async()=>store.devices());
 server.delete('/api/push/devices/:id',async(req,reply)=>{
  const {id}=z.object({id:z.string().regex(/^[a-f0-9]{64}$/u)}).parse(req.params);
  protectedWrite(req,()=>store.removeDevice(id));
  return reply.code(204).send();
 });
 server.post('/api/push/subscriptions',async(req,reply)=>{
  const s=pushSchema.parse(req.body);
  if(!o.send)return reply.code(503).send({error:'Сервер Web Push пока не настроен.'});
  const privacyChange=Object.hasOwn(req.body as object,'detailed');
  return protectedWrite(req,()=>{
   const old=store.subscription(s.endpoint);
   if(privacyChange&&(!old||old.keys.auth!==s.keys.auth||old.keys.p256dh!==s.keys.p256dh))
    throw new Conflict('Подписка отключена или изменилась. Подключи уведомления заново.');
   store.putSubscription({...s,deviceName:old?.deviceName??deviceName(req.headers['user-agent'])},clock());
   return store.subscriptionStatus(s.endpoint);
  });
 });
 server.post('/api/push/status',async req=>store.subscriptionStatus(z.object({endpoint}).parse(req.body).endpoint));
 server.delete('/api/push/subscriptions',async req=>{
  const url=z.object({endpoint}).parse(req.body).endpoint;
  return protectedWrite(req,()=>{store.removeSubscription(url);return {enabled:false};});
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
