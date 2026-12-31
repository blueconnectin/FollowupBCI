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

test('cumulative outcomes use the same unique team and officer credit units across repeated events and cycles',()=>{
 const at='2026-12-07T01:00:00Z', later='2026-12-08T01:00:00Z', early='2026-11-01T01:00:00Z';
 const reported=Billing.statuses[5], noAnswer=Billing.statuses[1], willing=Billing.statuses[2], thinking=Billing.statuses[4];
 const records=[
  // Shared customer: one team result, one result for each recorded officer, independent of assignment.
  row('a',[event('a1','Siti',early,noAnswer),event('a2','Siti',at,willing),event('a3','Atika',later,thinking)],{status:thinking,officer:'Indah',paymentStatus:'Belum bayar'}),
  // Self-report not yet verified.
  row('b',[event('b1','Siti',at,reported)],{status:reported,paymentStatus:'Menunggu verifikasi'}),
  // Confirmation takes precedence over the reported outcome of the followed cycle.
  row('c',[event('c1','Siti',at,reported)],{status:reported,paymentStatus:'Sudah bayar'}),
  // Historical paid cycle remains included even if the latest cycle is pending.
  row('d-old',[event('d1','Atika',early,willing)],{customerId:'d',billingCycle:'1',status:willing,paymentStatus:'Sudah bayar'}),
  row('d-new',[],{customerId:'d',billingCycle:'2',status:Billing.statuses[0],paymentStatus:'Belum bayar'}),
  // A later valid follow-up supersedes an older confirmed cycle.
  row('e-old',[event('e1','Siti',early,willing)],{customerId:'e',billingCycle:'1',status:willing,paymentStatus:'Sudah bayar'}),
  row('e-new',[event('e2','Siti',later,noAnswer)],{customerId:'e',billingCycle:'2',status:noAnswer,paymentStatus:'Belum bayar'}),
  // A same-cycle reopening is no longer a confirmed payment.
  row('f',[event('f1','Atika',early,reported)],{status:reported,paymentStatus:'Menunggu verifikasi'}),
  row('g',[],{paymentStatus:'Sudah bayar'}),
  row('h',[event('h1','Siti',at,willing)],{billingType:'FASUM'}),
  row('i',[event('i1','Siti',at,willing)],{customerStatus:'PERANGKAT SUDAH DIAMBIL'})
 ];
 const report=FollowupActivity.historicalSummary(records,['Siti','Atika','Indah'],now);
 assert.deepEqual(report.ranking,FollowupActivity.activity(records,['Siti','Atika','Indah'],'all',now).ranking);
 assert.equal(report.total,6);
 assert.equal([...report.outcomes.values()].reduce((a,b)=>a+b,0),report.total);
 assert.equal(report.outcomes.get('Aktif Kembali'),2);
 assert.equal(report.outcomes.get(reported),2);
 assert.equal(report.outcomes.get(thinking),1);
 assert.equal(report.outcomes.get(noAnswer),1);
 assert.equal(report.results.get('d').row.id,'d-old');
 assert.equal(report.results.get('e').row.id,'e-new');
 for(const item of report.ranking) {
  const detail=report.officerDetails.get(item.name);
  assert.equal([...detail.counts.values()].reduce((a,b)=>a+b,0),item.count);
  assert.equal(detail.results.size,item.count);
 }
 assert.equal(report.officerDetails.get('Siti').counts.get(willing),1);
 assert.equal(report.officerDetails.get('Siti').counts.get('Aktif Kembali'),1);
 assert.equal(report.officerDetails.get('Atika').counts.get('Aktif Kembali'),1);
 assert.equal(report.officerDetails.get('Indah').results.size,0);
 assert.equal(report.ranking.reduce((n,item)=>n+item.count,0),7);
 assert.deepEqual(FollowupActivity.historicalSummary(records.slice().reverse(),['Siti','Atika','Indah'],now).outcomes,report.outcomes);
});

test('a duplicate event copied to multiple billing cycles is credited on its original cycle regardless of row order',()=>{
 const at='2026-12-07T01:00:00Z', e=event('copied','Siti',at,'Sudah bayar');
 const first=row('original',[e],{customerId:'a',billingCycle:'1',paymentStatus:'Sudah bayar'});
 const duplicate=row('copy',[e],{customerId:'a',billingCycle:'2',paymentStatus:'Menunggu verifikasi'});
 for(const records of [[first,duplicate],[duplicate,first]]) {
  const report=FollowupActivity.historicalSummary(records,['Siti'],now);
  assert.equal(report.total,1);
  assert.equal(report.ranking[0].count,1);
  assert.equal(report.outcomes.get('Aktif Kembali'),1);
  assert.equal(report.outcomes.get('Sudah bayar'),0);
  assert.equal(report.results.get('a').row.id,'original');
 }
});

test('cumulative summary reports the next valid future event for cache invalidation',()=>{
 const next='2026-12-08T08:00:00Z';
 const records=[
  row('first',[event('a','Siti','2026-12-08T07:00:00Z','Belum di follow up'),event('b','Siti',next)]),
  row('excluded',[event('c','Siti','2026-12-08T06:01:00Z')],{billingType:'FASUM'})
 ];
 const before=FollowupActivity.historicalSummary(records,['Siti'],now);
 assert.equal(before.total,0);
 assert.equal(before.nextEventAt,Date.parse(next));
 const after=FollowupActivity.historicalSummary(records,['Siti'],new Date(next));
 assert.equal(after.total,1);
 assert.equal(after.nextEventAt,Infinity);
});

test('a precomputed full priority order preserves filtered priority and tie order',()=>{
 const records=[
  row('a',[],{status:Billing.statuses[0],isolationDays:'20'}),
  row('b',[],{status:Billing.statuses[0],isolationDays:'20'}),
  row('c',[],{status:Billing.statuses[2],reminder:'2026-12-07'}),
  row('d',[],{paymentStatus:'Sudah bayar'}),
  row('e',[],{status:Billing.statuses[2],reminder:'2026-12-07'})
 ];
 const index=Billing.latest(records), filter=row=>row.id!=='b';
 assert.deepEqual(FollowupActivity.prioritize(records,records,now,index).filter(filter),FollowupActivity.prioritize(records.filter(filter),records,now));
});
