import {expect,it} from 'vitest';
import {app} from '../src/server/app.js';
import {pump,type Sender} from '../src/server/queue.js';
import {Store} from '../src/server/store.js';
const date='2027-01-04', origin='https://demo.example.test';
const at=(t:string)=>Date.parse(`${date}T${t}+03:00`);
const sub=(suffix:string,detailed=false)=>({endpoint:`https://fcm.googleapis.com/fcm/send/testing-${suffix}`,keys:{p256dh:'demo',auth:'demo'},detailed});
function fixture(){
 const db=new Store(':memory:','Europe/Moscow');
 const courses=['Альфа','Бета'].map((name,i)=>db.create({name,form:i?'injection':'tablet',start:date,length:{kind:'days',count:1},slots:[{id:'one',time:'08:00',dose:`Тест ${i+1}`}]}));
 for(const c of courses)db.revise(c.id,{spec:c.spec,activate:true,effective:'today',revision:0},at('06:00'));
 return {db,courses};
}
function capture(){
 const out:{sub:string;payload:Parameters<Sender>[1]}[]=[];
 const send:Sender=async (s,p)=>{out.push({sub:s.endpoint,payload:p});};
 return {out,send};
}
it('sends one scoped notification per medicine only to subscribers who opted in',async()=>{
 const {db}=fixture();const detail=sub('detail',true), neutral=sub('private');
 try{
  db.putSubscription(detail,at('06:10'));db.putSubscription(neutral,at('06:10'));
  const {out,send}=capture();await pump(db,at('08:00'),send);await pump(db,at('08:01'),send);
  expect(out.filter(p=>p.sub===neutral.endpoint).map(p=>p.payload)).toEqual([{tag:'intake-2027-01-04-08:00',date}]);
  const doses=out.filter(p=>p.sub===detail.endpoint).map(p=>p.payload);
  expect(doses).toMatchObject([{dose:{name:'Альфа',instructions:'Тест 1',time:'08:00',injection:false,token:expect.stringMatching(/^[\w-]{43}$/u)}},{dose:{name:'Бета',instructions:'Тест 2',time:'08:00',injection:true,token:expect.stringMatching(/^[\w-]{43}$/u)}}]);
  expect(new Set(doses.map(p=>p.tag)).size).toBe(2);
  expect(JSON.stringify(doses)).not.toContain(detail.endpoint);
  expect(db.raw.prepare('SELECT count(*) FROM deliveries').pluck().get()).toBe(4);
 }finally{db.raw.close();}
});
it('does not issue a quick action when the full instructions will not fit',async()=>{
 const {db,courses}=fixture();
 try{
  const c=courses[1];const spec={...c.spec,slots:[{id:'one',time:'08:00',dose:'Длинная инструкция '.repeat(20)+'Важное условие.'}]};
  db.revise(c.id,{spec,activate:true,effective:'today',revision:1},at('06:20'));
  db.putSubscription(sub('long',true),at('06:10'));
  const {out,send}=capture();await pump(db,at('08:00'),send);
  expect(out).toHaveLength(2);
  expect(out.filter(p=>p.payload.dose?.token)).toHaveLength(1);
  expect(out.find(p=>p.payload.dose?.name==='Бета')?.payload.dose?.instructions).toBe('Открой расписание, чтобы прочитать инструкцию.');
  expect(db.raw.prepare('SELECT count(*) FROM push_actions').pluck().get()).toBe(1);
 }finally{db.raw.close();}
});
it('attempts later doses before the deadline even if an earlier dose gets a transient error',async()=>{
 const {db}=fixture();
 try{
  const spec={name:'Гамма',start:date,length:{kind:'days',count:1},slots:[{id:'one',time:'08:00',dose:'Тест 3'}]};
  const c=db.create(spec);db.revise(c.id,{spec,activate:true,effective:'today',revision:0},at('06:00'));
  db.putSubscription(sub('late',true),at('06:10'));
  const {out,send}=capture();
  await pump(db,at('08:09:40'),async(s,p,ttl)=>{
   if(p.dose?.name==='Бета')throw {statusCode:503};
   await send(s,p,ttl);
  });
  expect(out.map(p=>p.payload.dose?.name)).toEqual(['Альфа','Гамма']);
  expect(db.raw.prepare('SELECT state FROM jobs').pluck().get()).toBe('pending');
  await pump(db,at('08:10'),send);
  expect(db.raw.prepare('SELECT state FROM jobs').pluck().get()).toBe('failed');
 }finally{db.raw.close();}
});
it('only accepts a matching-origin one-use action for the exact unedited occurrence',async()=>{
 const {db,courses}=fixture();let now=at('08:00');
 const server=app(db,{origin,user:'demo',password:'synthetic-demo-password',publicKey:'',now:()=>now});
 const sendAction=(token:unknown,source=origin)=>server.inject({method:'POST',url:'/api/push/action/take',headers:{origin:source},payload:{token}});
 try{
  db.putSubscription(sub('device',true),at('06:10'));
  const {out,send}=capture();await pump(db,now,send);
  const a=out[0].payload.dose?.token,b=out[1].payload.dose?.token;
  expect((await sendAction(a,'https://other.example.test')).statusCode).toBe(403);
  expect((await sendAction('a'.repeat(43))).statusCode).toBe(409);
  expect((await server.inject({method:'GET',url:'/api/courses'})).statusCode).toBe(401);
  expect((await sendAction(a)).statusCode).toBe(204);
  expect(db.day(date).map(e=>e.mark)).toEqual(['taken',null]);
  const marked=db.day(date)[0];db.mark(marked.id,null,now,marked);
  expect((await sendAction(a)).statusCode).toBe(409);
  expect(db.day(date)[0].mark).toBeNull();
  now=at('08:00'); const c=courses[1];
  db.revise(c.id,{spec:{...c.spec,slots:[{id:'one',time:'09:00',dose:'Другой тест'}]},activate:true,effective:'today',revision:1},now);
  expect((await sendAction(b)).statusCode).toBe(409);
  expect(db.day(date)[1]).toMatchObject({time:'09:00',mark:null});
 }finally{await server.close();db.raw.close();}
});
it('expires actions, revokes them on opt-out and retries just the unsent doses',async()=>{
 const {db}=fixture();const s=sub('retry',true), secondary=sub('expiry',true);
 try{
  db.putSubscription(s,at('06:10'));db.putSubscription(secondary,at('06:10'));
  const {out,send}=capture();let failed=false;
  await pump(db,at('08:00'),async (sub,p,ttl)=>{
   if(sub.endpoint===s.endpoint&&p.dose?.name==='Бета'&&!failed){failed=true;throw {statusCode:503};}
   await send(sub,p,ttl);
  });
  await pump(db,at('08:01'),send);
  expect(out.filter(p=>p.sub===s.endpoint).map(p=>p.payload.dose?.name)).toEqual(['Альфа','Бета']);
  const token=out.find(p=>p.sub===s.endpoint)?.payload.dose?.token;
  db.putSubscription({...s,detailed:false},at('08:01'));
  expect(db.takeFromPush(token!,at('08:01'))).toBe(false);
  const expiring=out.find(p=>p.sub===secondary.endpoint)?.payload.dose?.token;
  expect(db.takeFromPush(expiring!,at('09:00'))).toBe(false);
  expect(db.day(date).map(e=>e.mark)).toEqual([null,null]);
 }finally{db.raw.close();}
});
