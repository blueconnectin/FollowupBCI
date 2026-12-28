import {test} from 'node:test';
import assert from 'node:assert/strict';
import {handle} from '../supabase/functions/followup-sync/index.ts';
test('authoritative daily import uses current follow-up and rejects stale revisions', async () => {
  let state;
  globalThis.fetch = async (url, request) => {
    const table = url.pathname.split('/').at(-1);
    if (table === 'followup_devices') return Response.json([{id:'test'}]);
    if (request.method === 'GET') return Response.json(state ? [state] : []);
    const body = JSON.parse(request.body);
    if (request.method === 'POST') { state = body; return Response.json([state]); }
    if (Number(url.searchParams.get('revision').slice(3)) !== state.revision) return Response.json([]);
    state = {...state,...body};
    return Response.json([{revision:state.revision}]);
  };
  const call = async (path, method='GET', payload, token='a'.repeat(64)) => handle(new Request('https://example.test/functions/v1/followup-sync'+path, {
    method, headers:{'x-followup-key':token,origin:'https://blueconnectin.github.io'},
    body:payload ? JSON.stringify(payload) : undefined
  }), 'https://test.supabase.co', 'synthetic-key','synthetic-admin');
  const source = id => ({customerId:id,billingCycle:'1',customerStatus:'ISOLIR',name:'Uji',phone:'081234567891',
    area:'Uji',address:'Contoh',internetStart:'',internetEnd:'',isolationDate:'',isolationDays:'',billingType:'Reguler'});
  assert.equal((await call('/billing-import','PATCH',{revision:0,rows:[source('001')]} ,'')).status,401);
  assert.deepEqual(await (await call('/health','GET',undefined,'')).json(),{ok:true,reportedPaidFollowup:true});
  let response = await call('/billing-import','PATCH',{revision:0,rows:[source('001'),source('002')],filename:'daily.xlsx'});
  assert.equal(response.status,200);
  let data = await response.json();
  const first = data.customers[0];
  response = await call('/state','PATCH',{revision:1,changes:[{id:first.id,status:'Bersedia lanjut',officer:'Siti',note:'Janji bayar'}],officers:[]});
  assert.equal(response.status,200);
  assert.equal((await response.json()).customers[0].paymentStatus,'Menunggu verifikasi');
  response = await call('/billing-import','PATCH',{revision:1,rows:[source('001')]});
  assert.equal(response.status,409);
  response = await call('/billing-import','PATCH',{revision:2,rows:[source('001')]});
  assert.equal(response.status,200);
  data = await response.json();
  assert.equal(data.customers[0].status,'Bersedia lanjut');
  assert.equal(data.customers[0].note,'Janji bayar');
  assert.equal(data.customers[1].paymentStatus,'Sudah bayar');
  assert.equal(data.lastImport.paid,1);
  response = await call('/billing-import','PATCH',{revision:3,rows:[]});
  assert.equal(response.status,400);
  assert.equal(state.revision,3);
  response = await call('/state','PATCH',{revision:3,changes:[{id:first.id,paymentStatus:'Sudah bayar'}],officers:[]});
  data = await response.json();
  assert.equal(data.customers[0].paymentStatus,'Menunggu verifikasi');
  response = await call('/state','PATCH',{revision:4,changes:[{id:first.id,status:'Masih mikir-mikir',paymentStatus:'Menunggu verifikasi'},
    {id:data.customers[1].id,paymentStatus:'Belum bayar'}],officers:[]});
  data = await response.json();
  assert.equal(data.customers[0].paymentStatus,'Belum bayar');
  assert.equal(data.customers[1].paymentStatus,'Sudah bayar');
  response = await call('/state','PATCH',{revision:5,changes:[{id:first.id,status:'Sudah bayar',history:JSON.stringify([{id:'paid-report',at:'2026-12-28T01:00:00Z',officer:'Siti',status:'Sudah bayar',note:'',reminder:'',paymentStatus:'Menunggu verifikasi'}])}],officers:[]});
  assert.equal(response.status,200);
  data = await response.json();
  assert.equal(data.customers[0].status,'Sudah bayar');
  assert.equal(data.customers[0].paymentStatus,'Menunggu verifikasi');
  assert.equal(JSON.parse(data.customers[0].history)[0].status,'Sudah bayar');
  response = await call('/billing-import','PATCH',{revision:6,rows:[source('001')]});
  assert.equal(response.status,200);
  assert.equal((await response.json()).customers[0].paymentStatus,'Menunggu verifikasi');
  response = await call('/state');
  assert.equal((await response.json()).customers[0].paymentStatus,'Menunggu verifikasi');
});
