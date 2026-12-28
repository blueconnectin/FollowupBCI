/* Shared by the browser and the Supabase import handler. */
(function (root) {
  const statuses = ['Belum di follow up', 'Tidak ada respon/Jawaban', 'Bersedia lanjut', 'Tidak bersedia', 'Masih mikir-mikir', 'Sudah bayar'];
  const legacyStatuses = ['Belum di-follow up', 'Sudah dihubungi, belum ada jawaban', 'Bersedia pasang', 'Sudah dipasang Starlite'];
  const sourceStatuses = ['ISOLIR', 'PERANGKAT SIAP DIAMBIL', 'PERANGKAT SUDAH DIAMBIL'];
  const payments = ['Belum bayar', 'Sudah bayar', 'Menunggu verifikasi'];
  function isFasum(row) {
    return typeof row.billingType === 'string' && row.billingType.trim().toUpperCase() === 'FASUM';
  }
  function latest(records) {
    const result = new Map();
    for (const row of records) {
      if (!row.customerId) continue;
      if (!result.has(row.customerId) || Number(row.billingCycle) > Number(result.get(row.customerId).billingCycle)) result.set(row.customerId, row);
    }
    return result;
  }
  function normalizeRows(rows) {
    if (!Array.isArray(rows) || !rows.length || rows.length > 10000) throw new Error('File harus berisi daftar harian lengkap dan tidak boleh kosong.');
    const seen = new Set();
    return rows.map(row => {
      const clean = {};
      for (const field of ['customerId','billingCycle','name','phone','area','address','customerStatus','internetStart','internetEnd','isolationDate','isolationDays','billingType']) {
        if (typeof row[field] !== 'string' || row[field].length > 1600) throw new Error('Format kolom impor tidak valid.');
        clean[field] = row[field].trim();
      }
      if (!clean.customerId || !clean.name || !/^\d+$/.test(clean.billingCycle) || clean.billingCycle.length > 8) throw new Error('ID, nama, atau Billing ke- tidak valid.');
      clean.billingCycle = String(Number(clean.billingCycle));
      if (seen.has(clean.customerId)) throw new Error('ID Pelanggan duplikat. Periksa file sebelum impor.');
      seen.add(clean.customerId);
      if (!sourceStatuses.includes(clean.customerStatus)) throw new Error('Status pelanggan tidak dikenali: ' + clean.customerStatus);
      return clean;
    });
  }
  // Reported payment remains unverified until the authoritative daily list confirms it.
  function needsVerification(status) { return status === statuses[2] || status === statuses[5]; }
  function importDaily(current, incoming, at) {
    const rows = normalizeRows(incoming);
    const existing = new Map(current.map(row => [row.id, row]));
    const recent = latest(current);
    const present = new Set(rows.map(row => row.customerId));
    const stats = {newCycles:0, updated:0, paid:0, excluded:0, fasum:0, reopened:0};
    for (const source of rows) {
      const previousCycle = recent.get(source.customerId);
      if (previousCycle && Number(source.billingCycle) < Number(previousCycle.billingCycle)) throw new Error('Billing ke- lebih lama dari data tersimpan. Gunakan file terbaru.');
      const id = JSON.stringify(['billing', source.customerId, source.billingCycle]);
      const old = existing.get(id);
      const fasum = isFasum(source);
      const excluded = fasum || source.customerStatus === 'PERANGKAT SUDAH DIAMBIL';
      const paymentStatus = needsVerification(old?.status) ? 'Menunggu verifikasi' : 'Belum bayar';
      const row = {
        ...(old || {status:statuses[0],note:'',reminder:'',updated:'',officer:previousCycle?.officer || '',history:'[]'}),
        ...source, id, paymentStatus: excluded ? (old?.paymentStatus || 'Belum bayar') : paymentStatus,
        closeReason: fasum ? 'FASUM — tidak ada pembayaran langganan' : excluded ? 'Perangkat sudah diambil' : '',
        lastSeen: at
      };
      existing.set(id, row);
      if (old) stats.updated++; else stats.newCycles++;
      if (old?.paymentStatus === 'Sudah bayar' && !excluded) stats.reopened++;
      if (source.customerStatus === 'PERANGKAT SUDAH DIAMBIL') stats.excluded++;
      if (fasum) stats.fasum++;
    }
    for (const row of recent.values()) {
      if (!present.has(row.customerId) && isEligible(row) && row.paymentStatus !== 'Sudah bayar') {
        existing.set(row.id, {...row,paymentStatus:'Sudah bayar',paidAt:at,closeReason:'Tidak tercantum di impor harian'});
        stats.paid++;
      }
    }
    return {customers:[...existing.values()],stats};
  }
  function isCurrent(row, records) { return latest(records).get(row.customerId)?.id === row.id; }
  function isEligible(row) { return Boolean(row.customerId && !isFasum(row) && row.customerStatus !== 'PERANGKAT SUDAH DIAMBIL'); }
  // Paid is confirmed only by the daily source; other payment states follow the follow-up result.
  function automaticPayment(row) {
    if (!isEligible(row) || row.paymentStatus === 'Sudah bayar') return row.paymentStatus;
    return needsVerification(row.status) ? 'Menunggu verifikasi' : 'Belum bayar';
  }
  function normalizePayment(row) {
    const paymentStatus = automaticPayment(row);
    return paymentStatus === row.paymentStatus ? row : {...row, paymentStatus};
  }
  function customerStatus(row) {
    if (isFasum(row)) return 'FASUM';
    if (isEligible(row) && row.paymentStatus === 'Sudah bayar') return 'AKTIF KEMBALI';
    return row.customerStatus || '';
  }
  root.Billing = {customerStatus,automaticPayment,normalizePayment,isFasum,statuses,legacyStatuses,payments,latest,normalizeRows,importDaily,isCurrent,isEligible};
})(globalThis);
