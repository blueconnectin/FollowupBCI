// Optional local portal integration smoke check. No network or production data used.
// Set FOLLOWUP_PORTAL_ROOT to an authorized BCI Mobile checkout.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {chromium}=require(process.env.FOLLOWUP_PLAYWRIGHT||'playwright');
const portalRoot=process.env.FOLLOWUP_PORTAL_ROOT;
if(!portalRoot)throw Error('Set FOLLOWUP_PORTAL_ROOT for the gateway integration test.');
const upstreamRoot=path.resolve(__dirname,'..');
const origin='https://portal-followup.test';
const fixture={version:1,officers:['Petugas Gateway'],activeOfficer:'Petugas Gateway',customers:[
 {id:'gw-1',customerId:'FIX-1',billingCycle:'1',name:'Pelanggan Gateway',phone:'',area:'Area uji',address:'Alamat uji',customerStatus:'AKTIF KEMBALI',billingType:'Reguler',internetStart:'',internetEnd:'',isolationDate:'',isolationDays:'12',note:'',reminder:'',updated:new Date().toISOString(),officer:'Petugas Gateway',status:'Bersedia lanjut',paymentStatus:'Sudah bayar',history:JSON.stringify([{id:'gw-event',at:new Date().toISOString(),officer:'Petugas Gateway',status:'Bersedia lanjut'}])},
 {id:'gw-2',customerId:'FIX-2',billingCycle:'1',name:'Tagihan Gateway',phone:'',area:'Area uji',address:'Alamat uji',customerStatus:'ISOLIR',billingType:'Reguler',internetStart:'',internetEnd:'',isolationDate:'',isolationDays:'5',note:'',reminder:'',updated:new Date().toISOString(),officer:'Petugas Gateway',status:'Belum di follow up',paymentStatus:'Belum bayar',history:'[]'}
]};
(async()=>{
 const {followupGateway}=await import(pathToFileURL(path.join(portalRoot,'public/followup-gateway.js')).href);
 const seen=new Set();
 const mockSource=async(url)=>{
  const parsed=new URL(url);
  assert.equal(parsed.origin,'https://raw.githubusercontent.com','Gateway must serve local synthetic static assets, not call any service.');
  const match=parsed.pathname.match(/^\/blueconnectin\/FollowupBCI\/[a-f0-9]{40}\/(.*)$/);
  assert(match);
  const f=path.join(upstreamRoot,match[1]);
  assert(f.startsWith(upstreamRoot+path.sep) && fs.statSync(f).isFile());
  seen.add(match[1]);
  let body=fs.readFileSync(f);
  if(match[1]==='app.js')body=body.toString().replace(/const defaultOfficers = \[[\s\S]*?\];/,"const defaultOfficers = ['Petugas Gateway'];");
  return new Response(body);
 };
 const redirect=await followupGateway(new Request(origin+'/followup'),mockSource);
 assert.equal(redirect.status,307);assert.equal(redirect.headers.get('location'),origin+'/followup/');
 const browser=await chromium.launch({headless:true,...(process.env.FOLLOWUP_CHROME?{executablePath:process.env.FOLLOWUP_CHROME}:{})});
 try{
  for(const width of [390,768,1024]){
  seen.clear();
  const page=await browser.newPage({viewport:{width,height:950}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(f=>localStorage.setItem('bci-mobile-followup-v1',JSON.stringify(f)),fixture);
  await page.route('**/*',async route=>{
   const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();
   if(u.pathname==='/followup-migration.js')return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(portalRoot,'public/followup-migration.js'))});
   if(!u.pathname.startsWith('/followup/'))return route.fulfill({status:404,body:''});
   const res=await followupGateway(new Request(u.href),mockSource);
   await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers.entries()),body:Buffer.from(await res.arrayBuffer())});
  });
  await page.goto(origin+'/followup/');await page.locator('.customer-name').first().waitFor();
  assert.equal(await page.locator('.customer-name').first().innerText(),'Tagihan Gateway');
  assert.equal(await page.locator('link[href="style.css?v=30"]').count(),1);
  assert.equal(await page.locator('script[src="app.js?v=41"]').count(),1);
  assert(!seen.has('exceljs.min.js'),'Excel parser must not load on the portal entry point');
  assert(await page.evaluate(async()=>Boolean((await loadExcel()).Workbook)));
  assert(seen.has('exceljs.min.js'),'Excel parser must load through the portal gateway');
  await page.locator('[data-view="summary"]').click();
  assert.equal(await page.locator('#summary-total .tile strong').innerText(),'1');
  assert.equal(await page.locator('#summary .tile[data-filter="Aktif Kembali"] strong').innerText(),'1');
  assert.equal(await page.locator('#progress-percent').innerText(),'100%');
  assert.equal(await page.locator('#summary .tile[data-filter="Aktif Kembali"] .outcome-meter').evaluate(el=>el.style.getPropertyValue('--share')),'100%');
  await page.locator('#summary .tile[data-filter="Aktif Kembali"]').click();assert.equal(await page.locator('.customer-name').innerText(),'Pelanggan Gateway');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2),false);
  assert.equal(await page.evaluate(()=>localStorage.getItem('starlite-follow-up-v1')),null);
  assert(seen.has('app.js')&&seen.has('style.css')&&seen.has('sync.js')&&seen.has('billing.js')&&seen.has('activity.js'));
  assert.deepEqual(errors,[]);
  if(process.env.FOLLOWUP_UI_DIR){
   fs.mkdirSync(process.env.FOLLOWUP_UI_DIR,{recursive:true});
   await page.locator('[data-view="summary"]').click();await page.screenshot({path:path.join(process.env.FOLLOWUP_UI_DIR,width+'-portal-summary.png'),animations:'disabled'});
  }
  await page.locator('[data-view="settings"]').click();await page.locator('a[href="perangkat.html"]').click();await page.locator('#device-form').waitFor();
  assert.equal(await page.locator('link[href="style.css?v=30"]').count(),1);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2),false);
  assert.deepEqual(errors,[]);await page.close();
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
