import {resolve} from 'node:path';
export function dataConfig(env=process.env){
 const zone=env.APP_TZ;
 if(!zone)throw new Error('Set APP_TZ to the IANA time zone of the schedule.');
 return {zone,file:resolve(env.APP_DB??'state/app.sqlite')};
}
export function webConfig(env=process.env){
 const password=env.APP_PASSWORD;
 const user=env.APP_USER??'meds';
 if(!password || password.length<20)throw new Error('APP_PASSWORD must contain at least 20 characters.');
 if(!user || user.includes(':'))throw new Error('Invalid APP_USER.');
 const origin=new URL(env.PUBLIC_ORIGIN??'http://127.0.0.1:8080');
 if(origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash||
  !(origin.protocol==='https:'||origin.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(origin.hostname)))throw new Error('PUBLIC_ORIGIN must be the HTTPS origin or loopback HTTP.');
 const port=Number(env.PORT??'8080');
 if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid PORT.');
 return {origin:origin.origin,user,password,host:env.HOST??'127.0.0.1',port};
}
