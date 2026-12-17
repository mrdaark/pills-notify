import {createHash,randomBytes,scryptSync,timingSafeEqual} from 'node:crypto';
import type Database from 'better-sqlite3';

const remembered=30*24*60*60, browserOnly=12*60*60;
const failureWindow=5*60_000, failureLimit=120;
const receiptLifetime=5*60_000, receiptLimit=64;
const tokenFormat=/^[A-Za-z0-9_-]{43}$/u;
const digest=(values:string[])=>createHash('sha256').update(JSON.stringify(values)).digest();
const revokeAccess=(db:Database.Database)=>db.exec('DELETE FROM auth_sessions; DELETE FROM push_actions; DELETE FROM subscriptions');
export const revocationReceiptsKey='auth_revoke_receipts';

type Credentials={username:string;password:string;remember:boolean};
type Revocation={operationId:string;sessionTag:string};
type Receipt={operationHash:string;tagHash:string;revokedScope:string;expiresAt:number};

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
 const readScope=db.prepare("SELECT value FROM settings WHERE key='auth_scope'").pluck();
 const writeScope=db.prepare("INSERT INTO settings (key,value) VALUES ('auth_scope',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
 const rotateScope=()=>writeScope.run(randomBytes(32).toString('hex'));
 // Keep a small, insertion-ordered journal in the existing settings table.
 // These receipts confirm completed mutations; they never authorize access.
 const readReceipts=db.prepare('SELECT value FROM settings WHERE key=?').pluck();
 const saveReceipts=db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
 const clearReceipts=db.prepare('DELETE FROM settings WHERE key=?');
 function pruneReceipts(now:number){
  const stored=readReceipts.get(revocationReceiptsKey);
  if(typeof stored!=='string')return [];
  const receipts=JSON.parse(stored) as Receipt[];
  const live=receipts.filter(receipt=>receipt.expiresAt>now);
  if(live.length===0)clearReceipts.run(revocationReceiptsKey);
  else if(live.length!==receipts.length)saveReceipts.run(revocationReceiptsKey,JSON.stringify(live));
  return live;
 }
 // A new salt is an epoch: a stale process loses access and rolling back a password
 // cannot bring back sessions from an earlier epoch. Store only a salted verifier.
 const epoch=db.transaction(()=>{
  const old=identity.get() as {salt:string;verifier:string}|undefined;
  if(old&&old.verifier===verifier(old.salt)){
   if(!readScope.get())rotateScope();
   return old.salt;
  }
  const salt=randomBytes(16).toString('hex');
  db.prepare(`INSERT INTO auth_identity VALUES (1,?,?)
   ON CONFLICT(singleton) DO UPDATE SET salt=excluded.salt,verifier=excluded.verifier`).run(salt,verifier(salt));
  db.exec('DELETE FROM auth_sessions; DELETE FROM auth_throttle');
  if(old)revokeAccess(db);
  rotateScope();
  return salt;
 }).immediate();
 const hash=(token:string)=>createHash('sha256').update(token).digest('hex');
 // This derived, non-authorizing label scopes browser broadcasts. Never expose
 // the cookie or its stored hash to JavaScript.
 const tag=(tokenHash:string)=>createHash('sha256').update('pills-notify:auth-tag:').update(tokenHash).digest('hex');
 function presented(header:string|undefined){
  const values=header?.split(';').map(part=>part.trim()).filter(part=>part.startsWith(`${name}=`));
  if(values?.length!==1)return;
  const token=values[0].slice(name.length+1);
  return tokenFormat.test(token)?hash(token):undefined;
 }
 const lookup=db.prepare(`SELECT settings.value AS scope FROM auth_sessions JOIN settings ON settings.key='auth_scope'
  WHERE token_hash=? AND expires_at>? AND EXISTS (SELECT 1 FROM auth_identity WHERE singleton=1 AND salt=?)`);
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
  pruneReceipts(now);
  const old=presented(previous);
  const replacedTag=old&&remove.run(old).changes?tag(old):undefined;
  const token=randomBytes(32).toString('base64url'), tokenHash=hash(token);
  save.run(tokenHash,now+(payload.remember?remembered:browserOnly)*1000);
  return {kind:'ok',sessionTag:tag(tokenHash),scope:readScope.get() as string,replacedTag,cookie:`${name}=${token}; ${flags}${payload.remember?`; Max-Age=${remembered}`:''}`} as const;
 });
 const activeSession=(header:string|undefined,now:number)=>{
  const token=presented(header);
  const row=token?lookup.get(token,now,epoch) as {scope:string}|undefined:undefined;
  return token&&row?{token,scope:row.scope}:undefined;
 };
 const revokeAll=db.transaction((header:string|undefined,clock:()=>number,operation?:Revocation)=>{
  const now=clock(), receipts=pruneReceipts(now);
  const request=operation&&{
   operationHash:hash(`pills-notify:revoke-id:${operation.operationId}`),
   tagHash:hash(`pills-notify:revoke-tag:${operation.sessionTag}`),
  };
  if(request){
   const receipt=receipts.find(saved=>saved.operationHash===request.operationHash);
   if(receipt)return receipt.tagHash===request.tagHash
    ?{kind:'ok',revokedScope:receipt.revokedScope} as const
    :{kind:'conflict'} as const;
  }
  const active=activeSession(header,now);
  if(!active||(operation&&tag(active.token)!==operation.sessionTag))return {kind:'unauthorized'} as const;
  revokeAccess(db);
  rotateScope();
  if(request){
   receipts.push({...request,revokedScope:active.scope,expiresAt:now+receiptLifetime});
   saveReceipts.run(revocationReceiptsKey,JSON.stringify(receipts.slice(-receiptLimit)));
  }
  return {kind:'ok',revokedScope:active.scope} as const;
 });
 return {
  authorized:(header:string|undefined,now:number)=>Boolean(activeSession(header,now)),
  sessionView(header:string|undefined,now:number){
   const active=activeSession(header,now);
   return active?{sessionTag:tag(active.token),scope:active.scope}:undefined;
  },
  revokeAll:(header:string|undefined,clock:()=>number,operation?:Revocation)=>revokeAll.immediate(header,clock,operation),
  login(payload:Credentials,header:string|undefined,now:number){return issue.immediate(payload,header,now);},
  logout(header:string|undefined){
   const token=presented(header);
   if(token)db.transaction(()=>{if(activeIdentity.get(epoch))remove.run(token);}).immediate();
  },
 };
}
