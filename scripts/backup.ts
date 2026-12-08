import {randomUUID} from 'node:crypto';
import {chmodSync,linkSync,unlinkSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {dataConfig} from '../src/server/config.js';
import {Store} from '../src/server/store.js';
process.umask(0o077);
const destination=process.argv[2];
if(!destination)throw new Error('Pass the new backup file path.');
const target=resolve(destination);
const temporary=target+'.partial-'+randomUUID();
const {file,zone}=dataConfig();
if(!existsSync(file)||existsSync(target))throw new Error('Source missing or backup already exists.');
const store=new Store(file,zone);
try { await store.raw.backup(temporary); chmodSync(temporary,0o600);linkSync(temporary,target);console.log('SQLite backup created.'); }
finally{store.raw.close();if(existsSync(temporary))unlinkSync(temporary);}
