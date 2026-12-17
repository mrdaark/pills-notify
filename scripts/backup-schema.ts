import type Database from 'better-sqlite3';

export const snapshotApplicationId=0x50494c4c; // PILL
const latestSchemaVersion=8;

// Minimum column sets introduced by the corresponding Store migrations.
const schema:Record<number,Record<string,readonly string[]>>={
 1:{
  settings:['key','value'],
  courses:['id','source','spec','revision'],
  versions:['course_id','revision','effective','eligible_from','spec'],
  marks:['id','date','course_id','status','marked_at','event'],
  subscriptions:['endpoint','value','created'],
  jobs:['endpoint','day','at','state','attempts','next_at'],
  deliveries:['endpoint','event_id','day'],
 },
 2:{mark_revisions:['event_id','date','course_id','revision']},
 3:{push_failures:['failed_at']},
 5:{push_misses:['missed_at']},
 6:{push_actions:['token_hash','endpoint','event_id','version','mark_revision','expires_at']},
 7:{push_rejections:['endpoint','event_id','version','mark_revision','day'],jobs:['failure_reported']},
 8:{auth_sessions:['token_hash','expires_at'],auth_identity:['singleton','salt','verifier'],auth_throttle:['singleton','until_at','failures']},
};

const uniqueKeys:Record<number,Record<string,readonly (readonly string[])[]>>={
 1:{settings:[['key']],courses:[['id'],['source']],versions:[['course_id','revision'],['course_id','effective']],marks:[['id']],
  subscriptions:[['endpoint']],jobs:[['endpoint','day','at']],deliveries:[['endpoint','event_id']]},
 2:{mark_revisions:[['event_id']]},
 6:{push_actions:[['token_hash']]},
 7:{push_rejections:[['endpoint','event_id','version','mark_revision']]},
 8:{auth_sessions:[['token_hash']],auth_identity:[['singleton']],auth_throttle:[['singleton']]},
};

export function validateSnapshot(db:Database.Database){
 if(db.pragma('integrity_check',{simple:true})!=='ok')throw new Error('SQLite integrity check failed.');
 const applicationId=db.pragma('application_id',{simple:true});
 if(applicationId!==0&&applicationId!==snapshotApplicationId)throw new Error('Snapshot has an unrecognized SQLite application ID.');
 const version=db.pragma('user_version',{simple:true});
 if(typeof version!=='number'||version<1||version>latestSchemaVersion)throw new Error(`Unsupported database schema version: ${version}.`);

 const table=db.prepare("SELECT 1 FROM pragma_table_list WHERE schema='main' AND name=? AND type='table'");
 const columns=db.prepare("SELECT name FROM pragma_table_xinfo(?, 'main') WHERE hidden=0").pluck();
 const indexList=db.prepare(`SELECT name FROM pragma_index_list(?, 'main') WHERE "unique"=1 AND partial=0`).pluck();
 const indexCols=db.prepare("SELECT name FROM pragma_index_xinfo(?, 'main') WHERE key=1 ORDER BY seqno").pluck();
 const primaryCols=db.prepare("SELECT name FROM pragma_table_xinfo(?, 'main') WHERE pk>0 ORDER BY pk").pluck();
 for(let i=1;i<=version;i++){
  for(const [name,required] of Object.entries(schema[i]??{})){
   if(!table.get(name))throw new Error(`Snapshot is missing required table ${name}.`);
   const present=new Set(columns.all(name));
   for(const column of required){
    if(!present.has(column))throw new Error(`Snapshot is missing required column ${name}.${column}.`);
   }
  }
  for(const [name,required] of Object.entries(uniqueKeys[i]??{})){
   const keys=[primaryCols.all(name),...indexList.all(name).map(index=>indexCols.all(index))];
   for(const columns of required){
    if(!keys.some(key=>key.length===columns.length&&key.every((column,j)=>column===columns[j])))
     throw new Error(`Snapshot is missing the ${name} unique key (${columns.join(', ')}).`);
   }
  }
 }

 // Subscription deletion must also remove device-specific state, both here and in the app.
 const cascade=db.prepare(`SELECT 1 FROM pragma_foreign_key_list(?, 'main') GROUP BY id
  HAVING count(*)=1 AND max("table"='subscriptions' AND "from"='endpoint' AND "to"='endpoint' AND on_delete='CASCADE')=1`);
 for(const [name,since] of [['jobs',1],['deliveries',1],['push_actions',6],['push_rejections',7]] as const){
  if(version>=since&&!cascade.get(name))throw new Error(`Snapshot is missing the ${name} subscription cascade.`);
 }
 if(!db.prepare("SELECT value FROM settings WHERE key='zone'").pluck().get())
  throw new Error('Snapshot is missing the schedule time zone.');
}
