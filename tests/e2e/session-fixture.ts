import {expect,type BrowserContext} from '@playwright/test';

export async function login(context:BrowserContext,origin:string,username:string,password:string){
 const response=await context.request.post(`${origin}/api/auth/login`,{headers:{origin},data:{username,password,remember:true}});
 expect(response.status()).toBe(200);
 // BrowserContext.request reads and updates the same cookie jar as its pages.
}