'use strict';

const statuses = Billing.statuses;
const supportedStatuses = [...statuses, ...Billing.legacyStatuses];
const defaultOfficers = [
  'Siti Qodriatul Laela',
  'Atika Ariyanti',
  'Indah Ajeng Lestari'
];
const customerIcons = {"active":"<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"m8 12 3 3 5-6\"/>","isolir": "<path d=\"m12 2 10 19H2Z\"/><path d=\"M12 8v6M12 17v1\"/>", "dismantle": "<path d=\"m12 2 10 6-10 6L2 8ZM2 12l10 6 10-6M2 16l10 6 10-6\"/>", "collected": "<circle cx=\"12\" cy=\"12\" r=\"10\"/><path d=\"m7 12 3 3 7-7\"/>", "fasum": "<rect x=\"5\" y=\"2\" width=\"14\" height=\"20\" rx=\"1\"/><path d=\"M9 6h1m4 0h1M9 10h1m4 0h1M9 14h1m4 0h1M10 22v-4h4v4\"/>", "archive": "<rect x=\"5\" y=\"4\" width=\"14\" height=\"18\" rx=\"2\"/><rect x=\"9\" y=\"2\" width=\"6\" height=\"4\" rx=\"1\"/><path d=\"M9 11h6M9 15h6M9 19h4\"/>"};
const storageKey = 'starlite-follow-up-v1';
const byId = id => document.getElementById(id);
const filter = byId('filter');
const search = byId('search');
const pagePicker = byId('page');
const pageSize = 20;
let customers = [];
let officers = [...defaultOfficers];
let activeOfficer = '';
let page = 0;
let workTab = 'all';
let ownerTab = 'all';
let historyId = '';
let editingId = '';
let resultBaseline = '';
let resultSaving = false;
let detailId = '';
let customerStatusFilter = '';
let officerFilter = '';
let storageAvailable = true;
let noticeTimer;
let indexedCustomers = null;
let latestBillingIndex = new Map();
let cumulativeResultsByRow = new Map();
let analysisCache = null;
let excelLoader = null;

function notify(message) {
  const notice = byId('notice');
  clearTimeout(noticeTimer);
  notice.hidden = false;
  notice.textContent = message;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 8000);
}

function validateBackup(data) {
  if (data?.version !== 1 || !Array.isArray(data.customers) ||
      data.customers.some(c => !c ||
        ['id','name','phone','area','note','reminder','updated'].some(k => typeof c[k] !== 'string') ||
        (c.officer !== undefined && typeof c.officer !== 'string') ||
        (c.address !== undefined && typeof c.address !== 'string') ||
        !supportedStatuses.includes(c.status) ||
        (c.reminder && !/^\d{4}-\d{2}-\d{2}$/.test(c.reminder)) ||
        (c.updated && !Number.isFinite(Date.parse(c.updated)))) ||
      new Set(data.customers.map(c => c.id)).size !== data.customers.length) {
    throw new Error('Format cadangan tidak sesuai.');
  }
  if ((data.officers !== undefined &&
      (!Array.isArray(data.officers) || data.officers.some(name => typeof name !== 'string'))) ||
      (data.activeOfficer !== undefined && typeof data.activeOfficer !== 'string')) {
    throw new Error('Format daftar petugas tidak sesuai.');
  }
  return data;
}

try {
  const stored = localStorage.getItem(storageKey);
  if (stored) {
    const data = validateBackup(JSON.parse(stored));
    customers = data.customers.map(Billing.normalizePayment);
    if (syncEndpoint && data.connection?.endpoint === syncEndpoint &&
        typeof data.connection.token === 'string' && Array.isArray(data.connection.pending)) {
      connection = data.connection;
    }
    officers = collectOfficers(data.officers ?? [], customers);
    activeOfficer = officers.includes(data.activeOfficer) ? data.activeOfficer : '';
  }
} catch {
  storageAvailable = false;
  notify('Data tersimpan tidak dapat dibaca. Coba buka aplikasi di browser semula atau pulihkan file cadangan.');
}

function collectOfficers(names, records) {
  return [...new Set([...defaultOfficers, ...names, ...records.map(customer => customer.officer)].filter(Boolean))];
}

function savedData(records = customers, names = officers, active = activeOfficer) {
  return {version: 1, customers: records, officers: names, activeOfficer: active};
}

function persist(next, message, names = officers, active = activeOfficer) {
  next = next.map(Billing.normalizePayment);
  if (!storageAvailable) {
    notify('Penyimpanan browser belum tersedia. Coba buka aplikasi di browser lain.');
    return false;
  }
  try {
    const link = queueChanges(next, names);
    writeCache(next, names, active, link);
    connection = link;
  } catch {
    notify('Perubahan gagal disimpan. Periksa ruang penyimpanan dan setelan browser.');
    return false;
  }
  customers = next;
  officers = names;
  activeOfficer = active;
  notify(message);
  if (connection.pending.length) showSync('Perubahan menunggu sinkronisasi');
  return true;
}

// Daily Excel import is the only feature that needs this large library.
function loadExcel() {
  if (globalThis.ExcelJS?.Workbook) return Promise.resolve(globalThis.ExcelJS);
  if (!excelLoader) {
    excelLoader = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'exceljs.min.js';
      script.async = true;
      const failed = () => {
        script.remove();
        reject(new Error('Pembaca Excel belum dapat dimuat. Periksa koneksi dan coba lagi.'));
      };
      script.onerror = failed;
      script.onload = () => globalThis.ExcelJS?.Workbook ? resolve(globalThis.ExcelJS) : failed();
      document.head.append(script);
    }).catch(error => {
      excelLoader = null;
      throw error;
    });
  }
  return excelLoader;
}

async function readExcel(buffer) {
  const library = await loadExcel();
  const workbook = new library.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error('Excel tidak berisi lembar data.');
  const header = [];
  sheet.getRow(1).eachCell((cell, number) => { header[number - 1] = cell.text.trim().toLowerCase(); });
  const required = ['id pelanggan','nama pelanggan','nomor pelanggan','billing ke-','status pelanggan'];
  if (required.some(field => !header.includes(field))) throw new Error('Kolom ID Pelanggan, Nama Pelanggan, Nomor Pelanggan, Billing ke-, dan Status Pelanggan wajib tersedia.');
  const rows = [];
  sheet.eachRow((row, number) => {
    if (number === 1) return;
    const get = field => {
      const index = header.indexOf(field);
      return index < 0 ? '' : row.getCell(index + 1).text.trim();
    };
    if (!row.values.some(value => value !== null && value !== undefined && String(value).trim())) return;
    rows.push({
      customerId:get('id pelanggan'), billingCycle:get('billing ke-'),
      name:get('nama pelanggan'), phone:get('nomor pelanggan'), address:get('alamat'),
      area:['kelurahan','kecamatan','kota/kabupaten','provinsi'].map(get).filter(Boolean).join(', '),
      customerStatus:get('status pelanggan').toUpperCase(), billingType:get('billing status'),
      internetStart:get('tanggal internet mulai'), internetEnd:get('tanggal internet berakhir'),
      isolationDate:get('tanggal isolir'), isolationDays:get('lama isolir (hari)')
    });
  });
  return Billing.normalizeRows(rows);
}

function normalizePhone(value) {
  const clean = value.trim();
  if (!/^\+?[\d\s().-]+$/.test(clean)) return '';
  let digits = clean.replace(/\D/g, '');
  if (digits.startsWith('0')) digits = '62' + digits.slice(1);
  if (digits.startsWith('8')) digits = '62' + digits;
  return /^628\d{7,11}$/.test(digits) ? digits : '';
}

function importRows(incoming, fromBackup, current = customers) {
  const merged = new Map(current.map(c => [c.id, c]));
  for (const row of incoming) {
    const existing = merged.get(row.id);
    if (!existing) {
      merged.set(row.id, row);
      continue;
    }

    const followUp = fromBackup && Date.parse(row.updated) >= (Date.parse(existing.updated) || 0)
      ? row : existing;
    const address = fromBackup
      ? (followUp.address ?? existing.address ?? row.address)
      : (row.address || existing.address || row.address);
    const mergedRow = {...followUp, address, officer: followUp.officer ?? existing.officer ?? row.officer};
    if (existing.customerId) {
      for (const field of ['customerId','billingCycle','customerStatus','paymentStatus','closeReason','lastSeen','paidAt',
        'name','phone','area','address','internetStart','internetEnd','isolationDate','isolationDays','billingType']) {
        if (existing[field] !== undefined) mergedRow[field] = existing[field];
      }
      const events = new Map([...readHistory(existing), ...readHistory(row)].map(event => [event.id, event]));
      mergedRow.history = JSON.stringify([...events.values()]);
    }
    merged.set(row.id, mergedRow);
  }
  return [...merged.values()];
}

function setStatusFilter(value) {
  filter.value = value;
  page = 0;
  render();
}

function outcomeLabel(status) {
  return status === 'Sudah bayar' ? 'Sudah bayar (laporan)' : status;
}
function outcomeTone(status) {
  return status === FollowupActivity.activeAgain ? 'active-again' : String(statuses.indexOf(status));
}
function openHistoricalCustomers(status, name = '') {
  search.value = '';
  workTab = 'all';
  ownerTab = 'all';
  officerFilter = name;
  customerStatusFilter = '';
  byId('payment-filter').value = 'cumulative';
  if (byId('officer-report-dialog').open) byId('officer-report-dialog').close();
  showView('customers');
  setStatusFilter(status);
  jumpToCustomers();
}
function renderSummary(snapshot, historical) {
  const counts = historical.outcomes;
  for (const status of snapshot.outcomes.keys()) {
    if (status && !Array.from(filter.options).some(option => option.value === status)) filter.add(new Option(status,status));
  }
  renderRace(historical);
  if (byId('officer-report-dialog').open) renderOfficerSummary(historical);
  const total = historical.total;
  const confirmed = counts.get(FollowupActivity.activeAgain);
  const percent = total ? Math.round(confirmed / total * 100) : 0;
  byId('progress').value = percent;
  byId('progress-percent').textContent = percent + '%';
  byId('progress-detail').textContent = total
    ? confirmed + ' dari ' + total + ' pelanggan yang ditindaklanjuti'
    : 'Belum ada riwayat follow-up.';

  const summary = byId('summary');
  const previousFocus = summary.contains(document.activeElement)
    ? document.activeElement.dataset.filter : undefined;
  const tiles = ['', ...counts.keys()].map(status => {
    const tile = document.createElement('button');
    tile.className = 'tile';
    tile.dataset.tone = status ? outcomeTone(status) : '-1';
    tile.dataset.filter = status;
    tile.setAttribute('aria-pressed', String(byId('payment-filter').value === 'cumulative' && filter.value === status));
    const count = document.createElement('strong');
    count.textContent = status ? counts.get(status) || 0 : total;
    const label = document.createElement('span');
    label.textContent = outcomeLabel(status) || 'Total sudah ditindaklanjuti';
    tile.append(label, count);
    const share = document.createElement('span');
    share.className = 'outcome-share';
    share.textContent = total ? Math.round(Number(count.textContent) / total * 100) + '% dari total' : '0 pelanggan';
    if (status) {
      tile.append(share);
      const marker = document.createElement('span');
      marker.className = 'outcome-meter';
      marker.setAttribute('aria-hidden', 'true');
      marker.style.setProperty('--share', (total ? Number(count.textContent) / total * 100 : 0) + '%');
      tile.append(marker);
    }
    tile.addEventListener('click', () => openHistoricalCustomers(status));
    return tile;
  });
  byId('summary-total').replaceChildren(tiles[0]);
  byId('summary-outcomes').replaceChildren(...tiles.slice(1));
  tiles.find(tile => tile.dataset.filter === previousFocus)?.focus({preventScroll: true});
}

function updateStatusChip(card, status) {
  const chip = card.querySelector('.status-chip');
  chip.textContent = outcomeLabel(status);
  chip.dataset.tone = statuses.indexOf(status);
}

function displayPayment(element, status) {
  element.textContent = status;
  element.dataset.paymentTone = status === 'Sudah bayar' ? 'paid' : status === 'Menunggu verifikasi' ? 'review' : status === 'Belum bayar' ? 'due' : 'neutral';
}
function displayResultPayment(customer) {
  const status = Billing.automaticPayment(customer);
  displayPayment(byId('result-payment'), status);
  byId('result-payment-help').hidden = status !== 'Menunggu verifikasi';
}

function updateCustomer(customer, update, message, active = activeOfficer) {
  const next = customers.map(c => c.id === customer.id ? {...c, ...update, updated: new Date().toISOString()} : c);
  return persist(next, message, officers, active);
}

function fillOfficerPicker(picker, value, placeholder) {
  picker.replaceChildren(new Option(placeholder, ''), ...officers.map(name => new Option(name, name)));
  picker.value = value;
}

function renderActiveOfficer() {
  fillOfficerPicker(byId('active-officer'), activeOfficer, 'Pilih petugas aktif');
  const rows = officers.map(name => {
    const row = document.createElement('li');
    const initials = document.createElement('span');
    initials.className = 'officer-avatar';
    initials.setAttribute('aria-hidden', 'true');
    initials.textContent = name.split(/\s+/).filter(Boolean).slice(0, 2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase('id-ID');
    const text = document.createElement('span');
    text.textContent = name;
    row.append(initials, text);
    return row;
  });
  byId('settings-officers').replaceChildren(...rows);
}

function updateCardMeta(card, customer) {
  const meta = card.querySelector('.meta');
  const parts = [];
  if (customer.reminder) {
    const reminder = new Date(customer.reminder + 'T00:00:00');
    if (Number.isFinite(reminder.valueOf())) {
      const prefix = actionable(customer) && customer.reminder < todayKey() ? 'Jadwal terlewat · ' : actionable(customer) && customer.reminder === todayKey() ? 'Jadwal hari ini · ' : 'Follow-up berikutnya · ';
      parts.push(prefix + reminder.toLocaleDateString('id-ID', {dateStyle:'medium'}));
      meta.dataset.due = actionable(customer) && customer.reminder <= todayKey() ? 'true' : 'false';
    }
  }

  meta.textContent = parts.join(' · ');
  meta.hidden = !parts.length;
  card.querySelector('.card-timing').hidden = meta.hidden && card.querySelector('.overdue-info').hidden;
}

function makeCard(customer, phoneCounts) {
  const card = byId('card').content.firstElementChild.cloneNode(true);
  card.dataset.rowId = customer.id;
  const phone = normalizePhone(customer.phone);
  const name = customer.name || 'Tanpa nama';
  card.querySelector('.customer-name').textContent = name;
  card.querySelector('.customer-name').addEventListener('click', () => openDetail(customer.id));
  card.querySelector('.view-detail').addEventListener('click', () => openDetail(customer.id));
  updateStatusChip(card, customer.status);
  if (byId('payment-filter').value === 'cumulative') {
    const result = cumulativeResultsByRow.get(customer.id);
    if (result) {
      const historyResult = document.createElement('p');
      historyResult.className = 'cumulative-result';
      historyResult.dataset.tone = outcomeTone(result.status);
      historyResult.textContent = 'Hasil kumulatif: ' + outcomeLabel(result.status);
      card.querySelector('.followup-facts').before(historyResult);
    }
  }
  const displayStatus = customerDisplayStatus(customer);
  const statusRow = card.querySelector('.customer-status-row');
  statusRow.dataset.customerTone = displayStatus.tone;
  card.querySelector('.customer-status-badge strong').textContent = displayStatus.label;
  card.querySelector('.customer-status-badge svg').innerHTML = customerIcons[displayStatus.tone];
  const closed = !actionable(customer);
  const overdue = card.querySelector('.overdue-info');
  overdue.hidden = closed;
  const sourceDays = String(customer.isolationDays ?? '').trim();
  const days = /^\d+$/.test(sourceDays) ? Number(sourceDays) : NaN;
  overdue.querySelector('span').textContent = Number.isSafeInteger(days)
    ? 'Belum bayar ' + days.toLocaleString('id-ID') + ' hari'
    : 'Lama tunggakan belum tersedia';
  card.classList.toggle('closed-card', closed);
  card.querySelector('.followup-facts').hidden = closed;
  card.querySelector('.card-buttons').hidden = closed;
  const closedMessage = card.querySelector('.closed-message');
  closedMessage.hidden = !closed;
  closedMessage.textContent = Billing.isFasum(customer) ? 'Tidak ditagih'
    : customer.paymentStatus === 'Sudah bayar' ? 'Pembayaran selesai'
    : customer.customerStatus === 'PERANGKAT SUDAH DIAMBIL' ? 'Tindak lanjut ditutup'
    : 'Arsip siklus sebelumnya';
  const billing = card.querySelector('.billing-info');
  billing.textContent = customer.customerId
    ? 'ID ' + customer.customerId + ' · Billing ke-' + customer.billingCycle
    : 'Arsip follow-up pemasangan';
  displayPayment(card.querySelector('.payment-chip'), Billing.isFasum(customer) ? 'FASUM · Tidak ditagih' : customer.paymentStatus || 'Arsip');
  card.querySelector('.edit-result').disabled = !actionable(customer);
  card.querySelector('.phone').textContent = customer.phone || 'Nomor belum tersedia';
  const address = card.querySelector('.address');
  address.querySelector('span').textContent = customer.address ?? '';
  address.hidden = !customer.address;
  card.querySelector('.duplicate').hidden = (phoneCounts.get(phone) || 0) < 2;
  const chat = card.querySelector('.wa');
  if (phone && actionable(customer)) {
    const message = [
      'Halo Bapak/Ibu *' + name + '*,',
      'Kami dari Customer Service PT Blue Connect Indonesia (Mitra Starlite Ciamis).',
      'Kami ingin menindaklanjuti pembayaran dan kelanjutan layanan internet Bapak/Ibu dengan ID pelanggan *' + customer.customerId + '*.',
      Number.isSafeInteger(days) && days > 10
        ? 'Tersedia *voucher potongan harga Rp35.000* bagi Bapak/Ibu yang bersedia mengaktifkan kembali layanan internet.' : '',
      'Apakah Bapak/Ibu berkenan untuk aktif kembali? Silakan balas pesan ini agar kami dapat membantu prosesnya. Jika ada kendala pembayaran atau layanan, silakan sampaikan kepada kami.',
      'Apabila Bapak/Ibu sudah melakukan pembayaran, mohon kirimkan bukti pembayaran untuk kami verifikasi.',
      'Terima kasih atas waktu dan kepercayaan Bapak/Ibu. 🙏'
    ].filter(Boolean).join('\n\n');
    chat.href = 'https://wa.me/' + phone + '?text=' + encodeURIComponent(message);
  } else {
    chat.querySelector('span').textContent = actionable(customer) ? 'Periksa nomor' : 'Tindak lanjut ditutup';
    chat.setAttribute('aria-label', actionable(customer) ? 'Nomor perlu diperiksa sebelum membuka WhatsApp' : 'Tindak lanjut ditutup');
    chat.removeAttribute('target');
    chat.setAttribute('aria-disabled','true');
  }

  const handling = card.querySelector('.handling');
  if (customer.handlingOfficer && Date.parse(customer.handlingUntil) > Date.now()) {
    handling.hidden = false;
    handling.textContent = 'Sedang ditangani ' + customer.handlingOfficer;
  }
  chat.addEventListener('click', event => {
    if (!chat.hasAttribute('href')) { event.preventDefault(); return; }
    if (!activeOfficer) {
      event.preventDefault();
      notify('Pilih petugas aktif sebelum menghubungi pelanggan.');
      byId('active-officer').focus();
      return;
    }
    const current = customers.find(c => c.id === customer.id);
    if (current.handlingOfficer && current.handlingOfficer !== activeOfficer &&
        Date.parse(current.handlingUntil) > Date.now() &&
        !confirm('Pelanggan sedang ditangani ' + current.handlingOfficer + '. Tetap buka WhatsApp?')) {
      event.preventDefault();
      return;
    }
    if (!updateCustomer(current, {handlingOfficer: activeOfficer, handlingUntil: new Date(Date.now() + 15 * 60000).toISOString()},
      'Ditandai sedang ditangani selama 15 menit.')) {
      event.preventDefault();
      return;
    }
    render();
    synchronize();
  });
  card.querySelector('.view-history').addEventListener('click', () => openHistory(customer.id));
  card.querySelector('.assigned span').textContent = (customer.officer || 'Belum ditetapkan');
  card.querySelector('.edit-result').addEventListener('click', () => openResult(customer.id));
  updateCardMeta(card, customer);
  return card;
}

// State updates replace the customer/officer arrays. Search, filters and pagination
// reuse the same derived data until a replacement, a WIB day change, or a future
// history event becomes eligible. A backward clock adjustment invalidates it too.
function reportData(now = new Date()) {
  const today = FollowupActivity.dateKey(now);
  const time = now.getTime();
  if (!analysisCache || analysisCache.records !== customers || analysisCache.officers !== officers) {
    const index = billingIndex();
    const phoneCounts = new Map();
    for (const c of customers) {
      const phone = normalizePhone(c.phone);
      if (phone) phoneCounts.set(phone, (phoneCounts.get(phone) || 0) + 1);
    }
    analysisCache = {
      records: customers, officers, names: collectOfficers(officers, customers), phoneCounts,
      index, snapshot: FollowupActivity.summarizeBilling(customers, index)
    };
  }
  const cache = analysisCache;
  if (cache.today !== today) {
    cache.today = today;
    cache.queue = FollowupActivity.workQueue(customers, now, cache.snapshot);
    cache.priority = null;
    cache.historical = null;
  }
  if (!cache.historical || time < cache.reportAt || time >= cache.historical.nextEventAt) {
    cache.historical = FollowupActivity.historicalSummary(customers, cache.names, now, cache.snapshot);
    cache.reportAt = time;
    cache.periodReports = new Map();
  }
  return cache;
}

function render() {
  if (byId('customer-detail').open) renderDetail();
  const query = search.value.trim().toLowerCase();
  const selected = filter.value;
  const now = new Date();
  const data = reportData(now);
  const {phoneCounts, snapshot, historical, queue, today} = data;
  const cumulativeScope = byId('payment-filter').value === 'cumulative';
  const selectedActor = ownerTab === 'mine' ? activeOfficer : officerFilter;
  const historicalResults = selectedActor ? historical.officerDetails.get(selectedActor)?.results : historical.results;
  cumulativeResultsByRow = cumulativeScope
    ? new Map([...(historicalResults || new Map()).values()].map(result => [result.row.id,result]))
    : new Map();
  byId('stat-followup').textContent = queue.pending;
  byId('stat-due').textContent = queue.due;
  byId('stat-overdue').textContent = queue.overdue + ' terlewat';
  byId('stat-verify').textContent = queue.verify;
  const sorted = byId('customer-sort').value === 'priority';
  if (sorted && !data.priority) data.priority = FollowupActivity.prioritize(customers, customers, now, data.index);
  const visible = (sorted ? data.priority : customers).filter(c => matchesPayment(c) && matchesExtraFilters(c) &&
    (ownerTab !== 'mine' || Boolean(activeOfficer && (cumulativeScope || c.officer === activeOfficer))) && matchesWork(c, today) &&
    (!selected || (cumulativeScope ? cumulativeResultsByRow.get(c.id)?.status === selected : c.status === selected)) &&
    [c.name, c.phone, c.customerId || '', c.address ?? '', c.area, normalizePhone(c.phone)].some(value => value.toLowerCase().includes(query))
  );
  renderFilterIndicator();
  byId('address-hint').hidden = true;
  renderSummary(snapshot,historical);
  const latestCustomers = snapshot.latest;
  byId('customer-overview-count').textContent = latestCustomers.length.toLocaleString('id-ID') + ' pelanggan · ' + snapshot.active.length.toLocaleString('id-ID') + ' tagihan aktif';
  for (const [key, status] of [['isolir','ISOLIR'],['dismantle','PERANGKAT SIAP DIAMBIL'],['active','AKTIF KEMBALI'],['collected','PERANGKAT SUDAH DIAMBIL'],['fasum','FASUM']]) {
    const count = snapshot.customerStatuses.get(status) || 0;
    byId('customer-total-' + key).textContent = count;
    byId('customer-share-' + key).textContent = (latestCustomers.length ? Math.round(count / latestCustomers.length * 100) : 0) + '% dari total';
  }
  document.querySelectorAll('[data-work]').forEach(button => button.setAttribute('aria-pressed', button.dataset.work === workTab));
  document.querySelectorAll('[data-owner]').forEach(button => button.setAttribute('aria-pressed', button.dataset.owner === ownerTab));
  const pages = Math.max(1, Math.ceil(visible.length / pageSize));
  page = Math.min(page, pages - 1);
  byId('count').textContent = visible.length + (cumulativeScope ? ' pelanggan unik' : ' siklus tagihan');
  const list = byId('list');
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const focusedRow = focused?.closest('[data-row-id]')?.dataset.rowId;
  const controls = ['customer-name','edit-result','view-detail','view-history','wa'];
  const focusControl = controls.find(key => focused?.classList.contains(key));
  list.replaceChildren(...visible.slice(page * pageSize, (page + 1) * pageSize).map(c => makeCard(c, phoneCounts)));
  if (!visible.length) {
    const empty = document.createElement('section');
    empty.className = 'empty list-empty';
    empty.setAttribute('aria-labelledby', 'list-empty-title');
    list.append(empty);
    renderEmptyState();
  }
  if (focusControl && focusedRow) {
    [...list.querySelectorAll('[data-row-id]')].find(card => card.dataset.rowId === focusedRow)
      ?.querySelector('.' + focusControl)?.focus({preventScroll:true});
  }
  byId('backup').disabled = !customers.length;
  byId('pager').hidden = pages <= 1;
  if (pagePicker.options.length !== pages) {
    pagePicker.replaceChildren(...Array.from({length: pages}, (_, index) =>
      new Option((index + 1) + ' / ' + pages, index)
    ));
  }
  pagePicker.value = page;
  byId('prev').disabled = page === 0;
  byId('next').disabled = page + 1 === pages;
}

function renderEmptyState() {
  const panel = byId('list').querySelector('.list-empty');
  if (!panel) return;
  const hasBilling = customers.some(customer => customer.customerId);
  const hasFilter = Boolean(search.value.trim() || filterCount());
  const syncState = byId('sync-brief').dataset.state;
  const syncMessage = byId('sync-status').textContent;
  let heading = 'Belum ada data pelanggan';
  let explanation = 'Impor Excel penagihan harian dari Pengaturan untuk mulai.';
  let actionLabel = 'Buka Pengaturan';
  let action = () => { showView('settings'); window.scrollTo(0,0); byId('settings-title').focus(); };
  if (!storageAvailable) {
    heading = 'Data belum dapat dibaca';
    explanation = 'Periksa browser yang digunakan sebelumnya atau pulihkan dari cadangan. Hindari menganggap data kosong.';
  } else if (!customers.length && (syncState === 'connecting' || (connection.token && syncing && !syncState))) {
    heading = 'Memuat data tim…';
    explanation = 'Tunggu hingga sinkronisasi selesai.';
    actionLabel = '';
  } else if (!customers.length && ['offline','revoked','pending'].includes(syncState)) {
    heading = 'Data tim belum tersedia';
    explanation = syncMessage || 'Periksa koneksi dan akses perangkat.';
  } else if (hasBilling && hasFilter) {
    heading = 'Tidak ada pelanggan yang cocok';
    explanation = 'Ubah pencarian atau reset filter untuk menampilkan daftar aktif.';
    actionLabel = 'Reset pencarian & filter';
    action = resetCustomerFilters;
  } else if (hasBilling) {
    heading = 'Tidak ada tagihan aktif';
    explanation = 'Lihat siklus terbaru, hasil kumulatif, atau arsip melalui Filter.';
    actionLabel = 'Buka filter';
    action = () => byId('open-filter').click();
  } else if (customers.length) {
    explanation = 'Impor Excel penagihan harian melalui Pengaturan. Data pemasangan lama tersedia melalui filter Arsip pemasangan lama.';
  }
  const title = document.createElement('h3'); title.id = 'list-empty-title'; title.textContent = heading;
  const description = document.createElement('p'); description.textContent = explanation;
  panel.replaceChildren(title,description);
  if (actionLabel) { const button = document.createElement('button'); button.type = 'button'; button.textContent = actionLabel; button.addEventListener('click', action); panel.append(button); }
}

filter.replaceChildren(new Option('Semua status', ''), ...statuses.map(value => new Option(outcomeLabel(value), value)), new Option(FollowupActivity.activeAgain, FollowupActivity.activeAgain));
filter.addEventListener('change', () => setStatusFilter(filter.value));
search.addEventListener('input', () => { page = 0; render(); });
byId('customer-sort').addEventListener('change', () => { page = 0; render(); });
function resetCustomerFilters() {
  search.value = '';
  customerStatusFilter = '';
  officerFilter = '';
  workTab = 'all';
  ownerTab = 'all';
  byId('payment-filter').value = 'active';
  setStatusFilter('');
  search.focus();
}
byId('clear-filters').addEventListener('click', resetCustomerFilters);
function jumpToCustomers() {
  const heading = byId('customer-title');
  heading.focus({preventScroll: true});
  heading.scrollIntoView({block: 'start'});
}

function goToPage(index) {
  page = index;
  render();
  jumpToCustomers();
}

byId('prev').addEventListener('click', () => goToPage(page - 1));
byId('next').addEventListener('click', () => goToPage(page + 1));
pagePicker.addEventListener('change', () => goToPage(Number(pagePicker.value)));

byId('active-officer').addEventListener('change', event => {
  if (!persist(customers, 'Pilihan petugas aktif tersimpan.', officers, event.target.value)) renderActiveOfficer();
});

byId('officer-form').addEventListener('submit', event => {
  event.preventDefault();
  const input = byId('officer-name');
  const name = input.value.trim().replace(/\s+/g, ' ');
  if (!name) {
    input.focus();
    return;
  }
  const existing = officers.find(saved => saved.toLocaleLowerCase('id-ID') === name.toLocaleLowerCase('id-ID'));
  const next = existing ? officers : [...officers, name];
  if (persist(customers, 'Petugas aktif tersimpan.', next, existing || name)) {
    input.value = '';
    renderActiveOfficer();
    for (const picker of document.querySelectorAll('#list .officer')) {
      fillOfficerPicker(picker, picker.value, 'Belum ditetapkan');
    }
  }
});

byId('import').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  event.target.disabled = true;
  const importLabel = byId('import-label');
  importLabel.textContent = 'Memeriksa file…';
  importLabel.setAttribute('aria-busy','true');
  try {
    const fromBackup = file.name.toLowerCase().endsWith('.json');
    if (!fromBackup) {
      const rows = await readExcel(await file.arrayBuffer());
      await previewDailyImport(rows, file.name);
      return;
    }
    const data = fromBackup
      ? validateBackup(JSON.parse(await file.text()))
      : {customers: []};
    const next = importRows(data.customers, fromBackup);
    const names = collectOfficers([...officers, ...(data.officers ?? [])], [...next, ...data.customers]);
    const active = activeOfficer || (names.includes(data.activeOfficer) ? data.activeOfficer : '');
    if (persist(next, 'Impor selesai. Total ' + next.length + ' entri.', names, active)) {
      renderActiveOfficer();
      search.value = '';
      setStatusFilter('');
    }
  } catch (error) {
    notify('Impor gagal. ' + error.message);
  } finally {
    event.target.value = '';
    event.target.disabled = false;
    importLabel.textContent = 'Impor Excel / cadangan';
    importLabel.removeAttribute('aria-busy');
  }
});

byId('backup').addEventListener('click', () => {
  const file = new Blob([JSON.stringify(savedData(), null, 2)], {type:'application/json'});
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'cadangan-starlite-' + new Date().toISOString().slice(0, 10) + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

renderActiveOfficer();
render();
initSync();

function todayKey() {
  return FollowupActivity.dateKey(new Date());
}
function dueToday(customer, today = todayKey()) {
  return Boolean(customer.reminder && customer.reminder <= today &&
    actionable(customer));
}
function matchesWork(customer, today = todayKey()) {
  if (workTab === 'today') return actionable(customer) && customer.reminder === today;
  if (workTab === 'overdue') return actionable(customer) && Boolean(customer.reminder && customer.reminder < today);
  if (workTab === 'due') return dueToday(customer,today);
  return workTab !== 'pending' || (actionable(customer) && customer.status === statuses[0]);
}
function showView(view) {
  for (const name of ['customers', 'summary', 'settings']) {
    byId(name + '-view').hidden = name !== view;
  }
  document.querySelector('.dashboard-head').classList.toggle('settings-header', view === 'settings');
  document.querySelectorAll('[data-view]').forEach(button => button.setAttribute('aria-current', button.dataset.view === view ? 'page' : 'false'));
}
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => {
  showView(button.dataset.view);
  window.scrollTo(0, 0);
}));
document.querySelectorAll('[data-work]').forEach(button => button.addEventListener('click', () => {
  workTab = button.dataset.work;
  page = 0;
  render();
}));
document.querySelectorAll('[data-customer-summary]').forEach(button => button.addEventListener('click', () => {
  search.value = '';
  customerStatusFilter = button.dataset.customerSummary;
  officerFilter = '';
  ownerTab = 'all';
  showView('customers');
  workTab = 'all';
  byId('payment-filter').value = customerStatusFilter === 'FASUM' ? 'fasum'
    : customerStatusFilter === 'PERANGKAT SUDAH DIAMBIL' ? 'excluded'
    : customerStatusFilter === 'AKTIF KEMBALI' ? 'paid' : 'current';
  setStatusFilter('');
  jumpToCustomers();
}));
function openResult(id) {
  const customer = customers.find(c => c.id === id);
  if (!customer || !actionable(customer)) return;
  editingId = id;
  byId('result-name').textContent = customer.name + ' · ID ' + customer.customerId + ' · Billing ke-' + customer.billingCycle;
  displayResultPayment(customer);
  const choices = statuses.map((status, index) => {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'result-status';
    radio.value = status;
    radio.addEventListener('change', () => {
      displayResultPayment({...customer, status});
    });
    radio.required = true;
    radio.checked = status === customer.status;
    label.dataset.tone = index;
    label.append(radio, outcomeLabel(status));
    return label;
  });
  byId('result-statuses').replaceChildren(byId('result-statuses').querySelector('legend'), ...choices);
  fillOfficerPicker(byId('result-officer'), customer.officer || activeOfficer, 'Belum ditetapkan');
  byId('result-note').value = customer.note;
  byId('result-date').value = customer.reminder;
  byId('result-error').hidden = true;
  byId('result-form').querySelector('[type="submit"]').disabled = false;
  resultBaseline = resultSnapshot();
  byId('result-dialog').showModal();
}
function resultSnapshot() {
  return JSON.stringify([byId('result-form').elements['result-status'].value,
    byId('result-officer').value,byId('result-note').value,byId('result-date').value]);
}
function canCloseResult() {
  return !resultSaving && (resultSnapshot() === resultBaseline || confirm('Tutup tanpa menyimpan perubahan hasil follow-up?'));
}
byId('close-result').addEventListener('click', () => { if (canCloseResult()) byId('result-dialog').close(); });
byId('result-dialog').addEventListener('cancel', event => { if (!canCloseResult()) event.preventDefault(); });
byId('result-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!byId('result-dialog').open || resultSaving) return;
  const customer = customers.find(c => c.id === editingId);
  const error = byId('result-error');
  if (!customer || !actionable(customer)) {
    error.textContent = 'Pelanggan sudah tidak aktif untuk ditindaklanjuti. Tutup formulir dan periksa detail terbaru.';
    error.hidden = false;
    return;
  }
  const submit = byId('result-form').querySelector('[type="submit"]');
  resultSaving = true; submit.disabled = true; error.hidden = true;
  const update = {
    handlingOfficer: '',
    handlingUntil: '',
    status: byId('result-form').elements['result-status'].value,
    officer: byId('result-officer').value,
    note: byId('result-note').value,
    reminder: byId('result-date').value
  };
  update.paymentStatus = Billing.automaticPayment({...customer, ...update});
  const eventEntry = {id: crypto.randomUUID(), at: new Date().toISOString(),
    officer: activeOfficer || update.officer, status: update.status, note: update.note, reminder: update.reminder, paymentStatus: update.paymentStatus};
  const entries = readHistory(customer);
  update.history = JSON.stringify([...entries, eventEntry]);
  if (updateCustomer(customer, update, 'Hasil follow-up tersimpan.')) {
    const y = window.scrollY;
    byId('result-dialog').close();
    render();
    window.scrollTo(0, y);
    const card = [...byId('list').querySelectorAll('[data-row-id]')].find(row => row.dataset.rowId === editingId);
    (card?.querySelector('.edit-result:not(:disabled)') || byId('search')).focus({preventScroll:true});
  } else {
    error.textContent = byId('notice').textContent || 'Hasil belum tersimpan. Periksa penyimpanan browser lalu coba lagi.';
    error.hidden = false;
  }
  resultSaving = false; submit.disabled = false;
});
showView('customers');

function readHistory(customer) {
  try {
    const entries = JSON.parse(customer.history || '[]');
    return Array.isArray(entries) ? entries : [];
  } catch { return []; }
}
function openHistory(id) {
  const customer = customers.find(c => c.id === id);
  if (!customer) return;
  historyId = id;
  byId('history-new').disabled = !actionable(customer);
  byId('history-name').textContent = customer.name;
  byId('history-phone').textContent = [customer.phone, customer.customerId ? 'ID ' + customer.customerId : 'Arsip pemasangan', customer.customerId ? 'Billing ke-' + customer.billingCycle : '', customer.customerId ? customer.paymentStatus : ''].filter(Boolean).join(' · ');
  byId('history-current').textContent = outcomeLabel(customer.status);
  byId('history-current').dataset.tone = statuses.indexOf(customer.status);
  const entries = readHistory(customer).slice().sort((a,b) => b.at.localeCompare(a.at));
  const nodes = entries.map(entry => {
    const item = document.createElement('article');
    item.className = 'history-entry';
    const time = document.createElement('strong');
    time.textContent = new Date(entry.at).toLocaleString('id-ID', {dateStyle:'medium', timeStyle:'short'});
    const officer = document.createElement('p');
    officer.textContent = entry.officer || 'Petugas belum dicatat';
    const status = document.createElement('p');
    status.textContent = outcomeLabel(entry.status) + (entry.paymentStatus ? ' · ' + entry.paymentStatus : '');
    status.className = 'status-chip';
    status.dataset.tone = statuses.indexOf(entry.status);
    const note = document.createElement('p');
    note.textContent = entry.note;
    const reminder = document.createElement('p');
    reminder.textContent = entry.reminder ? 'Jadwal berikutnya ' + entry.reminder : '';
    item.append(time, officer, status, note, reminder);
    return item;
  });
  if (!nodes.length) {
    const empty = document.createElement('p');
    empty.textContent = 'Riwayat mulai dicatat setelah pembaruan ini. Catatan terakhir: ' + (customer.note || 'Belum ada.');
    nodes.push(empty);
  }
  byId('history-list').replaceChildren(...nodes);
  byId('history-dialog').showModal();
}
byId('close-history').addEventListener('click', () => byId('history-dialog').close());
byId('history-new').addEventListener('click', () => {
  byId('history-dialog').close();
  openResult(historyId);
});
document.querySelectorAll('[data-owner]').forEach(button => button.addEventListener('click', () => {
  ownerTab = button.dataset.owner;
  officerFilter = '';
  page = 0;
  render();
  if (ownerTab === 'mine' && !activeOfficer) notify('Pilih petugas aktif untuk menampilkan pelanggan Anda.');
}));
byId('active-officer').addEventListener('change', () => { page = 0; render(); });

document.querySelectorAll('[data-work-stat]').forEach(button => button.addEventListener('click', () => {
  search.value = '';
  customerStatusFilter = '';
  officerFilter = '';
  ownerTab = 'all';
  filter.value = '';
  byId('payment-filter').value = button.dataset.workStat === 'verify' ? 'verify' : 'active';
  showView('customers');
  workTab = button.dataset.workStat === 'verify' ? 'all' : button.dataset.workStat;
  page = 0;
  render();
  jumpToCustomers();
}));

function renderOfficerSummary(historical = reportData().historical) {
  byId('officer-history-total').textContent = historical.total.toLocaleString('id-ID');
  byId('officer-history-outcomes').replaceChildren(...[...historical.outcomes].map(([status,value]) => {
    const group = document.createElement('div');
    const term = document.createElement('dt');
    term.textContent = outcomeLabel(status);
    const amount = document.createElement('dd');
    amount.textContent = value.toLocaleString('id-ID');
    group.dataset.tone = outcomeTone(status);
    group.append(term, amount);
    return group;
  }));
  const cards = historical.ranking.map(({name,count}) => {
    const outcomes = historical.officerDetails.get(name).counts;
    const card = document.createElement('article');
    card.className = 'officer-report';
    const title = document.createElement('h3');
    title.textContent = name;
    const cumulative = document.createElement('div');
    cumulative.className = 'officer-cumulative';
    const cumLabel = document.createElement('span');
    cumLabel.textContent = 'Follow-up semua periode';
    const cumTotal = document.createElement('strong');
    cumTotal.className = 'officer-cumulative-count';
    cumTotal.textContent = count.toLocaleString('id-ID');
    cumulative.append(cumLabel, cumTotal);
    const metrics = document.createElement('dl');
    for (const [status,value] of outcomes) {
      const group = document.createElement('div');
      group.dataset.tone = outcomeTone(status);
      group.dataset.outcome = status;
      const term = document.createElement('dt');
      const drillDown = document.createElement('button');
      drillDown.type = 'button';
      drillDown.className = 'officer-outcome-action';
      drillDown.textContent = outcomeLabel(status);
      drillDown.setAttribute('aria-label', outcomeLabel(status) + ' — ' + name + ', lihat pelanggan');
      drillDown.disabled = !value;
      drillDown.addEventListener('click', () => openHistoricalCustomers(status, name));
      term.append(drillDown);
      const amount = document.createElement('dd');
      const ratio = count ? Math.round(value / count * 100) : 0;
      amount.textContent = value.toLocaleString('id-ID') + ' · ' + ratio + '%';
      const bar = document.createElement('progress');
      bar.max = count || 1;
      bar.value = value;
      bar.setAttribute('aria-label', outcomeLabel(status) + ' — ' + name);
      group.append(term, amount, bar);
      metrics.append(group);
    }
    card.append(title, cumulative, metrics);
    return card;
  });
  byId('officer-summary').replaceChildren(...cards);
}

function billingIndex() {
  if (indexedCustomers !== customers) {
    latestBillingIndex = Billing.latest(customers);
    indexedCustomers = customers;
  }
  return latestBillingIndex;
}
function actionable(customer) {
  return Billing.isEligible(customer) && (billingIndex().get(customer.customerId)?.id === customer.id) && customer.paymentStatus !== 'Sudah bayar';
}
function matchesPayment(customer) {
  const scope = byId('payment-filter').value;
  if (scope === 'legacy') return !customer.customerId;
  if (scope === 'history') return Boolean(customer.customerId);
  if (scope === 'cumulative') return cumulativeResultsByRow.has(customer.id);
  if (!customer.customerId || !(billingIndex().get(customer.customerId)?.id === customer.id)) return false;
  if (scope === 'fasum') return Billing.isFasum(customer);
  if (scope === 'excluded') return customer.customerStatus === 'PERANGKAT SUDAH DIAMBIL';
  if (!Billing.isEligible(customer)) return false;
  if (scope === 'current') return true;
  if (scope === 'unpaid') return customer.paymentStatus === 'Belum bayar';
  if (scope === 'paid') return customer.paymentStatus === 'Sudah bayar';
  if (scope === 'verify') return customer.paymentStatus === 'Menunggu verifikasi';
  return customer.paymentStatus !== 'Sudah bayar';
}
byId('payment-filter').addEventListener('change', () => { page = 0; render(); });

let pendingImport = null;
let importing = false;
async function previewDailyImport(rows, filename) {
  if (connection.token) {
    await synchronize();
    if (syncing || connection.pending.length) throw new Error('Tunggu perubahan lokal selesai tersinkron sebelum impor.');
  }
  const snapshot = connection.token ? await syncRequest('/state') : {customers, revision:0};
  const plan = Billing.importDaily(snapshot.customers, rows, new Date().toISOString());
  pendingImport = {rows, filename, revision:snapshot.revision, customers:plan.customers, token:connection.token, localBase:customers};
  const stats = plan.stats;
  byId('import-preview-text').textContent = filename + ' · ' + rows.length + ' pelanggan. '
    + stats.newCycles + ' siklus baru, ' + stats.updated + ' diperbarui, '
    + stats.paid + ' ditandai sudah bayar, ' + stats.excluded + ' perangkat sudah diambil, '
    + (stats.fasum || 0) + ' FASUM tidak ditagih, '
    + stats.reopened + ' muncul kembali sebagai belum bayar.';
  byId('import-complete').checked = false;
  byId('import-complete').disabled = false;
  byId('confirm-import').disabled = true;
  byId('import-preview').showModal();
}
byId('import-complete').addEventListener('change', event => {
  byId('confirm-import').disabled = !event.target.checked;
});
byId('cancel-import').addEventListener('click', () => { if (!importing) { pendingImport = null; byId('import-preview').close(); } });
byId('import-preview').addEventListener('cancel', event => { if (importing) event.preventDefault(); else pendingImport = null; });
byId('confirm-import').addEventListener('click', async () => {
  if (importing || !pendingImport || !byId('import-complete').checked) return;
  importing = true;
  const button = byId('confirm-import');
  button.disabled = true;
  button.textContent = 'Menyimpan impor…';
  button.setAttribute('aria-busy','true');
  byId('cancel-import').disabled = true;
  byId('import-complete').disabled = true;
  try {
    if (connection.token !== pendingImport.token || (!connection.token && customers !== pendingImport.localBase)) throw new Error('Koneksi atau data lokal berubah. Tinjau ulang impor.');
    if (connection.token) {
      if (syncing || connection.pending.length) throw new Error('Data berubah. Tutup preview dan impor ulang setelah sinkronisasi.');
      const data = await syncRequest('/billing-import', {method:'PATCH',payload:{rows:pendingImport.rows,filename:pendingImport.filename,revision:pendingImport.revision}});
      if (connection.token !== pendingImport.token) throw new Error('Koneksi berubah. Periksa status impor sebelum mencoba kembali.');
      applyTeamState(data, connection);
      revisionSeen = data.revision;
      showSync('Tersinkron dengan tim');
    } else if (!persist(pendingImport.customers, 'Impor harian tersimpan di browser.')) throw new Error('Impor tidak dapat disimpan.');
    pendingImport = null;
    byId('import-preview').close();
    search.value = '';
    filter.value = '';
    workTab = 'all';
    byId('payment-filter').value = 'active';
    page = 0;
    render();
    showView('customers');
    notify('Impor harian selesai. Riwayat pada siklus yang sama tetap tersimpan.');
  } catch (error) {
    notify(error.message);
    byId('import-preview-text').textContent += ' Gagal: ' + error.message + ' Tutup dan tinjau ulang impor.';
    pendingImport = null;
    byId('import-complete').checked = false;
  } finally {
    importing = false;
    button.textContent = 'Simpan impor';
    button.removeAttribute('aria-busy');
    byId('cancel-import').disabled = false;
    byId('import-complete').disabled = !pendingImport;
    button.disabled = !pendingImport || !byId('import-complete').checked;
  }
});

function openDetail(id) {
  detailId = id;
  byId('detail-content').replaceChildren();
  if (!renderDetail()) return;
  byId('customer-detail').showModal();
}
function renderDetail() {
  const customer = customers.find(row => row.id === detailId);
  if (!customer) return false;
  byId('detail-name').textContent = customer.name || 'Tanpa nama';
  const dateTime = value => value && Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleString('id-ID', {dateStyle:'medium',timeStyle:'short'}) : '—';
  const sections = [
    ['Identitas pelanggan', [
      ['ID pelanggan', customer.customerId],
      ['Nomor WhatsApp', customer.phone],
      ['Alamat lengkap', customer.address],
      ['Wilayah', customer.area],
      ['Status pelanggan', customerDisplayStatus(customer).label],
      ['Jenis billing', customer.billingType]
    ]],
    ['Siklus dan pembayaran', [
      ['Billing ke-', customer.billingCycle],
      ['Status pembayaran', Billing.isFasum(customer) ? 'FASUM — tidak ditagih' : customer.paymentStatus],
      ['Internet mulai', customer.internetStart],
      ['Internet berakhir', customer.internetEnd],
      ['Tanggal isolir', customer.isolationDate],
      ['Lama isolir', customer.isolationDays ? customer.isolationDays + ' hari' : '—'],
      ['Terakhir tercantum di impor', dateTime(customer.lastSeen)],
      ['Ditandai sudah bayar', dateTime(customer.paidAt)],
      ['Alasan penutupan', customer.closeReason]
    ]],
    ['Tindak lanjut', [
      ['Hasil follow-up', outcomeLabel(customer.status)],
      ['Petugas', customer.officer],
      ['Catatan terakhir', customer.note],
      ['Jadwal berikutnya', customer.reminder],
      ['Terakhir diperbarui', dateTime(customer.updated)],
      ['Sedang ditangani', Date.parse(customer.handlingUntil) > Date.now() ? customer.handlingOfficer : '—']
    ]]
  ];
  const previousOpen = new Map([...byId('detail-content').querySelectorAll('details[data-section]')].map(section => [section.dataset.section,section.open]));
  const nodes = sections.map(([heading, fields]) => {
    const section = document.createElement('details');
    section.dataset.section = heading;
    section.open = previousOpen.has(heading) ? previousOpen.get(heading) : heading === 'Tindak lanjut';
    section.className = 'detail-section';
    const title = document.createElement('summary');
    title.textContent = heading;
    const list = document.createElement('dl');
    for (const [label, value] of fields) {
      const group = document.createElement('div');
      const term = document.createElement('dt');
      term.textContent = label;
      const content = document.createElement('dd');
      content.textContent = value || '—';
      group.append(term, content);
      list.append(group);
    }
    section.append(title, list);
    return section;
  });
  byId('detail-content').replaceChildren(...nodes);
  byId('detail-result').disabled = !actionable(customer);
  return true;
}
byId('close-detail').addEventListener('click', () => byId('customer-detail').close());
byId('detail-history').addEventListener('click', () => {
  byId('customer-detail').close();
  openHistory(detailId);
});
byId('detail-result').addEventListener('click', () => {
  byId('customer-detail').close();
  openResult(detailId);
});

function customerDisplayStatus(customer) {
  const status = Billing.customerStatus(customer);
  if (status === 'AKTIF KEMBALI') return {label:'Aktif kembali',tone:'active'};
  if (status === 'FASUM') return {label:'Fasum',tone:'fasum'};
  if (customer.customerStatus === 'PERANGKAT SIAP DIAMBIL') return {label:'Dismantle',tone:'dismantle'};
  if (customer.customerStatus === 'PERANGKAT SUDAH DIAMBIL') return {label:'Perangkat sudah diambil',tone:'collected'};
  if (customer.customerStatus === 'ISOLIR') return {label:'Isolir',tone:'isolir'};
  return {label:customer.customerStatus || 'Arsip pemasangan',tone:'archive'};
}

function matchesExtraFilters(customer) {
  if (byId('payment-filter').value !== 'cumulative' && officerFilter && customer.officer !== officerFilter) return false;
  if (customerStatusFilter === 'FASUM') return Billing.isFasum(customer);
  return !customerStatusFilter || Billing.customerStatus(customer) === customerStatusFilter;
}
function filterCount() {
  return [byId('payment-filter').value !== 'active', Boolean(filter.value), workTab !== 'all',
    ownerTab === 'mine' || Boolean(officerFilter), Boolean(customerStatusFilter)].filter(Boolean).length;
}
function renderFilterIndicator() {
  const count = filterCount();
  byId('filter-count').hidden = !count;
  byId('filter-count').textContent = count;
  const hasQuery = Boolean(search.value.trim());
  byId('filter-indicator').hidden = !count && !hasQuery;
  byId('filter-description').textContent = byId('payment-filter').value === 'cumulative'
    ? 'Kumulatif · semua periode' + (filter.value ? ' · ' + outcomeLabel(filter.value) : '') + (officerFilter ? ' · ' + officerFilter : ownerTab === 'mine' ? ' · ' + (activeOfficer || 'Pelanggan saya') : '')
    : count ? count + ' filter aktif' : 'Pencarian aktif';
}
byId('open-filter').addEventListener('click', () => {
  byId('draft-payment').replaceChildren(...Array.from(byId('payment-filter').options).map(option => new Option(option.text,option.value)));
  // Available outcome labels depend on whether this is the historical report or the current queue.
  const recordedOfficers = FollowupActivity.activity(customers, officers).ranking.map(item => item.name);
  byId('draft-officer').replaceChildren(new Option('Semua petugas',''),new Option('Pelanggan saya','mine'),...recordedOfficers.map(name => new Option(name,name)));
  byId('draft-payment').value = byId('payment-filter').value;
  fillDraftStatuses(filter.value);
  byId('draft-officer').value = ownerTab === 'mine' ? 'mine' : officerFilter;
  byId('draft-customer-status').value = customerStatusFilter;
  byId('draft-work').value = workTab;
  byId('filter-dialog').showModal();
});
function fillDraftStatuses(value = '') {
  const cumulative = byId('draft-payment').value === 'cumulative';
  const available = Array.from(filter.options).filter(option => cumulative
    ? !option.value || FollowupActivity.historicalStatuses.includes(option.value)
    : option.value !== FollowupActivity.activeAgain);
  byId('draft-status').replaceChildren(...available.map(option => new Option(option.text,option.value)));
  byId('draft-status').value = available.some(option => option.value === value) ? value : '';
}
byId('draft-payment').addEventListener('change', () => fillDraftStatuses(byId('draft-status').value));
byId('close-filter').addEventListener('click', () => byId('filter-dialog').close());
byId('reset-draft').addEventListener('click', () => {
  byId('draft-payment').value = 'active';
  fillDraftStatuses();
  byId('draft-officer').value = '';
  byId('draft-customer-status').value = '';
  byId('draft-work').value = 'all';
});
byId('filter-form').addEventListener('submit', event => {
  event.preventDefault();
  byId('payment-filter').value = byId('draft-payment').value;
  filter.value = byId('draft-status').value;
  const selectedOfficer = byId('draft-officer').value;
  ownerTab = selectedOfficer === 'mine' ? 'mine' : 'all';
  officerFilter = selectedOfficer === 'mine' ? '' : selectedOfficer;
  customerStatusFilter = byId('draft-customer-status').value;
  // Match the payment scope to the selected customer status outside the cumulative report.
  if (byId('payment-filter').value !== 'cumulative') {
    if (customerStatusFilter === 'AKTIF KEMBALI') byId('payment-filter').value = 'paid';
    if (customerStatusFilter === 'FASUM') byId('payment-filter').value = 'fasum';
    if (customerStatusFilter === 'PERANGKAT SUDAH DIAMBIL') byId('payment-filter').value = 'excluded';
  }
  workTab = byId('draft-work').value;
  page = 0;
  byId('filter-dialog').close();
  render();
});
function renderRace(historical) {
  const period = byId('race-period').value;
  let data = historical;
  if (period !== 'all' || !data?.ranking) {
    const now = new Date();
    const cached = reportData(now);
    if (period === 'all') data = cached.historical;
    else {
      if (!cached.periodReports.has(period)) {
        cached.periodReports.set(period, FollowupActivity.activity(customers, cached.names, period, now));
      }
      data = cached.periodReports.get(period);
    }
  }
  byId('activity-total').textContent = data.total;
  const leader = data.ranking[0]?.count || 1;
  const nodes = data.ranking.map((item,index) => {
    const lane = document.createElement('article');
    lane.className = 'race-lane';
    lane.dataset.lane = index % 3;
    const rank = document.createElement('span');
    rank.className = 'race-rank';
    rank.textContent = item.rank || '—';
    const body = document.createElement('div');
    body.className = 'race-body';
    const heading = document.createElement('div');
    heading.className = 'race-heading';
    const name = document.createElement('strong');
    name.textContent = item.name;
    const count = document.createElement('span');
    count.textContent = item.count + ' pelanggan';
    heading.append(name,count);
    const track = document.createElement('div');
    track.className = 'race-track';
    track.setAttribute('role','progressbar');
    track.setAttribute('aria-label','Aktivitas ' + item.name);
    track.setAttribute('aria-valuemin','0');
    track.setAttribute('aria-valuemax',String(leader));
    track.setAttribute('aria-valuenow',String(item.count));
    const fill = document.createElement('div');
    fill.className = 'race-fill';
    fill.style.width = item.count / leader * 100 + '%';
    const marker = document.createElement('span');
    marker.className = 'race-marker';
    marker.textContent = item.name.split(/\s+/).filter(Boolean).slice(0,2).map(word => Array.from(word)[0]).join('');
    marker.style.left = item.count / leader * 100 + '%';
    track.append(fill,marker);
    body.append(heading,track);
    lane.append(rank,body);
    return lane;
  });
  byId('race-list').replaceChildren(...nodes);
}
byId('race-period').addEventListener('change', renderRace);
byId('export-activity').addEventListener('click', () => {
  const period = byId('race-period').value;
  const data = FollowupActivity.activity(customers, collectOfficers(officers, customers), period);
  const url = URL.createObjectURL(new Blob([FollowupActivity.csvActivity(data)], {type:'text/csv;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'aktivitas-followup-' + period + '-' + todayKey() + '.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});
byId('open-officer-summary').addEventListener('click', () => {
  renderOfficerSummary();
  byId('officer-report-dialog').showModal();
});
byId('close-officer-summary').addEventListener('click', () => byId('officer-report-dialog').close());
