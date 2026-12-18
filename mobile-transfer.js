'use strict';
const target='https://mobile.blueconnect.id';
const nonce=location.hash.slice(1);
history.replaceState(null,'',location.pathname);
const button=document.getElementById('transfer'),status=document.getElementById('transfer-status');
if(!window.opener||!/^[a-f0-9-]{36}$/.test(nonce)){button.disabled=true;status.textContent='Mulai pemindahan dari kartu Follow Up di BCI Mobile.';}
button.addEventListener('click',()=>{
 try{
  const raw=localStorage.getItem('starlite-follow-up-v1');
  if(!raw){status.textContent='Tidak ada data Follow Up pada browser ini. Buka melalui browser yang sebelumnya digunakan, atau hubungkan akses tim di BCI Mobile.';return;}
  window.opener.postMessage({type:'bci-followup-transfer',nonce,raw},target);
  status.textContent='Menunggu BCI Mobile menyimpan salinan. Jangan tutup halaman ini dulu.';
 }catch{status.textContent='Data tidak dapat dibaca. Data lama tidak diubah.';}
});
window.addEventListener('message',event=>{
 if(event.origin!==target||event.source!==window.opener||event.data?.type!=='bci-followup-transfer-done'||event.data?.nonce!==nonce)return;
 button.disabled=true;status.textContent='Salinan berhasil disimpan. Kembali ke BCI Mobile untuk melanjutkan. Data lama tetap tersimpan.';
});
