import {chmodSync} from 'node:fs';
import {app} from './app.js';
import {dataConfig,webConfig} from './config.js';
import {pushConfig} from './push.js';
import {Store} from './store.js';
process.umask(0o077);
const {file,zone}=dataConfig(), cfg=webConfig(), push=pushConfig();
const store=new Store(file,zone);
chmodSync(file,0o600);
const server=app(store,{...cfg,...push,staticRoot:'web/dist'});
await server.listen({host:cfg.host,port:cfg.port});
console.log(`HTTP server ready on ${cfg.host}:${cfg.port}`);
for (const signal of ['SIGINT','SIGTERM'] as const) process.once(signal,()=>{
 void server.close().finally(()=>store.raw.close());
});
