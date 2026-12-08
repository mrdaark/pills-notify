import webpush from 'web-push';
import {z} from 'zod';
import type {Sender} from './queue.js';

const allow=['fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com'];
export const endpoint=z.url().max(5120).refine(raw=>{
 const u=new URL(raw);
 return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&allow.includes(u.hostname)&&u.pathname!=='/';
},'Сервис доставки этого браузера недоступен.');
const base64url=/^[\w-]+$/;
export const pushSchema=z.object({endpoint,detailed:z.boolean().default(false),keys:z.object({auth:z.string().length(22).regex(base64url).refine(s=>Buffer.from(s,'base64url').length===16),p256dh:z.string().length(87).regex(base64url).refine(s=>{const b=Buffer.from(s,'base64url');return b.length===65&&b[0]===4;})})});
export function pushConfig(env=process.env):{publicKey:string;send?:Sender}{
 const {VAPID_PUBLIC_KEY:publicKey,VAPID_PRIVATE_KEY:privateKey,VAPID_SUBJECT:subject}=env;
 if(!publicKey&&!privateKey&&!subject)return {publicKey:''};
 if(!publicKey||!privateKey||!subject)throw new Error('Set all three VAPID_* values, or none.');
 webpush.setVapidDetails(subject,publicKey,privateKey);
 const send:Sender=async (subscription,payload,ttl)=>{
  endpoint.parse(subscription.endpoint);
  return webpush.sendNotification(subscription,JSON.stringify(payload),{TTL:ttl,timeout:10_000,urgency:'normal'});
 };
 return {publicKey,send};
}
