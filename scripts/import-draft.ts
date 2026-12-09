import {readFileSync,chmodSync} from 'node:fs';
import {dataConfig} from '../src/server/config.js';
import {parseDraft,saveDrafts} from '../src/server/importer.js';
import {Store} from '../src/server/store.js';
process.umask(0o077);
const source=process.argv[2];
if(!source)throw new Error('Usage: npm run import:draft -- /absolute/path/to/plan.md [--check-only]');
const parsed=parseDraft(readFileSync(source,'utf8'));
const info={courses:parsed.entries.length,dailyRows:parsed.rows,requiresConfirmation:parsed.entries.filter(e=>e.spec.approvalRequired).length};
if(process.argv.includes('--check-only'))console.log(JSON.stringify(info));
else{
 const {file,zone}=dataConfig(); const store=new Store(file,zone);
 try{
  chmodSync(file,0o600);
  const newDrafts=saveDrafts(store,parsed.entries);
  console.log(JSON.stringify({...info,newDrafts,activated:0}));
 }finally{store.raw.close();}
}
