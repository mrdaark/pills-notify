import type {FastifyInstance} from 'fastify';
import {expect} from 'vitest';

export async function sessionHeaders(api:FastifyInstance,origin:string,username:string,password:string){
 const response=await api.inject({method:'POST',url:'/api/auth/login',headers:{origin},payload:{username,password,remember:true}});
 expect(response.statusCode).toBe(200);
 const header=response.headers['set-cookie'];
 const cookie=(Array.isArray(header)?header[0]:header)?.split(';',1)[0];
 if(!cookie)throw new Error('Login did not set a session cookie');
 return {origin,cookie};
}