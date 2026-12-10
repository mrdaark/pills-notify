import {createHash,randomBytes,scryptSync,timingSafeEqual} from 'node:crypto';
import type Database from 'better-sqlite3';

const remembered=30*24*60*60, browserOnly=12*60*60;
const failureWindow=5*60_000, failureLimit=120;
const tokenFormat=/^[A-Za-z0-9_-]{43}$/u;
const digest=(values:string[])=>createHash('sha256').update(JSON.stringify(values)).digest();
const revokeAccess=(db:Database.Database)=>db.exec('DELETE FROM auth_sessions; DELETE FROM push_actions; DELETE FROM subscriptions');

type Credentials={username:string;password:string;remember:boolean};

export function sessions(db:Database.Database, config:{origin:string;user:string;password:string}){
 const origin=new URL(config.origin);
 const secure=origin.protocol==='https:';
 if(!secure&&(origin.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(origin.hostname)))
  throw new Error('Sessions require HTTPS or loopback HTTP.');
 const name=secure?'__Host-pills_session':'pills_session_local';
 const flags=`Path=/; HttpOnly; SameSite=Lax${secure?'; Secure':''}`;
 const expected=digest([config.user,config.password]);
 const identity=db.prepare('SELECT salt,verifier FROM auth_identity WHERE singleton=1');
 const activeIdentity=db.prepare('SELECT 1 FROM auth_identity WHERE singleton=1 AND salt=?');
 const credentials=JSON.stringify([config.origin,config.user,config.password]);
 const verifier=(salt:string)=>scryptSync(credentials,Buffer.from(salt,'hex'),32).toString('hex');
 // A new salt is an epoch: a stale process loses access and rolling back a password
 // cannot bring back sessions from an earlier epoch. Store only a salted verifier.
 const epoch=db.transaction(()=>{
  const old=identity.get() as {salt:string;verifier:string}|undefined;
  if(old&&old.verifier===verifier(old.salt))return old.salt;
  const salt=randomBytes(16).toString('hex');
  db.prepare(`INSERT INTO auth_identity VALUES (1,?,?)
   ON CONFLICT(singleton) DO UPDATE SET salt=excluded.salt,verifier=excluded.verifier`).run(salt,verifier(salt));
  db.exec('DELETE FROM auth_sessions; DELETE FROM auth_throttle');
  if(old)revokeAccess(db);
  return salt;
 }).immediate();
 const hash=(token:string)=>createHash('sha256').update(token).digest('hex');
 function presented(header:string|undefined){
  const values=header?.split(';').map(part=>part.trim()).filter(part=>part.startsWith(`${name}=`));
  if(values?.length!==1)return;
  const token=values[0].slice(name.length+1);
  return tokenFormat.test(token)?hash(token):undefined;
 }
 const lookup=db.prepare('SELECT 1 FROM auth_sessions WHERE token_hash=? AND expires_at>? AND EXISTS (SELECT 1 FROM auth_identity WHERE singleton=1 AND salt=?)');
 const remove=db.prepare('DELETE FROM auth_sessions WHERE token_hash=?');
 const prune=db.prepare('DELETE FROM auth_sessions WHERE expires_at<=?');
 const readLimit=db.prepare('SELECT until_at,failures FROM auth_throttle WHERE singleton=1');
 const writeLimit=db.prepare(`INSERT INTO auth_throttle VALUES (1,?,?)
   ON CONFLICT(singleton) DO UPDATE SET until_at=excluded.until_at, failures=excluded.failures`);
 const save=db.prepare('INSERT INTO auth_sessions (token_hash,expires_at) VALUES (?,?)');
 const issue=db.transaction((payload:Credentials, previous:string|undefined, now:number)=>{
  if(!activeIdentity.get(epoch))return {kind:'stale'} as const;
  // The trusted edge also applies a substantially lower per-client request rate.
  const limit=readLimit.get() as {until_at:number;failures:number}|undefined;
  const current=limit&&limit.until_at>now?limit:undefined;
  if(current&&current.failures>=failureLimit)return {kind:'limited',retry:Math.ceil((current.until_at-now)/1000)} as const;
  if(!timingSafeEqual(expected,digest([payload.username,payload.password]))){
   writeLimit.run(current?.until_at??now+failureWindow,(current?.failures??0)+1);
   return {kind:'invalid'} as const;
  }
  prune.run(now);
  const old=presented(previous);
  if(old)remove.run(old);
  const token=randomBytes(32).toString('base64url');
  save.run(hash(token),now+(payload.remember?remembered:browserOnly)*1000);
  return {kind:'ok',cookie:`${name}=${token}; ${flags}${payload.remember?`; Max-Age=${remembered}`:''}`} as const;
 });
 const authorized=(header:string|undefined,now:number)=>{
  const token=presented(header);return Boolean(token&&lookup.get(token,now,epoch));
 };
 const expiredCookie=`${name}=; ${flags}; Max-Age=0`;
 const revokeAll=db.transaction((header:string|undefined,now:number)=>{
  if(!authorized(header,now))return undefined;
  revokeAccess(db);
  return expiredCookie;
 });
 return {
  authorized,
  revokeAll:(header:string|undefined,now:number)=>revokeAll.immediate(header,now),
  login(payload:Credentials,header:string|undefined,now:number){return issue.immediate(payload,header,now);},
  logout(header:string|undefined){
   const token=presented(header);
   if(token)db.transaction(()=>{if(activeIdentity.get(epoch))remove.run(token);}).immediate();
   return expiredCookie;
  },
 };
}
