# Pemindahan sinkronisasi ke Supabase

Buat proyek Supabase di akun pengelola. Dari repo ini, gunakan Supabase CLI
yang sudah terautentikasi ke akun tersebut.

```sh
supabase link --project-ref PROJECT_REF
supabase db push
supabase secrets set --env-file /path/to/private-followup.env
supabase functions deploy followup-sync --no-verify-jwt
```

File lingkungan privat hanya berisi `FOLLOWUP_ADMIN_KEY` dengan nilai acak
minimal 32 byte. Supabase memasok URL proyek dan service-role key ke Edge
Function. Simpan kunci pengelola dan service-role key di penyimpanan privat.

Isi `supabaseProjectUrl` di `sync-config.js` dengan URL proyek HTTPS.
Periksa `/functions/v1/followup-sync/health` dan pastikan permintaan ke
`/functions/v1/followup-sync/state` tanpa kunci mendapat HTTP 401 sebelum
menerbitkan frontend ke GitHub Pages.

Sebelum berpindah, ekspor cadangan dari browser yang berisi progres terbaru
dan hentikan pengeditan pada versi lama. Setelah publikasi, buka **Kelola
perangkat**, masukkan kunci pengelola Supabase, beri nama akses, lalu klik
**Buat tautan tim**. Buka tautan itu terlebih dahulu di browser desktop yang
memiliki data lama. Jika data terkini ada di file cadangan, impor file itu
setelah terhubung. Tunggu status tersinkron sebelum membagikan tautan.

Setiap pemegang tautan tim mendapat akses baca dan ubah. Cabut akses dari
**Kelola perangkat** untuk menonaktifkan tautan di semua browser. Browser
yang pernah terhubung masih dapat menyimpan salinan lokal.
