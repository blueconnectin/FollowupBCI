const {chromium}=require(process.env.FOLLOWUP_PLAYWRIGHT||'playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const base='https://followup.test';
const date=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Jakarta'});
const yesterday=new Date(Date.now()-86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Jakarta'});
const now=new Date().toISOString();
const old='2025-01-01T00:00:00.000Z';
const row=(id,name,extra={})=>({id,customerId:'SIM-'+id,billingCycle:'1',name,phone:'',area:'Area simulasi',address:'Alamat simulasi',customerStatus:'ISOLIR',billingType:'Reguler',internetStart:'',internetEnd:'',isolationDate:'',isolationDays:'12',note:'',reminder:'',updated:now,officer:'Petugas Uji A',status:'Belum di follow up',paymentStatus:'Belum bayar',history:'[]',...extra});
const records=[
 row('1','Pelanggan Uji 1',{isolationDays:'5'}),
 row('2','Pelanggan Uji 2',{reminder:yesterday,isolationDays:'16',status:'Masih mikir-mikir',history:JSON.stringify([{id:'event1',at:now,officer:'Petugas Uji A',status:'Masih mikir-mikir',note:'Simulasi',reminder:yesterday},{id:'event-old-overlap',at:old,officer:'Petugas Uji B',status:'Tidak ada respon/Jawaban'}])}),
 row('3','Pelanggan Uji 3',{reminder:date,status:'Bersedia lanjut',paymentStatus:'Menunggu verifikasi',history:JSON.stringify([{id:'event2',at:now,officer:'Petugas Uji B',status:'Bersedia lanjut',note:'Simulasi',reminder:date}])}),
 row('4','Pelanggan Uji 4',{paymentStatus:'Sudah bayar',status:'Bersedia lanjut',history:JSON.stringify([{id:'event-old-paid',at:old,officer:'Petugas Uji A',status:'Bersedia lanjut'}])}),
 row('5','Pelanggan Uji 5',{billingType:'FASUM'}),
 row('6','Pelanggan Uji 6',{customerStatus:'PERANGKAT SUDAH DIAMBIL'}),
 row('7','Pelanggan Uji 7',{isolationDays:'25',officer:'Petugas Uji B'}),
 row('8','Pelanggan Uji 8',{paymentStatus:'Sudah bayar',officer:''}),
 row('9','Siklus lama Uji 9',{customerId:'SIM-1',billingCycle:'0',status:'Tidak ada respon/Jawaban',history:JSON.stringify([{id:'event-old-cycle',at:old,officer:'Petugas Uji B',status:'Tidak ada respon/Jawaban'}])}),
 row('10','Siklus lama Uji 10',{customerId:'SIM-7',billingCycle:'0',status:'Sudah bayar',paymentStatus:'Menunggu verifikasi',history:JSON.stringify([{id:'event-old-reported',at:old,officer:'Petugas Uji B',status:'Sudah bayar'}])})
];
async function excelFixture() {
 const {Workbook}=require('../exceljs.min.js');
 const book=new Workbook(),sheet=book.addWorksheet('Simulasi');
 sheet.addRow(['ID Pelanggan','Nama Pelanggan','Nomor Pelanggan','Billing ke-','Status Pelanggan']);
 sheet.addRow(['SIM-1','Pelanggan Uji 1','081234567890','1','ISOLIR']);
 return Buffer.from(await book.xlsx.writeBuffer());
}
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.webmanifest':'application/manifest+json'};
(async()=>{const browser=await chromium.launch({headless:true,...(process.env.FOLLOWUP_CHROME?{executablePath:process.env.FOLLOWUP_CHROME}:{})});try{
 for(const width of [360,390,768,1024,1440]){
  const page=await browser.newPage({viewport:{width,height:950}}),errors=[];
  let excelRequests=0, failExcelOnce=width===390;
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(records=>localStorage.setItem('starlite-follow-up-v1',JSON.stringify({version:1,customers:records,officers:['Petugas Uji A','Petugas Uji B'],activeOfficer:'Petugas Uji A'})),records);
  await page.route('**/*',route=>{
   const u=new URL(route.request().url());if(u.origin!==base)return route.abort();
   if(u.pathname==='/exceljs.min.js') {
    excelRequests++;
    if(failExcelOnce) { failExcelOnce=false; return route.fulfill({status:503,body:''}); }
   }
   const f=path.join('.',u.pathname==='/'?'index.html':u.pathname.slice(1));
   if(!fs.existsSync(f)||!fs.statSync(f).isFile())return route.fulfill({status:404,body:''});
   let data=fs.readFileSync(f);
   // Avoid showing existing staff names: substitute synthetic actors in the test-only fixture.
   if(u.pathname==='/app.js')data=data.toString().replace(/const defaultOfficers = \[[\s\S]*?\];/,"const defaultOfficers = ['Petugas Uji A','Petugas Uji B'];");
   return route.fulfill({contentType:types[path.extname(f)]||'application/octet-stream',body:data});
  });
  await page.goto(base);await page.locator('.customer-name').first().waitFor();
  assert.equal(await page.locator('.customer-name').first().innerText(),'Pelanggan Uji 2');
  assert.equal(excelRequests,0,'Excel parser must not delay page opening');
  const check=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2),false,'Overflow '+width);
  const capture=async name=>{if(process.env.FOLLOWUP_UI_DIR&&[390,768,1440].includes(width)){fs.mkdirSync(process.env.FOLLOWUP_UI_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.FOLLOWUP_UI_DIR,width+'-'+name+'.png'),animations:'disabled'});}};
  await check();await capture('customers');
  assert(await page.locator('.wa[aria-disabled="true"]').count());
  assert(!await page.locator('.wa[aria-disabled="true"]').first().getAttribute('href'));
  assert.equal(await page.locator('.wa[aria-disabled="true"]').first().innerText(),'Periksa nomor');
  await page.locator('#open-filter').click(); await check(); await page.locator('#close-filter').click();
  for(const control of await page.locator('.fresh-card').first().locator('.customer-name,.card-secondary button,.edit-result').all()){
   assert((await control.boundingBox()).height>=44,'Touch target '+width);
  }
  await page.locator('.view-detail').first().click();
  assert(await page.locator('#customer-detail details[data-section="Tindak lanjut"]').evaluate(el=>el.open));
  const extra=page.locator('#customer-detail details').first(); assert(!(await extra.evaluate(el=>el.open)));
  await extra.locator('summary').click(); assert(await extra.locator('dl').isVisible());
  await page.locator('#close-detail').click();
  await page.locator('.edit-result').first().click();await page.locator('#result-dialog[open]').waitFor();await check();await page.locator('input[name="result-status"][value="Sudah bayar"]').check();assert.equal(await page.locator('#result-payment').innerText(),'Menunggu verifikasi');assert(await page.locator('#result-payment-help').isVisible());await capture('result');
  page.once('dialog', dialog=>dialog.dismiss());await page.locator('#close-result').click();assert(await page.locator('#result-dialog').evaluate(el=>el.open));
  page.once('dialog', dialog=>dialog.accept());await page.locator('#close-result').click();assert(!(await page.locator('#result-dialog').evaluate(el=>el.open)));
  await page.locator('[data-view="summary"]').click();await page.locator('#summary-view').waitFor();
  assert.equal(await page.locator('#stat-due').innerText(),'2');assert.equal(await page.locator('#stat-verify').innerText(),'1');
  await page.locator('#race-period').selectOption('day');assert.equal(await page.locator('#activity-total').innerText(),'2');
  assert.equal(await page.locator('#summary .tile[data-filter=""] strong').innerText(),'5');
  assert.equal(await page.locator('#summary .tile[data-filter="Aktif Kembali"] strong').innerText(),'1');
  assert.equal(await page.locator('#summary .tile[data-filter="Sudah bayar"] strong').innerText(),'1');
  assert.equal(await page.locator('#summary-total .tile').count(),1);
  assert.equal(await page.locator('#summary-outcomes .outcome-meter').count(),6);
  assert.equal(await page.locator('#summary .tile[data-filter="Aktif Kembali"] .outcome-meter').evaluate(el=>el.style.getPropertyValue('--share')),'20%');
  assert.equal(await page.locator('#summary .tile[data-filter="Tidak bersedia"] .outcome-meter').evaluate(el=>el.style.getPropertyValue('--share')),'0%');
  assert.equal(await page.locator('#summary .tile[data-filter="Belum di follow up"]').count(),0);
  const totals=await page.locator('#summary .tile:not([data-filter=""]) strong').allTextContents();
  assert.equal(totals.reduce((sum,v)=>sum+Number(v),0),5);
  await page.locator('#race-period').selectOption('all');
  assert.equal(await page.locator('#activity-total').innerText(),'5');
  await page.locator('#race-period').selectOption('day');
  assert.equal(await page.locator('#stat-followup').innerText(),'2');
  assert.equal(await page.locator('#customer-total-active').innerText(),'2');
  assert.equal(await page.locator('#customer-overview-count').innerText(),'8 pelanggan · 4 tagihan aktif');
  assert.equal(await page.locator('#progress-percent').innerText(),'20%');
  await check();await capture('summary');
  await page.locator('.queue-panel').evaluate(el=>el.scrollIntoView({block:'start'}));await capture('summary-priorities');
  await page.locator('#open-officer-summary').click();
  assert.equal(await page.locator('#officer-history-total').innerText(),'5');
  assert.equal(await page.locator('#officer-history-outcomes [data-tone="active-again"] dd').innerText(),'1');
  const teamCounts=await page.locator('#officer-history-outcomes dd').allTextContents();
  assert.equal(teamCounts.reduce((sum,v)=>sum+Number(v),0),5);
  const totalA=page.locator('.officer-report').filter({has:page.getByRole('heading',{name:'Petugas Uji A',exact:true})}).locator('.officer-cumulative-count');
  const totalB=page.locator('.officer-report').filter({has:page.getByRole('heading',{name:'Petugas Uji B',exact:true})}).locator('.officer-cumulative-count');
  assert.equal(await totalA.innerText(),'2');assert.equal(await totalB.innerText(),'4');
  const cardA=page.locator('.officer-report').filter({has:page.getByRole('heading',{name:'Petugas Uji A',exact:true})});
  const cardB=page.locator('.officer-report').filter({has:page.getByRole('heading',{name:'Petugas Uji B',exact:true})});
  assert.equal(await cardA.locator('[data-outcome="Aktif Kembali"] dd').innerText(),'1 · 50%');
  assert.equal(await cardB.locator('[data-outcome="Sudah bayar"] dd').innerText(),'1 · 25%');
  for(const [card,expected] of [[cardA,2],[cardB,4]]) {
   const values=await card.locator('[data-outcome] dd').allTextContents();
   assert.equal(values.reduce((sum,v)=>sum+parseInt(v,10),0),expected);
  }
  await check();await capture('cumulative-summary');
  await cardA.locator('[data-outcome="Aktif Kembali"] button').click();
  assert.equal(await page.locator('#officer-report-dialog').evaluate(el=>el.open),false);
  assert.equal(await page.locator('.customer-name').count(),1);
  assert.equal(await page.locator('.customer-name').innerText(),'Pelanggan Uji 4');
  assert.match(await page.locator('#filter-indicator').innerText(),/Aktif Kembali.*Petugas Uji A/);
  // A stale search cannot narrow a summary drill-down.
  await page.locator('[data-view="customers"]').click();
  await page.locator('#search').fill('tidak cocok');
  assert.equal(await page.locator('.customer-name').count(),0);
  assert.equal(await page.locator('#list-empty-title').innerText(),'Tidak ada pelanggan yang cocok');
  await page.locator('#clear-filters').click();assert.equal(await page.locator('#search').inputValue(),'');
  await page.locator('#search').fill('tidak cocok');
  await page.locator('[data-view="summary"]').click();
  await page.locator('#summary .tile[data-filter="Sudah bayar"]').click();
  assert.equal(await page.locator('.customer-name').count(),1);
  assert.equal(await page.locator('.customer-name').innerText(),'Siklus lama Uji 10');
  assert.equal(await page.locator('.cumulative-result').innerText(),'Hasil kumulatif: Sudah bayar (laporan)');
  await page.locator('[data-view="summary"]').click();
  await page.locator('#summary .tile[data-filter="Aktif Kembali"]').click();
  assert.equal(await page.locator('.customer-name').count(),1);
  assert.equal(await page.locator('.customer-name').innerText(),'Pelanggan Uji 4');
  assert.equal(await page.locator('.cumulative-result').innerText(),'Hasil kumulatif: Aktif Kembali');
  await page.locator('[data-view="summary"]').click();
  await page.locator('#summary .tile[data-filter=""]').click();
  assert.equal(await page.locator('.customer-name').count(),5);
  assert.equal(await page.locator('#count').innerText(),'5 pelanggan unik');
  await page.locator('[data-view="summary"]').click();
  await page.locator('[data-customer-summary="AKTIF KEMBALI"]').click();
  assert.equal(await page.locator('.customer-name').count(),2);
  await page.locator('[data-view="summary"]').click();
  const download=page.waitForEvent('download');await page.locator('#export-activity').click();assert.match((await download).suggestedFilename(),/^aktivitas-followup-day-/);
  await page.locator('[data-work-stat="due"]').click();assert.equal(await page.locator('.customer-name').count(),2);
  await page.locator('[data-view="settings"]').click();await page.locator('#settings-view').waitFor();await check();await capture('settings');
  assert(await page.locator('#backup').isVisible());
  const backupColor=await page.locator('#backup').evaluate(el=>getComputedStyle(el).color);
  assert.notEqual(backupColor,'rgb(255, 255, 255)','Backup label must remain visible on white');
  if(width===390) {
   // The first library request can fail on a weak connection. Retry through the
   // actual file input, then open a real synthetic workbook's preview.
   const file={name:'simulasi.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:await excelFixture()};
   await page.locator('#import').setInputFiles(file);
   await page.locator('#notice').filter({hasText:'Pembaca Excel belum dapat dimuat'}).waitFor();
   assert.equal(excelRequests,1);
   assert(await page.locator('#import').isEnabled());
   await page.locator('#import').setInputFiles(file);
   await page.locator('#import-preview[open]').waitFor();
   assert.match(await page.locator('#import-preview-text').innerText(),/simulasi.xlsx · 1 pelanggan/);
   assert.equal(excelRequests,2);
   assert(await page.locator('#confirm-import').isDisabled());
   await page.locator('#cancel-import').click();
   await page.locator('#import').setInputFiles(file);
   await page.locator('#import-preview[open]').waitFor();
   assert.equal(excelRequests,2,'Reuse successfully loaded library');
   await page.locator('#cancel-import').click();

   // Verify that cached derived results invalidate on edits, clock changes,
   // newly eligible historical events and a WIB day boundary.
   const checkCache=await page.evaluate(seed=>{
    const originalCustomers=customers,originalOfficers=officers;
    try {
     const eventTime='2026-12-08T16:55:00Z';
     const before=new Date('2026-12-08T16:50:00Z');
     const later=new Date(eventTime);
     const boundary=new Date('2026-12-08T17:00:00Z');
     customers=[{...seed,reminder:'2026-12-08',history:JSON.stringify([{id:'future',at:eventTime,officer:'Petugas Uji A',status:'Bersedia lanjut'}])}];
     officers=['Petugas Uji A'];
     const first=reportData(before).historical;
     const reused=reportData(new Date('2026-12-08T16:51:00Z')).historical===first;
     const newlyEligible=reportData(later).historical;
     const reversed=reportData(before).historical;
     const queueBefore=reportData(later).queue.overdue;
     const queueAfter=reportData(boundary).queue.overdue;
     customers=[{...customers[0],paymentStatus:'Sudah bayar'}];
     const paid=reportData(boundary).historical.outcomes.get(FollowupActivity.activeAgain);
     return [reused,first.total,newlyEligible.total,reversed.total,queueBefore,queueAfter,paid];
    } finally { customers=originalCustomers; officers=originalOfficers; render(); }
   },records[0]);
   assert.deepEqual(checkCache,[true,0,1,0,0,1,1]);
  }
  // Exercise the complete-list safeguard and prevent stale local imports; no real server calls.
  await page.evaluate(async row=>{const {customerId,billingCycle,name,phone,area,address,customerStatus,internetStart,internetEnd,isolationDate,isolationDays,billingType}=row;await previewDailyImport([{customerId,billingCycle,name,phone,area,address,customerStatus,internetStart,internetEnd,isolationDate,isolationDays,billingType}],'simulasi.xlsx');},records[0]);
  assert(await page.locator('#confirm-import').isDisabled());await page.locator('#import-complete').check();assert(await page.locator('#confirm-import').isEnabled());await page.locator('#cancel-import').click();
  await page.evaluate(()=>showSync('Akses dicabut. Buka tautan tim terbaru dari pengelola.'));assert.equal(await page.locator('#sync-brief').innerText(),'Akses dicabut');
  await page.locator('[data-view="customers"]').click();await page.locator('.edit-result').first().click();
  await page.locator('input[name="result-status"][value="Sudah bayar"]').check();
  await page.locator('#result-form button[type="submit"]').click();
  assert.equal(await page.locator('#result-dialog').evaluate(el=>el.open),false);
  assert(await page.locator('.status-chip').filter({hasText:'Sudah bayar'}).count());
  assert(await page.evaluate(()=>JSON.parse(localStorage.getItem('starlite-follow-up-v1')).customers.some(c=>c.status==='Sudah bayar'&&c.paymentStatus==='Menunggu verifikasi'&&JSON.parse(c.history).some(e=>e.status==='Sudah bayar'))));
  const snapshots=await page.evaluate(()=>localStorage.getItem('starlite-follow-up-v1'));
  await page.evaluate(()=>document.getElementById('result-form').dispatchEvent(new Event('submit',{cancelable:true})));
  assert.equal(await page.evaluate(()=>localStorage.getItem('starlite-follow-up-v1')),snapshots,'Closed form cannot create duplicate events');
  assert.deepEqual(errors,[]);await page.close();
 }
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
