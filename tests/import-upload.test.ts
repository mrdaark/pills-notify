import {createHash} from 'node:crypto';
import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {app} from '../src/server/app.js';
import {parseDraft,saveDrafts} from '../src/server/importer.js';
import {Store} from '../src/server/store.js';
import {sessionHeaders} from './session-fixture.js';

const origin='https://upload.example.test', user='demo', password='synthetic-upload-password';
const save='/api/courses/import', preview=`${save}/preview`;
const day='2027-01-04', now=Date.parse(`${day}T08:30:00Z`);
const maxBytes=64*1024;
const privatePreface='SYNTHETIC_UNRELATED_PREFACE';
const privateDose='SYNTHETIC_DOSE';
const privateNote='SYNTHETIC_NOTE';
const plan=(name='Альфа',dose=privateDose)=>multiPlan([[name,dose]]);
function multiPlan(courses: [string,string][]){
 return `# ${privatePreface}
## 1. График
| Время | Препарат | Доза |
|---|---|---|
${courses.map(([name,dose])=>`| 08:00 | ${name} | ${dose} |`).join('\n')}

## 2. Курсы
| Препарат | Курс | Количество |
|---|---|---|
${courses.map(([name])=>`| ${name} | 10 дней | — |`).join('\n')}
`;
}
function padPlan(byteLimit:number,unicode=true){
 const size=byteLimit-Buffer.byteLength(plan())-3;
 const heading=unicode?'é'.repeat(Math.floor(size/2))+' '.repeat(size%2):'A'.repeat(size);
 return `# ${heading}\n${plan()}`;
}
let db:Store, api:ReturnType<typeof app>;
beforeEach(()=>{
 db=new Store(':memory:','UTC');
 api=app(db,{origin,user,password,publicKey:'demo',now:()=>now});
});
afterEach(async()=>{try{await api.close();}finally{db.raw.close();}});
const login=()=>sessionHeaders(api,origin,user,password);
const authJson=(headers:Record<string,string>)=>({...headers,'content-type':'application/json; charset=utf-8'});
const post=(url:string,payload:string|object|Buffer,headers:Record<string,string>)=>api.inject({method:'POST',url,headers,payload});
const stored=()=>({
 courses:db.raw.prepare('SELECT * FROM courses ORDER BY rowid').all(),
 versions:db.raw.prepare('SELECT * FROM versions ORDER BY rowid').all(),
 marks:db.raw.prepare('SELECT * FROM marks ORDER BY rowid').all(),
});

it('previews only names, duplicate and clarification flags, and daily row count without writing',async()=>{
 const headers=await login();
 expect(saveDrafts(db,parseDraft(plan('Альфа  Демо')).entries)).toBe(1);
 const before=stored();
 const changes=db.raw.prepare('SELECT total_changes()').pluck().get();
 const markdown=multiPlan([['альфа\u00a0демо',privateDose],['Бета 🧪',privateDose]])
  +`\n## 6. Уточнения\n- [ ] **Бета 🧪:** ${privateNote}\n`;
 const result=await post(preview,{markdown},headers);
 expect(result.statusCode).toBe(200);
 expect(result.headers['cache-control']).toBe('no-store');
 expect(result.json()).toEqual({courses:[
  {name:'альфа\u00a0демо',existing:true,requiresClarification:false},
  {name:'Бета 🧪',existing:false,requiresClarification:true},
 ],dailyRows:2});
 expect(stored()).toEqual(before);
 expect(db.raw.prepare('SELECT total_changes()').pluck().get()).toBe(changes);
});

it('saves inactive drafts with review required and skips normalized repeat uploads without changes',async()=>{
 const headers=await login();
 const result=await post(save,{markdown:plan('Альфа  Демо')},headers);
 expect(result.statusCode).toBe(200);
 expect(result.headers['cache-control']).toBe('no-store');
 expect(result.json()).toEqual({newDrafts:1,skipped:0});
 const before=stored();
 expect(before.courses).toHaveLength(1);
 expect(before.versions).toEqual([]);
 expect(JSON.stringify(before)).not.toContain(privatePreface);
 expect(db.list(now)).toMatchObject([{active:false,revision:0,recurrenceReviewRequired:true,spec:{name:'Альфа  Демо',start:'',approved:false,slots:[{dose:privateDose}]}}]);
 expect(db.day(day)).toEqual([]);
 const repeated=await post(save,{markdown:plan('альфа\u00a0демо','Changed instruction')},headers);
 expect(repeated.statusCode).toBe(200);
 expect(repeated.json()).toEqual({newDrafts:0,skipped:1});
 expect(stored()).toEqual(before);
 // The CLI saver recognizes the same normalized source written by the API.
 expect(saveDrafts(db,parseDraft(plan('АЛЬФА ДЕМО')).entries)).toBe(0);
 expect(stored()).toEqual(before);
});

it('leaves legacy active records and mark history untouched while adding other drafts',async()=>{
 const headers=await login();
 const {spec}=parseDraft(plan('Альфа')).entries[0];
 const source='md:'+createHash('sha256').update(spec.name).digest('hex');
 const legacy=db.create(spec,source);
 db.revise(legacy.id,{spec:{...spec,start:day,recurrenceConfirmed:true},activate:true,revision:0,effective:'today'},Date.parse(`${day}T07:00:00Z`));
 const event=db.day(day)[0];
 db.mark(event.id,'taken',now,{version:event.version,markRevision:event.markRevision});
 const before=stored();
 const markdown=multiPlan([['альфа','Changed instruction'],['Бета',privateDose]]);
 const check=await post(preview,{markdown},headers);
 expect(check.statusCode).toBe(200);
 expect(check.json().courses).toEqual([
  {name:'альфа',existing:true,requiresClarification:false},
  {name:'Бета',existing:false,requiresClarification:false},
 ]);
 const result=await post(save,{markdown},headers);
 expect(result.statusCode).toBe(200);
 expect(result.json()).toEqual({newDrafts:1,skipped:1});
 const after=stored();
 expect(after.courses.slice(0,1)).toEqual(before.courses);
 expect(after.versions).toEqual(before.versions);
 expect(after.marks).toEqual(before.marks);
 expect(db.list(now)[1]).toMatchObject({active:false,spec:{name:'Бета'}});
});

describe.each([preview,save])('%s',path=>{
 it('requires an authenticated cookie and exact Origin',async()=>{
  const headers=await login(),payload={markdown:plan()};
  expect((await post(path,payload,{origin})).statusCode).toBe(401);
  expect((await post(path,payload,{cookie:headers.cookie})).statusCode).toBe(403);
  expect((await post(path,payload,{...headers,origin:'https://other.example.test'})).statusCode).toBe(403);
  expect(stored().courses).toEqual([]);
 });

 it('rejects malformed or non-UTF-8 input without exposing content or writing',async()=>{
  const headers=authJson(await login());
  const invalidUtf8=Buffer.concat([Buffer.from('{"markdown":"'),Buffer.from([0xc3,0x28]),Buffer.from(JSON.stringify(plan()).slice(1)+'}')]);
  const invalid=[
   '{}','null',JSON.stringify([plan()]),JSON.stringify({markdown:42}),JSON.stringify({markdown:plan(),activate:true}),
   JSON.stringify({markdown:''}),JSON.stringify({markdown:'\r\n\t '}),
   JSON.stringify({markdown:plan().replace(privatePreface,privatePreface+'\0')}),
   JSON.stringify({markdown:plan().replace(privatePreface,privatePreface+'\uFFFD')}),
   JSON.stringify({markdown:plan().replace(privatePreface,privatePreface+'\uD800')}),
   `{"markdown":${JSON.stringify(plan())}`,invalidUtf8,
  ];
  for(const [index,payload] of invalid.entries()){
   const result=await post(path,payload,headers);
   expect(result.statusCode,`invalid case ${index}`).toBe(400);
   expect(result.body).not.toContain(privatePreface);
   expect(result.body).not.toContain(privateDose);
  }
  expect((await post(path,JSON.stringify({markdown:plan()}),{...headers,'content-type':'text/plain'})).statusCode).toBe(415);
  expect(stored()).toEqual({courses:[],versions:[],marks:[]});
 });

 it('returns the safe parser error for a malformed plan without writing a valid prefix',async()=>{
  const headers=await login();
  const markdown=multiPlan([['Альфа',privateDose],['Бета',privateDose]]).replace('| Бета | 10 дней |','| Бета | SYNTHETIC_UNKNOWN_DURATION |');
  const result=await post(path,{markdown},headers);
  expect(result.statusCode).toBe(400);
  expect(result.json()).toEqual({error:'Не удалось однозначно определить длительность курса.'});
  expect(stored()).toEqual({courses:[],versions:[],marks:[]});
 });

 it('accepts a dose at the field limit and rejects even one excess character without writing the batch',async()=>{
  const headers=await login();
  const long='Текст назначения '.repeat(60).slice(0,800);
  expect((await post(path,{markdown:plan('Альфа',long)},headers)).statusCode).toBe(200);
  const before=stored();
  const result=await post(path,{markdown:multiPlan([['Бета',privateDose],['Гамма',long+'!']])},headers);
  expect(result.statusCode).toBe(400);
  expect(result.json()).toEqual({error:'Доза и указания в строке графика должны быть не длиннее 800 символов.'});
  expect(stored()).toEqual(before);
 });

 it('rejects both decoded overflow and a much larger JSON body without writes',async()=>{
  const headers=authJson(await login());
  const over=padPlan(maxBytes+1);
  expect(Buffer.byteLength(over)).toBe(maxBytes+1);
  expect(over.length).toBeLessThan(maxBytes);
  expect((await post(path,{markdown:over},headers)).statusCode).toBe(413);
  const largeBody=JSON.stringify({markdown:plan()})+' '.repeat(512*1024);
  expect((await post(path,largeBody,headers)).statusCode).toBe(413);
  expect(stored()).toEqual({courses:[],versions:[],marks:[]});
 });

 it('accepts 64 KiB of UTF-8 even when JSON escaping expands the transport body',async()=>{
  const headers=authJson(await login());
  const markdown=padPlan(maxBytes,false);
  expect(Buffer.byteLength(markdown)).toBe(maxBytes);
  const escaped=markdown.replace(/[\s\S]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  const result=await post(path,`{"markdown":"${escaped}"}`,headers);
  expect(result.statusCode).toBe(200);
  expect(result.json()).toEqual(path===preview
   ? {courses:[{name:'Альфа',existing:false,requiresClarification:false}],dailyRows:1}
   : {newDrafts:1,skipped:0});
 });
});

it('rejects a save paused after the early auth check if access is revoked before its handler',async()=>{
 let resume!:()=>void, paused!:()=>void;
 const hold=new Promise<void>(resolve=>{resume=resolve;});
 const waiting=new Promise<void>(resolve=>{paused=resolve;});
 api.addHook('preHandler',async req=>{if(req.headers['x-test-hold']){paused();await hold;}});
 const headers=await login();
 const write=post(save,{markdown:plan()},{...headers,'x-test-hold':'yes'}).then(response=>response);
 try{
  expect(await Promise.race([waiting.then(()=>'held'),write.then(r=>r.statusCode)])).toBe('held');
  expect((await api.inject({method:'POST',url:'/api/auth/revoke-all',headers})).statusCode).toBe(204);
  resume();
  expect((await write).statusCode).toBe(401);
  expect(stored()).toEqual({courses:[],versions:[],marks:[]});
 }finally{resume();await write;}
});
