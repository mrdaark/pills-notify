import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import Database from 'better-sqlite3';
import {afterAll,afterEach,beforeAll,beforeEach,expect,it} from 'vitest';
import {app} from '../src/server/app.js';
import {pump} from '../src/server/queue.js';
import {Store} from '../src/server/store.js';

const zone='Europe/Moscow', date='2027-01-04', origin='https://restore.example.test';
const at=(t:string)=>Date.parse(`${date}T${t}+03:00`);
const user='demo', password='synthetic-restore-password';
const endpoint='https://fcm.googleapis.com/fcm/send/testing-restore';
const subscription={endpoint,keys:{auth:'demo',p256dh:'demo'},detailed:true};
const spec={name:'Демо',start:date,length:{kind:'days',count:1},slots:[
 {id:'one',time:'08:00',dose:'Тест 1'},{id:'two',time:'09:00',dose:'Тест 2'},
]};
const access=['auth_sessions','auth_identity','auth_throttle','push_actions','subscriptions','jobs','deliveries','push_rejections'];
const start=(db:Store)=>app(db,{origin,user,password,publicKey:'',now:()=>at('09:01')});
const login=(server:ReturnType<typeof app>,secret=password)=>server.inject({method:'POST',url:'/api/auth/login',headers:{origin},payload:{username:user,password:secret,remember:true}});
const info=(server:ReturnType<typeof app>,cookie:string)=>server.inject({url:'/api/info',headers:{cookie}});
const take=(server:ReturnType<typeof app>,token:string)=>server.inject({method:'POST',url:'/api/push/action/take',headers:{origin},payload:{token}});
const counts=(db:Database.Database)=>access.map(table=>db.prepare(`SELECT count(*) FROM ${table}`).pluck().get());

let out:string, dir:string;
beforeAll(()=>{
 out=mkdtempSync(join(tmpdir(),'pills-backup-cli-'));
 symlinkSync(resolve('node_modules'),join(out,'node_modules'),'dir');
 const built=spawnSync(process.execPath,['node_modules/typescript/bin/tsc','-p','tsconfig.server.json','--outDir',out],{encoding:'utf8'});
 expect(built.stderr+built.stdout).toBe('');
 expect(built.status).toBe(0);
},45_000);
afterAll(()=>rmSync(out,{force:true,recursive:true}));
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'pills-restore-fixture-'));});
afterEach(()=>rmSync(dir,{force:true,recursive:true}));
function cli(args:string[],file=join(dir,'unused-app.sqlite'),tz=zone){
 return spawnSync(process.execPath,[join(out,'scripts/backup.js'),...args],{
  encoding:'utf8',env:{...process.env,APP_DB:file,APP_TZ:tz},timeout:10_000,
 });
}
function completed(result:ReturnType<typeof cli>){expect(result.status,result.stderr).toBe(0);}

async function fixture(file:string){
 const db=new Store(file,zone), server=start(db);
 try{
  const draft=db.create(spec);
  const course=db.revise(draft.id,{spec,activate:true,effective:'today',revision:0},at('07:00'));
  const [first,second]=db.day(date);
  db.mark(first.id,'taken',at('08:01'),first);
  db.putSubscription(subscription,at('07:00'));
  const token=db.issuePushAction(endpoint,second,at('09:00'))!;
  expect(token).toMatch(/^[\w-]{43}$/u);
  db.raw.prepare("INSERT INTO jobs(endpoint,day,at,state) VALUES (?,?,?,'pending')").run(endpoint,date,second.at);
  db.raw.prepare('INSERT INTO deliveries VALUES (?,?,?)').run(endpoint,first.id,date);
  db.raw.prepare('INSERT INTO push_rejections (endpoint,event_id,version,mark_revision,day) VALUES (?,?,?,?,?)')
   .run(endpoint,second.id,second.version,second.markRevision,date);
  const logged=await login(server), cookie=String(logged.headers['set-cookie']).split(';')[0];
  expect(logged.statusCode).toBe(200);
  expect((await info(server,cookie)).statusCode).toBe(200);
  expect((await login(server,'wrong-synthetic-password')).statusCode).toBe(401);
  expect(counts(db.raw)).toEqual(access.map(()=>1));
  return {db,server,cookie,token,course};
 }catch(err){await server.close();db.raw.close();throw err;}
}

it('exports a sanitized standalone snapshot without changing a live WAL database',async()=>{
 const file=join(dir,'live.sqlite'), snapshot=join(dir,'snapshot.sqlite');
 const {db,server,cookie,token}=await fixture(file);
 try{
  expect(existsSync(file+'-wal')).toBe(true);
  completed(cli([snapshot],file));
  expect(readFileSync(snapshot).includes(Buffer.from(endpoint))).toBe(false);
  expect(statSync(snapshot).mode&0o777).toBe(0o600);
  expect(readdirSync(dir).sort()).toEqual(['live.sqlite','live.sqlite-shm','live.sqlite-wal','snapshot.sqlite']);
  const copy=new Database(snapshot,{readonly:true,fileMustExist:true});
  try{
   expect(counts(copy)).toEqual(access.map(()=>0));
   expect(copy.pragma('journal_mode',{simple:true})).toBe('delete');
   expect(copy.prepare('SELECT status FROM marks').pluck().all()).toEqual(['taken']);
  }finally{copy.close();}
  expect(counts(db.raw)).toEqual(access.map(()=>1));
  expect((await info(server,cookie)).statusCode).toBe(200);
  expect((await take(server,token)).statusCode).toBe(204);
 }finally{await server.close();db.raw.close();}
});

it('recovers history from an unsanitized snapshot without reviving access or push delivery',async()=>{
 const snapshot=join(dir,'legacy.sqlite'), target=join(dir,'restored.sqlite'), live=join(dir,'live.sqlite');
 const {db,server,cookie,token,course}=await fixture(live);
 try{
  await db.raw.backup(snapshot);
  expect((await server.inject({method:'POST',url:'/api/auth/logout',headers:{origin,cookie}})).statusCode).toBe(204);
  db.removeSubscription(endpoint);
  expect((await info(server,cookie)).statusCode).toBe(401);
  expect((await take(server,token)).statusCode).toBe(409);
 }finally{await server.close();db.raw.close();}
 const original=readFileSync(snapshot);
 const originalLive=readFileSync(live);
 expect(original.includes(Buffer.from(endpoint))).toBe(true);
 completed(cli(['--restore',snapshot,target],live));
 expect(readFileSync(snapshot).equals(original)).toBe(true);
 expect(readFileSync(live).equals(originalLive)).toBe(true);
 expect(readFileSync(target).includes(Buffer.from(endpoint))).toBe(false);
 expect(statSync(target).mode&0o777).toBe(0o600);
 expect(readdirSync(dir).sort()).toEqual(['legacy.sqlite','live.sqlite','restored.sqlite']);
 const restored=new Store(target,zone);
 expect(counts(restored.raw)).toEqual(access.map(()=>0));
 const api=start(restored);
 try{
  expect((await info(api,cookie)).statusCode).toBe(401);
  expect((await take(api,token)).statusCode).toBe(409);
  expect(restored.subscription(endpoint)).toBeUndefined();
  const sent:string[]=[];
  await pump(restored,at('09:01'),async sub=>{sent.push(sub.endpoint);});
  expect(sent).toEqual([]);
  const freshLogin=await login(api);
  expect(freshLogin.statusCode).toBe(200);
  const freshCookie=String(freshLogin.headers['set-cookie']).split(';')[0];
  expect((await info(api,freshCookie)).statusCode).toBe(200);
  expect((await info(api,cookie)).statusCode).toBe(401);
  expect(restored.list(at('09:01'))).toEqual([course]);
  expect(restored.day(date).map(e=>[e.mark,e.markedAt,e.markRevision])).toEqual([['taken',at('08:01'),1],[null,null,0]]);
  restored.putSubscription(subscription,at('09:01'));
  expect((await take(api,token)).statusCode).toBe(409);
 }finally{await api.close();restored.raw.close();}
});

it('restores a schema-1 snapshot without requiring access tables in the source',()=>{
 const snapshot=join(dir,'schema-1.sqlite'), target=join(dir,'restored.sqlite');
 const legacy=new Database(snapshot);
 try{
  legacy.exec(readFileSync('migrations/001_initial.sql','utf8'));
  legacy.pragma('user_version = 1');
  legacy.prepare('INSERT INTO settings VALUES (?,?)').run('zone',zone);
  legacy.prepare('INSERT INTO courses (id,spec) VALUES (?,?)').run('legacy',JSON.stringify(spec));
  legacy.prepare('INSERT INTO subscriptions VALUES (?,?,?)').run(endpoint,'{}',at('07:00'));
 }finally{legacy.close();}
 completed(cli(['--restore',snapshot,target]));
 const restored=new Store(target,zone);
 try{
  expect(restored.list(at('09:01'))).toMatchObject([{id:'legacy',spec:{name:'Демо'}}]);
  expect(counts(restored.raw)).toEqual(access.map(()=>0));
 }finally{restored.raw.close();}
});

it.each(['','-wal','-shm','-journal'])('refuses an occupied restore target (%s)',suffix=>{
 const snapshot=join(dir,'snapshot.sqlite'), target=join(dir,'target.sqlite'), existing=target+suffix;
 new Store(snapshot,zone).raw.close();
 writeFileSync(existing,'preserve me');
 const result=cli(['--restore',snapshot,target]);
 expect(result.status).toBe(1);
 expect(result.stderr).toMatch(/destination.*exists/iu);
 expect(readFileSync(existing,'utf8')).toBe('preserve me');
 expect(readdirSync(dir).sort()).toEqual(['snapshot.sqlite','target.sqlite'+suffix]);
});

it('cannot publish a backup at the live database’s sidecar path',()=>{
 const live=join(dir,'live.sqlite'), target=live+'-wal';
 new Store(live,zone).raw.close();
 expect(existsSync(target)).toBe(false);
 const result=cli([target],live);
 expect(result.status).toBe(1);
 expect(result.stderr).toMatch(/destination.*sidecar path/iu);
 expect(readdirSync(dir)).toEqual(['live.sqlite']);
});

it('rejects a restore source with sidecars rather than silently dropping WAL data',()=>{
 const snapshot=join(dir,'snapshot.sqlite'), target=join(dir,'target.sqlite');
 const db=new Store(snapshot,zone);
 try{
  expect(existsSync(snapshot+'-wal')).toBe(true);
  const result=cli(['--restore',snapshot,target]);
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/source.*sidecars/iu);
  expect(existsSync(target)).toBe(false);
 }finally{db.raw.close();}
});

it('does not publish a restore when the snapshot has the wrong time zone',()=>{
 const snapshot=join(dir,'snapshot.sqlite'), target=join(dir,'target.sqlite');
 new Store(snapshot,zone).raw.close();
 const result=cli(['--restore',snapshot,target],undefined,'UTC');
 expect(result.status).toBe(1);
 expect(result.stderr).toContain('APP_TZ does not match');
 expect(readdirSync(dir)).toEqual(['snapshot.sqlite']);
});

it('does not publish a restore from a corrupt snapshot',()=>{
 const snapshot=join(dir,'snapshot.sqlite'), target=join(dir,'target.sqlite');
 writeFileSync(snapshot,'not a SQLite database');
 const result=cli(['--restore',snapshot,target]);
 expect(result.status).toBe(1);
 expect(result.stderr).toMatch(/not a database/iu);
 expect(readdirSync(dir)).toEqual(['snapshot.sqlite']);
});
