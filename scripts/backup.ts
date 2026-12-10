import {chmodSync,copyFileSync,linkSync,lstatSync,mkdtempSync,rmSync,statSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import Database from 'better-sqlite3';
import {dataConfig} from '../src/server/config.js';
import {Store} from '../src/server/store.js';

const sidecars=['-wal','-shm','-journal'];
const exists=(path:string)=>Boolean(lstatSync(path,{throwIfNoEntry:false}));
const hasSidecars=(path:string)=>sidecars.some(suffix=>exists(path+suffix));

function requireNewDestination(path:string){
 if(sidecars.some(suffix=>path.endsWith(suffix)))throw new Error('Destination must not be a SQLite sidecar path.');
 if(exists(path)||hasSidecars(path))throw new Error('Destination or one of its SQLite sidecars already exists. Choose a new path.');
}

function scrubCopy(path:string,zone:string){
 // A legitimate snapshot always has a schema and a persisted zone. Do not initialize
 // a blank file or an unrelated database and report it as a successful recovery.
 const copy=new Database(path,{fileMustExist:true});
 try{
  if(copy.pragma('integrity_check',{simple:true})!=='ok')throw new Error('SQLite integrity check failed.');
  if(!copy.prepare("SELECT value FROM settings WHERE key='zone'").pluck().get())
   throw new Error('Snapshot is missing the schedule time zone.');
 }finally{copy.close();}

 // Migrate older snapshots and verify APP_TZ only on the private copy, never the source.
 const {raw:db}=new Store(path,zone);
 try{
  if(db.pragma('journal_mode = DELETE',{simple:true})!=='delete')throw new Error('Could not make a standalone SQLite file.');
  db.pragma('secure_delete = ON');
  db.transaction(()=>{
   db.exec(`DELETE FROM auth_sessions;
            DELETE FROM auth_throttle;
            DELETE FROM auth_identity;
            DELETE FROM push_actions;
            DELETE FROM subscriptions;`); // Foreign keys also clear jobs, deliveries and push rejections.
   if(db.prepare('PRAGMA foreign_key_check').get())throw new Error('Snapshot contains inconsistent foreign keys.');
  }).immediate();
  // Rebuild the file so freed pages from older snapshots do not retain access/device data.
  db.exec('VACUUM');
 }finally{db.close();}
}

async function run(args:string[]){
 const restore=args[0]==='--restore';
 if(args.length!==(restore?3:1)||args.some(arg=>!arg.trim()))
  throw new Error(restore?'Usage: npm run restore -- SNAPSHOT NEW_DB_PATH':'Usage: npm run backup -- NEW_SNAPSHOT_PATH');
 const {file,zone}=dataConfig();
 const source=restore?resolve(args[1]):file, target=resolve(args.at(-1)!);
 const sourceInfo=(restore?lstatSync:statSync)(source,{throwIfNoEntry:false});
 if(!sourceInfo?.isFile())throw new Error('Source must be an existing regular SQLite file.');
 if(restore&&hasSidecars(source))throw new Error('Restore source has SQLite sidecars. Use a standalone snapshot.');
 requireNewDestination(target);

 const staging=mkdtempSync(join(dirname(target),'.sqlite-snapshot-'));
 const copy=join(staging,'database.sqlite');
 try{
  if(restore){
   copyFileSync(source,copy);
   if(hasSidecars(source))throw new Error('Restore source has SQLite sidecars. Use a standalone snapshot.');
  }else{
   const live=new Database(source,{readonly:true,fileMustExist:true});
   try{await live.backup(copy);}finally{live.close();}
  }
  chmodSync(copy,0o600);
  scrubCopy(copy,zone);
  if(hasSidecars(copy))throw new Error('Could not make a standalone SQLite file.');
  requireNewDestination(target);
  linkSync(copy,target); // Atomic publication without replacing even a concurrently created file.
  console.log(restore?'SQLite restore prepared. Sign in again and re-enable notifications on each device.':'Sanitized SQLite backup created.');
 }finally{rmSync(staging,{recursive:true,force:true});}
}

process.umask(0o077);
try{await run(process.argv.slice(2));}
catch(err){console.error(err instanceof Error?err.message:err);process.exitCode=1;}
