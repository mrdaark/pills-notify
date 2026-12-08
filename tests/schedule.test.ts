import { describe, expect, it } from 'vitest';
import { checkedSpec, occurrences, localInstant } from '../src/schedule.js';
const base = {name:'Тестовый курс', start:'2027-01-31', length:{kind:'days',count:42},slots:[{id:'a',time:'08:00',dose:'Тест'},{id:'b',time:'14:00',dose:'Тест',throughDay:21}], approvalRequired:false, approved:false};
const spec = (p: Record<string,unknown> = {}) => checkedSpec({...base,...p}, true);
const day=(date:string,p:Record<string,unknown>={})=>occurrences('course',spec(p),date,'Europe/Moscow');
describe('calendar rules',()=>{
 it('starts on day one and changes phase after day 21',()=>{
  expect(day('2027-01-30')).toHaveLength(0); expect(day('2027-01-31')).toHaveLength(2);
  expect(day('2027-02-20')).toHaveLength(2); expect(day('2027-02-21')).toHaveLength(1);
  expect(day('2027-03-13')).toHaveLength(1); expect(day('2027-03-14')).toHaveLength(0);
 });
 it('uses the local date for parity, including 31 to 1',()=>{
  const p={slots:[{id:'a',time:'00:05',dose:'Даже',oddDose:'Нечётное'}]};
  expect(day('2027-01-31',p)[0].dose).toBe('Нечётное');
  expect(day('2027-02-01',p)[0].dose).toBe('Нечётное');
  expect(day('2027-02-02',p)[0].dose).toBe('Даже');
 });
 it('clamps a monthly anniversary and uses a half-open calendar interval',()=>{
  const p={start:'2028-01-31',length:{kind:'months',count:1}};
  expect(day('2028-02-28',p)).toHaveLength(1); expect(day('2028-02-29',p)).toHaveLength(0);
 });
 it('runs only in the three explicit cycle windows with breaks',()=>{
  const p={length:{kind:'cycles',starts:['2027-01-31','2027-03-01','2027-04-01']}};
  expect(day('2027-02-20',p)).toHaveLength(2); expect(day('2027-02-21',p)).toHaveLength(0);
  expect(day('2027-03-01',p)).toHaveLength(2); expect(day('2027-05-01',p)).toHaveLength(0);
 });
 it('rejects invalid local dates, incomplete cycles and unconfirmed activation',()=>{
  expect(()=>spec({start:'2027-02-29'})).toThrow();
  expect(()=>spec({length:{kind:'cycles',starts:['2027-01-31']}})).toThrow();
  expect(()=>spec({approvalRequired:true})).toThrow();
 });
 it('uses the first ambiguous DST instant and omits the nonexistent one',()=>{
  expect(localInstant('2027-03-28','02:30','Europe/Berlin')).toBeNull();
  expect(new Date(localInstant('2027-10-31','02:30','Europe/Berlin')!).toISOString()).toBe('2027-10-31T00:30:00.000Z');
 });
});
