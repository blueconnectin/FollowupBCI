const {chromium}=require(process.env.FOLLOWUP_PLAYWRIGHT||'playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const date=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Jakarta'}), yesterday=new Date(Date.now()-86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Jakarta'}), now=new Date().toISOString();
const actorA='Petugas Uji A',actorB='Petugas Uji dengan Nama Panjang untuk Tampilan Tablet';
const row=(id,name,extra={})=>({id,customerId:'SIM-'+id,billingCycle:'1',name,phone:'',area:'Area simulasi',address:'Alamat simulasi',customerStatus:'ISOLIR',billingType:'Reguler',internetStart:'',internetEnd:'',isolationDate:'',isolationDays:'12',note:'',reminder:'',updated:now,officer:actorA,status:'Belum di follow up',paymentStatus:'Belum bayar',history:'[]',...extra});
const records=[row('1','Pelanggan Uji A',{reminder:yesterday,isolationDays:'16',status:'Masih mikir-mikir',history:JSON.stringify([{id:'event1',at:now,officer:actorA,status:'Masih mikir-mikir',note:'Catatan simulasi.',reminder:yesterday}])}),row('2','Pelanggan Simulasi dengan Nama Sangat Panjang untuk Uji Responsif',{officer:actorB,customerId:'SIM-IDENTITAS-PANJANG-123456789',phone:'081200000000',address:'Jalan simulasi alamat sangat panjang untuk menguji tampilan responsif dan akses ke detail',reminder:date,status:'Sudah bayar',paymentStatus:'Menunggu verifikasi',history:JSON.stringify([{id:'event2',at:now,officer:actorB,status:'Sudah bayar',note:'Laporan simulasi: belum diverifikasi.',reminder:date}])}),row('3','Pelanggan Aktif Kembali',{paymentStatus:'Sudah bayar',customerStatus:'AKTIF KEMBALI',status:'Bersedia lanjut',history:JSON.stringify([{id:'event3',at:now,officer:actorA,status:'Bersedia lanjut'}])}),row('4','Pelanggan Dismantle',{phone:'081200000000',customerStatus:'PERANGKAT SIAP DIAMBIL'}),row('5','Data FASUM',{billingType:'FASUM'}),row('6','Pelanggan perangkat diambil',{customerStatus:'PERANGKAT SUDAH DIAMBIL'}),row('7','Pelanggan belum dihubungi',{phone:'abc'}),row('8','Pelanggan tanpa catatan dan alamat',{address:''})];
const origin='https://followup.test',types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.webmanifest':'application/manifest+json'};
(async()=>{const browser=await chromium.launch({headless:true,...(process.env.FOLLOWUP_CHROME?{executablePath:process.env.FOLLOWUP_CHROME}:{})});try{
 for(const width of [360,390,768,1024,1440]){
  const page=await browser.newPage({viewport:{width,height:950}}), errors=[], failures=[];
  page.on('pageerror',e=>errors.push(e.message));
  const capture=async(name)=>{await page.evaluate(()=>document.fonts.ready); const metrics=await page.evaluate(()=>({page:document.documentElement.scrollWidth,viewport:innerWidth,dialogs:[...document.querySelectorAll('dialog[open]')].map(d=>[d.id,d.scrollWidth,d.clientWidth]),first:document.querySelector('.card')?.getBoundingClientRect().height,second:document.querySelector('.card:nth-child(2)')?.getBoundingClientRect().height}));if(metrics.page>width+2 || metrics.dialogs.some(([id,s,c])=>s>c+2))failures.push([name,metrics]);if(process.env.AUDIT_DIR){fs.mkdirSync(process.env.AUDIT_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.AUDIT_DIR,width+'-'+name+'.png'),animations:'disabled'});}return metrics;};
  await page.addInitScript(({records,actorA,actorB})=>localStorage.setItem('starlite-follow-up-v1',JSON.stringify({version:1,customers:records,officers:[actorA,actorB],activeOfficer:actorA})),{records,actorA,actorB});
  await page.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();const f=path.join('.',u.pathname==='/'?'index.html':u.pathname.slice(1));if(!fs.existsSync(f)||!fs.statSync(f).isFile())return route.fulfill({status:404,body:''});let data=fs.readFileSync(f);if(u.pathname==='/app.js')data=data.toString().replace(/const defaultOfficers = \[[\s\S]*?\];/,'const defaultOfficers = '+JSON.stringify([actorA,actorB])+';');return route.fulfill({contentType:types[path.extname(f)]||'application/octet-stream',body:data});});
  await page.goto(origin);await page.locator('.customer-name').first().waitFor();const heights=await capture('customers');
  assert(await page.locator('.wa[href*="wa.me/"]').count(),'Valid synthetic number remains actionable');
  assert(await page.locator('.wa[aria-disabled=true]').count(),'Invalid/absent numbers remain non-actionable');
  assert(await page.locator('.duplicate:not([hidden])').count(),'Duplicate number warning remains visible');
  assert.equal(await page.locator('.customer-name').first().innerText(),'Pelanggan Uji A');
  for(const control of await page.locator('.fresh-card button:not([hidden]):visible,.fresh-card .wa:visible,#open-filter,#customer-sort,.owner-tabs button').all()){
    assert((await control.boundingBox()).height>=44,'Touch target '+width);
  }
  await page.locator('#open-filter').click();await capture('filter');await page.locator('#draft-payment').selectOption('history');await page.locator('#filter-form button[type=submit]').click();assert.equal(await page.locator('.customer-name').count(),8);await capture('all-cycles');await page.locator('#clear-filters').click();
  await page.locator('.view-detail').first().click();await capture('detail');await page.locator('#customer-detail details').first().locator('summary').click();await capture('identity');await page.locator('#close-detail').click();
  await page.locator('.view-history').first().click();await capture('history');await page.locator('#close-history').click();
  const reported=page.locator('.fresh-card').filter({has:page.getByText('Pelanggan Simulasi dengan Nama Sangat Panjang untuk Uji Responsif',{exact:true})});
  await reported.locator('.view-history').click();
  assert.equal(await page.locator('#history-current').innerText(),'Sudah bayar (laporan)');
  assert.match(await page.locator('.history-entry .status-chip').first().innerText(),/^Sudah bayar \(laporan\)/);await page.locator('#close-history').click();
  await reported.locator('.view-detail').click();assert.equal(await page.locator('#customer-detail details[data-section="Tindak lanjut"] dd').first().innerText(),'Sudah bayar (laporan)');await page.locator('#close-detail').click();
  await page.locator('.edit-result').first().click();await page.locator('input[name=result-status][value="Sudah bayar"]').check();await capture('result');page.once('dialog',d=>d.accept());await page.locator('#close-result').click();
  await page.locator('[data-view=summary]').click();await capture('summary');await page.locator('.queue-panel').evaluate(el=>el.scrollIntoView({block:'start'}));await capture('summary-priorities');await page.locator('#open-officer-summary').click();await capture('officer');await page.locator('#officer-summary').evaluate(el=>el.scrollIntoView({block:'start'}));await capture('officer-report');await page.locator('#close-officer-summary').click();
  await page.locator('[data-view=settings]').click();await capture('settings');await page.evaluate(async row=>{const {customerId,billingCycle,name,phone,area,address,customerStatus,internetStart,internetEnd,isolationDate,isolationDays,billingType}=row;await previewDailyImport([{customerId,billingCycle,name,phone,area,address,customerStatus,internetStart,internetEnd,isolationDate,isolationDays,billingType}], 'simulasi.xlsx');},records[0]);await capture('import');await page.locator('#cancel-import').click();assert.equal(await page.locator('#import-preview').evaluate(el=>el.open),false);
  await page.locator('a[href="perangkat.html"]').click();await capture('device');assert.equal(await page.locator('#device-form').count(),1);
  assert.equal(await page.locator('.device-back').getAttribute('href'),'./');
  assert(await page.locator('#admin-key').isVisible());
  // UI-only fake device service, no live requests/keys/network.
  await page.evaluate(()=>{window.mockDeviceCalls=[];syncRequest=async(path,options)=>{
    window.mockDeviceCalls.push([path,options.method||'GET']);
    if(options.method==='POST')return {code:'SYNTHETIC-DEVICE-CODE',token:'SYNTHETIC-TEAM-TOKEN'};
    if(options.method==='DELETE')throw Error('Mock deletion should not be called');
    return {devices:[{id:'synthetic-device-1',label:'Perangkat simulasi terhubung dengan nama panjang untuk pengujian responsif',linked:true},{id:'synthetic-device-2',label:'Perangkat simulasi belum dipasang',linked:false,expires:Date.now()+60000}]};
  };});
  await page.locator('#admin-key').fill('synthetic admin code');await page.locator('#load-devices').click();await page.locator('#devices-list li').first().waitFor();
  assert.equal(await page.locator('#devices-list li').count(),2);await capture('device-list');
  page.once('dialog',dialog=>dialog.dismiss());await page.locator('#devices-list button').first().click();
  assert.equal(await page.evaluate(()=>mockDeviceCalls.some(([,method])=>method==='DELETE')),false);
  await page.locator('#device-label').fill('Perangkat Uji');await page.locator('#device-form button[value=device]').click();await page.locator('#invite').waitFor();
  assert.equal(await page.locator('#device-code').innerText(),'SYNTHETIC-DEVICE-CODE');await capture('device-invite');
  console.log(JSON.stringify({width,heights:[heights.first,heights.second],failures,errors}));assert.deepEqual([failures,errors],[[],[]]);await page.close();
 }
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1});
