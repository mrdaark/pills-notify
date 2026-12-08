import type {PushSubscription} from 'web-push';
import {localDate,plusDays} from '../schedule.js';
import {Store,type Event} from './store.js';

const WINDOW=10*60_000;
type Payload={tag:string;date:string;test?:true};
export type Sender=(subscription:PushSubscription,payload:Payload,ttl:number)=>Promise<unknown>;
type Job={endpoint:string;day:string;at:number;state:string;attempts:number;next_at:number};
function status(error:unknown):number {
  return error&&typeof error==='object'&&'statusCode' in error&&typeof error.statusCode==='number'?error.statusCode:0;
}
export function isGone(error:unknown){return [404,410].includes(status(error));}
const filter=(item:Event)=>item.mark===null&&item.eligibleFrom<=item.at;

export async function pump(db:Store,now:number,send:Sender,clock:()=>number=()=>now):Promise<void> {
  const today=localDate(now,db.zone), yesterday=plusDays(today,-1);
  const endpoints=db.raw.prepare('SELECT endpoint,created FROM subscriptions').all() as {endpoint:string;created:number}[];
  if(!endpoints.length)return;
  const plan=[...db.day(yesterday),...db.day(today)].filter(e=>filter(e)&&e.at+WINDOW>now);
  db.raw.transaction(()=>{
   const q=db.raw.prepare(`INSERT INTO jobs(endpoint,day,at,state) VALUES (?,?,?,'pending')
     ON CONFLICT(endpoint,day,at) DO UPDATE SET state='pending',
       attempts=CASE WHEN state='done' THEN 0 ELSE attempts END,
       next_at=CASE WHEN state='done' THEN 0 ELSE next_at END
     WHERE state IN ('cancelled','done')`);
   const delivered=db.raw.prepare('SELECT 1 FROM deliveries WHERE endpoint=? AND event_id=?');
   for(const e of plan)for(const sub of endpoints){
    if(sub.created<=e.at&&!delivered.get(sub.endpoint,e.id))q.run(sub.endpoint,e.date,e.at);
   }
   db.raw.prepare("UPDATE jobs SET state='failed' WHERE state='pending' AND at<=?").run(now-WINDOW);
   db.raw.prepare('DELETE FROM jobs WHERE day<?').run(plusDays(today,-7));
   db.raw.prepare('DELETE FROM deliveries WHERE day<?').run(plusDays(today,-7));
  }).immediate();
  const jobs=db.raw.prepare("SELECT * FROM jobs WHERE state='pending' AND at<=? AND next_at<=? ORDER BY at").all(now,now) as Job[];
  for(const candidate of jobs){
   const atNow=clock();
   if(atNow>=candidate.at+WINDOW)continue;
   const context=db.raw.transaction(()=>{
    const job=db.raw.prepare("SELECT * FROM jobs WHERE endpoint=? AND day=? AND at=? AND state='pending' AND next_at<=?").get(candidate.endpoint,candidate.day,candidate.at,atNow) as Job|undefined;
    if(!job)return null;
    const sub=db.subscription(job.endpoint);
    if(!sub)return null;
    const delivered=db.raw.prepare('SELECT 1 FROM deliveries WHERE endpoint=? AND event_id=?');
    const events=db.day(job.day).filter(e=>e.at===job.at&&filter(e)&&!delivered.get(job.endpoint,e.id));
    if(!events.length){db.raw.prepare("UPDATE jobs SET state='cancelled' WHERE endpoint=? AND day=? AND at=?").run(job.endpoint,job.day,job.at);return null;}
    db.raw.prepare('UPDATE jobs SET attempts=attempts+1,next_at=? WHERE endpoint=? AND day=? AND at=?')
      .run(atNow+Math.min(30_000*2**job.attempts,180_000),job.endpoint,job.day,job.at);
    return {sub,events,job};
   }).immediate();
   if(!context)continue;
   const {sub,events,job}=context;
   try {
    await send(sub,{tag:`intake-${job.day}-${events[0].time}`,date:job.day},Math.floor((job.at+WINDOW-atNow)/1000));
    db.raw.transaction(()=>{
     if(!db.subscription(job.endpoint))return;
     const insert=db.raw.prepare('INSERT OR IGNORE INTO deliveries VALUES (?,?,?)');
     for(const e of events)insert.run(job.endpoint,e.id,e.date);
     db.raw.prepare("UPDATE jobs SET state='done' WHERE endpoint=? AND day=? AND at=?").run(job.endpoint,job.day,job.at);
    }).immediate();
   }catch(error){
    const code=status(error);
    if(isGone(error))db.removeSubscription(job.endpoint);
    else if(code>=400&&code<500&&code!==429){
     db.raw.prepare("UPDATE jobs SET state='failed' WHERE endpoint=? AND day=? AND at=?").run(job.endpoint,job.day,job.at);
    }
   }
  }
}
