import {test} from 'node:test';
import assert from 'node:assert/strict';
import '../billing.js';
const B = globalThis.Billing;
const row = (id, cycle = '1', customerStatus = 'ISOLIR') => ({
  customerId:id,billingCycle:cycle,customerStatus,name:'Contoh',phone:'081234567891',
  area:'Contoh',address:'Jl Contoh',internetStart:'2026-01-01',internetEnd:'2026-02-01',
  isolationDate:'2026-02-02',isolationDays:'3',billingType:'Reguler'
});
const at = '2026-02-03T00:00:00Z';
test('same cycle preserves work and reimport does not duplicate', () => {
  const original = B.importDaily([], [row('001')], at).customers;
  Object.assign(original[0], {status:'Bersedia lanjut',officer:'Siti',note:'Janji bayar',reminder:'2026-02-04',history:'[{"id":"event"}]'});
  const next = B.importDaily(original, [row('001')], at).customers;
  assert.equal(next.length,1);
  for (const field of ['status','officer','note','reminder','history']) assert.equal(next[0][field], original[0][field]);
  assert.equal(next[0].customerId,'001');
});
test('new cycle resets work, retains previous record and officer', () => {
  const original = B.importDaily([], [row('001')], at).customers;
  Object.assign(original[0],{status:'Masih mikir-mikir',officer:'Siti',note:'Lama'});
  const next = B.importDaily(original,[row('001','2')],at).customers;
  assert.equal(next.length,2);
  assert.equal(next[0].note,'Lama');
  assert.equal(next[1].status,'Belum di follow up');
  assert.equal(next[1].note,'');
  assert.equal(next[1].officer,'Siti');
});
test('absence means paid, device collected takes precedence, reappearance reopens', () => {
  const original = B.importDaily([], [row('001'),row('002'),row('003')],at).customers;
  const next = B.importDaily(original,[row('002','1','PERANGKAT SUDAH DIAMBIL'),row('003')],at);
  assert.equal(next.stats.paid,1);
  assert.equal(next.customers[0].paymentStatus,'Sudah bayar');
  assert.equal(next.customers[1].paymentStatus,'Belum bayar');
  assert.equal(B.isEligible(next.customers[1]),false);
  const reappear = B.importDaily(next.customers,[row('001'),row('003')],at);
  assert.equal(reappear.stats.reopened,1);
  assert.equal(reappear.stats.paid,0);
  assert.equal(reappear.customers[0].paymentStatus,'Belum bayar');
});
test('empty, duplicate, incomplete, unknown status and stale cycle are rejected atomically', () => {
  assert.throws(()=>B.importDaily([],[],at));
  assert.throws(()=>B.importDaily([],[row('001'),row('001')],at));
  assert.throws(()=>B.importDaily([],[{...row('001'),customerId:''}],at));
  assert.throws(()=>B.importDaily([],[row('001','1','UNKNOWN')],at));
  const current=B.importDaily([],[row('001','2')],at).customers;
  assert.throws(()=>B.importDaily(current,[row('001','1')],at));
  assert.equal(current[0].billingCycle,'2');
});
test('verification and legacy records survive daily import', () => {
  const legacy={id:'legacy',name:'Lama',status:'Sudah dipasang Starlite'};
  const current=B.importDaily([legacy],[row('001')],at).customers;
  current[1].status='Bersedia lanjut';
  const next=B.importDaily(current,[row('001')],at).customers;
  assert.equal(next[0],legacy);
  assert.equal(next[1].paymentStatus,'Menunggu verifikasi');
});
test('FASUM is excluded regardless of case, preserves history, and absence never marks it paid', () => {
  for (const billingType of ['Fasum','FASUM',' fasum ']) {
    const result = B.importDaily([], [{...row('001'),billingType},row('002')],at);
    const fasum = result.customers[0];
    assert.equal(B.isEligible(fasum),false);
    assert.equal(result.stats.fasum,1);
    assert.match(fasum.closeReason,/FASUM/);
    Object.assign(fasum,{note:'Catatan lama',history:'[{"id":"old"}]'});
    const missing = B.importDaily(result.customers,[row('002')],at);
    assert.equal(missing.stats.paid,0);
    assert.equal(missing.customers[0].paymentStatus,'Belum bayar');
    assert.equal(missing.customers[0].note,'Catatan lama');
    assert.equal(missing.customers[0].history,'[{"id":"old"}]');
  }
});
test('regular customer changed to FASUM exits collection without losing previous follow-up', () => {
  const current=B.importDaily([],[row('001')],at).customers;
  Object.assign(current[0],{status:'Bersedia lanjut',note:'Lama',paymentStatus:'Menunggu verifikasi'});
  const next=B.importDaily(current,[{...row('001'),billingType:'Fasum'}],at);
  assert.equal(B.isEligible(next.customers[0]),false);
  assert.equal(next.customers[0].status,'Bersedia lanjut');
  assert.equal(next.customers[0].note,'Lama');
  assert.equal(next.stats.paid,0);
});

test('payment derives from follow-up while paid and excluded records are preserved', () => {
  const customer = B.importDaily([], [row('001'),row('002')], at).customers[0];
  for (const status of B.statuses) {
    assert.equal(B.automaticPayment({...customer,status}), ['Bersedia lanjut','Sudah bayar'].includes(status) ? 'Menunggu verifikasi' : 'Belum bayar');
  }
  const willing = {...customer,status:'Bersedia lanjut'};
  const paid = B.importDaily([willing],[row('002')],at).customers.find(c=>c.id===willing.id);
  assert.equal(B.normalizePayment(paid).paymentStatus,'Sudah bayar');
  const reopened = B.importDaily([paid],[row('001')],at).customers[0];
  assert.equal(reopened.paymentStatus,'Menunggu verifikasi');
  assert.equal(B.automaticPayment({...willing,billingType:'Fasum'}),'Belum bayar');
});

test('paid customers become active again and reimport restores source status without losing work', () => {
  const original = B.importDaily([], [row('001'),row('002','1','PERANGKAT SIAP DIAMBIL'),row('003')],at).customers;
  Object.assign(original[0],{status:'Bersedia lanjut',note:'Janji bayar',officer:'Siti',history:'[{"id":"old"}]'});
  const paid = B.importDaily(original,[row('003')],at).customers;
  assert.equal(B.customerStatus(paid[0]),'AKTIF KEMBALI');
  assert.equal(B.customerStatus(paid[1]),'AKTIF KEMBALI');
  assert.equal(paid[0].customerStatus,'ISOLIR');
  assert.equal(B.customerStatus({...paid[0],billingType:'Fasum'}),'FASUM');
  assert.equal(B.customerStatus({...paid[0],customerStatus:'PERANGKAT SUDAH DIAMBIL'}),'PERANGKAT SUDAH DIAMBIL');
  assert.equal(B.customerStatus({customerStatus:'ISOLIR',paymentStatus:'Sudah bayar'}),'ISOLIR');
  const reopened=B.importDaily(paid,[row('001'),row('002','1','PERANGKAT SIAP DIAMBIL'),row('003')],at).customers;
  assert.equal(B.customerStatus(reopened[0]),'ISOLIR');
  assert.equal(B.customerStatus(reopened[1]),'PERANGKAT SIAP DIAMBIL');
  assert.equal(reopened[0].note,'Janji bayar');
  assert.equal(reopened[0].history,'[{"id":"old"}]');
});

test('reported paid follow-up awaits verification and daily import remains authoritative', () => {
  const source = {customerId:'PAID-TEST',billingCycle:'1',name:'Uji',phone:'',area:'',address:'',customerStatus:'ISOLIR',internetStart:'',internetEnd:'',isolationDate:'',isolationDays:'',billingType:'Reguler'};
  const other = {...source,customerId:'OTHER'};
  let {customers} = Billing.importDaily([], [source,other], '2026-12-28T00:00:00Z');
  customers[0] = Billing.normalizePayment({...customers[0],status:'Sudah bayar'});
  assert.equal(customers[0].paymentStatus,'Menunggu verifikasi');
  customers = Billing.importDaily(customers,[source,other],'2026-12-28T01:00:00Z').customers;
  assert.equal(customers[0].status,'Sudah bayar');
  assert.equal(customers[0].paymentStatus,'Menunggu verifikasi');
  customers = Billing.importDaily(customers,[other],'2026-12-29T01:00:00Z').customers;
  assert.equal(customers[0].paymentStatus,'Sudah bayar');
  assert.equal(customers[0].status,'Sudah bayar');
  customers = Billing.importDaily(customers,[{...source,billingCycle:'2'},other],'2026-12-30T01:00:00Z').customers;
  assert.equal(Billing.latest(customers).get(source.customerId).status,Billing.statuses[0]);
});
