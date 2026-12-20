import {test} from 'node:test';
import assert from 'node:assert/strict';
import '../billing.js';
import '../activity.js';
const event=(id,officer,at,status='Bersedia lanjut')=>({id,officer,at,status});
const row=(id,events,extra={})=>({id,customerId:id,billingCycle:'1',customerStatus:'ISOLIR',billingType:'Reguler',history:JSON.stringify(events),...extra});
const now=new Date('2026-12-08T06:00:00Z');
test('counts each customer once per actor, independent of current assignment',()=>{
 const data=FollowupActivity.activity([
 row('001',[event('a','Siti','2026-12-08T01:00:00Z'),event('b','Siti','2026-12-08T02:00:00Z'),event('c','Atika','2026-12-08T03:00:00Z')],{officer:'Indah'}),
 row('002',[event('d','Atika','2026-12-08T01:00:00Z')]),
 row('003',[event('e','Indah','2026-12-08T01:00:00Z')],{billingType:'Fasum'}),
 row('004',[event('f','Siti','2026-12-08T01:00:00Z')],{customerStatus:'PERANGKAT SUDAH DIAMBIL'})
 ],['Siti','Atika','Indah'],'day',now);
 assert.equal(data.total,2);
 assert.deepEqual(data.ranking.map(r=>[r.name,r.count]),[['Atika',2],['Siti',1],['Indah',0]]);
});
test('periods follow WIB boundaries and exclude resets and future events',()=>{
 const records=[row('1',[event('a','Siti','2026-12-07T17:01:00Z')]),row('2',[event('b','Siti','2026-12-07T16:59:00Z')]),row('3',[event('c','Siti','2026-12-01T10:00:00Z')]),row('4',[event('d','Siti','2026-12-08T07:00:00Z')]),row('5',[event('e','Siti','2026-12-08T01:00:00Z','Belum di follow up')])];
 assert.equal(FollowupActivity.activity(records,['Siti'],'day',now).total,1);
 assert.equal(FollowupActivity.activity(records,['Siti'],'week',now).total,2);
 assert.equal(FollowupActivity.activity(records,['Siti'],'month',now).total,3);
});
test('tied scores share a rank and zero scores have no winner',()=>{
 const data=FollowupActivity.activity([row('1',[event('a','Siti',now.toISOString())]),row('2',[event('b','Atika',now.toISOString())])],['Siti','Atika','Indah'],'day',now);
 assert.deepEqual(data.ranking.map(r=>r.rank),[1,1,0]);
});

test('all-time ranking includes prior months and years and does not reset at the next WIB day',()=>{
 const records=[
  row('1',[event('a','Siti','2025-01-01T01:00:00Z')]),
  row('2',[event('b','Siti','2026-11-01T01:00:00Z'),event('c','Siti','2026-12-08T01:00:00Z')]),
  row('3',[event('d','Atika','2026-12-07T16:59:00Z')]),
  row('4',[event('e','Atika','2026-12-09T07:00:00Z')]),
  row('5',[event('f','Siti','2026-12-01T01:00:00Z','Belum di follow up')])
 ];
 const current=FollowupActivity.activity(records,['Siti','Atika'],'all',now);
 assert.equal(current.total,3);
 assert.deepEqual(current.ranking.map(r=>[r.name,r.count]),[['Siti',2],['Atika',1]]);
 const tomorrow=FollowupActivity.activity(records,['Siti','Atika'],'all',new Date('2026-12-09T01:00:00Z'));
 assert.deepEqual(tomorrow,current);
 assert.deepEqual(FollowupActivity.activity(records,['Siti','Atika'],undefined,now),current);
});
