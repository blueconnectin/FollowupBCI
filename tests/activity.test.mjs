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

test('work queue counts only latest actionable billing cycles including due and verify',()=>{
 const records=[
  row('a',[],{id:'a-old',customerId:'a',billingCycle:'1',status:Billing.statuses[0],reminder:'2026-12-01'}),
  row('a',[],{id:'a-new',customerId:'a',billingCycle:'2',status:Billing.statuses[0],paymentStatus:'Belum bayar',reminder:'2026-12-08'}),
  row('b',[],{status:Billing.statuses[2],paymentStatus:'Menunggu verifikasi',reminder:'2026-12-07'}),
  row('c',[],{status:Billing.statuses[0],paymentStatus:'Sudah bayar',reminder:'2026-12-07'}),
  row('d',[],{status:Billing.statuses[0],billingType:'FASUM',reminder:'2026-12-07'})
 ];
 assert.deepEqual(FollowupActivity.workQueue(records,now),{active:2,pending:1,due:2,overdue:1,verify:1});
 assert.deepEqual(FollowupActivity.prioritize(records,records,now).slice(0,2).map(r=>r.id),['b','a-new']);
});
test('prioritization sorts overdue, today, uncontacted and then others without altering original',()=>{
 const records=[
 row('a',[],{paymentStatus:'Menunggu verifikasi',status:Billing.statuses[2]}),
 row('b',[],{paymentStatus:'Belum bayar',status:Billing.statuses[0],isolationDays:'11'}),
 row('c',[],{paymentStatus:'Belum bayar',status:Billing.statuses[0],isolationDays:'25'}),
 row('d',[],{paymentStatus:'Belum bayar',status:Billing.statuses[0],reminder:'2026-12-08'}),
 row('e',[],{paymentStatus:'Belum bayar',status:Billing.statuses[2],reminder:'2026-12-07'}),
 row('f',[],{paymentStatus:'Sudah bayar',status:Billing.statuses[0],reminder:'2026-12-01'})
 ];
 assert.deepEqual(FollowupActivity.prioritize(records,records,now).map(r=>r.id),['e','d','c','b','a','f']);
 assert.equal(records[0].id,'a');
});
test('activity CSV is formula safe and contains aggregate counts only',()=>{
 const csv=FollowupActivity.csvActivity({ranking:[{name:'=danger()',count:2,rank:1},{name:'Uji "dua"',count:0,rank:0}]});
 assert.match(csv,/"'=danger\(\)","2","1"/);
 assert.match(csv,/"Uji ""dua""","0",""/);
});

test('snapshot reconciles counts on one current-cycle active cohort without counting confirmed paid or exclusions as pending',()=>{
 const pending=Billing.statuses[0], report='Sudah bayar';
 const records=[
  row('a',[],{id:'a-old',customerId:'a',billingCycle:'1',status:pending,paymentStatus:'Belum bayar'}),
  row('a',[],{id:'a-new',customerId:'a',billingCycle:'2',status:pending,paymentStatus:'Sudah bayar'}),
  row('b',[],{status:pending,paymentStatus:'Belum bayar'}),
  row('c',[],{status:report,paymentStatus:'Menunggu verifikasi',reminder:'2026-12-08'}),
  row('d',[],{status:pending,paymentStatus:'Belum bayar',billingType:'FASUM'}),
  row('e',[],{status:pending,paymentStatus:'Belum bayar',customerStatus:'PERANGKAT SUDAH DIAMBIL'}),
  row('f',[],{status:'Bersedia lanjut',paymentStatus:'Sudah bayar'}),
  row('g',[],{status:'Tidak ada respon/Jawaban',paymentStatus:'Belum bayar',customerStatus:'PERANGKAT SIAP DIAMBIL'}),
  {id:'legacy',status:'Belum di-follow up'}
 ];
 const s=FollowupActivity.summarizeBilling(records);
 assert.equal(s.latest.length,7);
 assert.equal(s.eligible.length,5);
 assert.equal(s.active.length,3);
 assert.equal(s.paid.length,2);
 assert.equal(s.followedUp,2);
 assert.equal(s.outcomes.get(pending),1);
 assert.equal(s.outcomes.get(report),1);
 assert.equal([...s.outcomes.values()].reduce((a,b)=>a+b,0),s.active.length);
 assert.equal([...s.customerStatuses.values()].reduce((a,b)=>a+b,0),s.latest.length);
 assert.equal(s.customerStatuses.get('AKTIF KEMBALI'),s.paid.length);
 assert.equal(FollowupActivity.workQueue(records,now,s).pending,s.outcomes.get(pending));
 assert.equal(FollowupActivity.workQueue(records,now,s).verify,1);
});

test('historical detail matches ranking, separates paid and previous billing cycles, and deduplicates team customers',()=>{
 const pending=Billing.statuses[0], followed=Billing.statuses[1], at='2026-12-07T01:00:00Z';
 const records=[
  row('a',[event('a1','Siti',at),event('a2','Atika',at)],{status:followed,officer:'Indah',paymentStatus:'Belum bayar'}),
  row('b',[event('b1','Siti',at)],{status:Billing.statuses[2],paymentStatus:'Sudah bayar'}),
  row('c',[event('c1','Atika',at)],{id:'c-old',customerId:'c',billingCycle:'1',status:followed,paymentStatus:'Belum bayar'}),
  row('c',[],{id:'c-new',customerId:'c',billingCycle:'2',status:pending,paymentStatus:'Belum bayar'}),
  row('d',[],{status:pending,paymentStatus:'Belum bayar'}),
  row('e',[event('e1','Siti',at)],{status:followed,billingType:'FASUM'}),
  row('f',[event('f1','Indah',at)],{status:followed,customerStatus:'PERANGKAT SUDAH DIAMBIL'})
 ];
 const snapshot=FollowupActivity.summarizeBilling(records);
 const detail=FollowupActivity.historicalSummary(records,['Siti','Atika','Indah'],now,snapshot);
 const ranking=FollowupActivity.activity(records,['Siti','Atika','Indah'],'all',now);
 assert.equal(detail.total,3);
 assert.equal(detail.total,ranking.total);
 assert.deepEqual(detail.ranking,ranking.ranking);
 assert.deepEqual([detail.current,detail.confirmed,detail.earlier],[1,1,1]);
 assert.equal(detail.current+detail.confirmed+detail.earlier,detail.total);
 assert.equal(detail.ranking.reduce((total,item)=>total+item.count,0),4);
 assert.equal(snapshot.followedUp,1);
 assert.equal(FollowupActivity.historicalSummary([],[],now).total,0);
});
