'use strict';

const statuses = [
  'Belum di-follow up',
  'Sudah dihubungi, belum ada jawaban',
  'Bersedia pasang',
  'Tidak bersedia',
  'Masih mikir-mikir',
  'Sudah dipasang Starlite'
];
const defaultOfficers = [
  'Siti Qodriatul Laela',
  'Atika Ariyanti',
  'Indah Ajeng Lestari'
];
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
let storageAvailable = true;
let noticeTimer;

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
        !statuses.includes(c.status) ||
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
    customers = data.customers;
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

async function readExcel(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.getWorksheet('Data Pelanggan') || workbook.worksheets[0];
  if (!sheet) throw new Error('Berkas Excel tidak berisi lembar data.');
  const rows = [];
  sheet.eachRow(row => {
    rows.push(Array.from({length: row.cellCount}, (_, index) => row.getCell(index + 1).text));
  });
  const [header = [], ...dataRows] = rows;
  const columns = header.map(value => String(value).trim().toLowerCase());
  if (!columns.includes('nama') || !columns.includes('no hp')) {
    throw new Error('Berkas Excel perlu memiliki kolom Nama dan No HP.');
  }

  const occurrences = new Map();
  const imported = [];
  for (const row of dataRows) {
    const get = field => String(row[columns.indexOf(field)] ?? '').trim();
    const name = get('nama');
    const phone = get('no hp');
    if (!name && !phone) continue;
    const area = [get('kelurahan/desa'), get('kecamatan'), get('kab/kota'), get('provinsi')].filter(Boolean).join(', ');
    const key = JSON.stringify([name.toLowerCase(), normalizePhone(phone) || phone, area.toLowerCase()]);
    const occurrence = (occurrences.get(key) || 0) + 1;
    occurrences.set(key, occurrence);
    imported.push({id: JSON.stringify([key, occurrence]), name, phone, area, address: get('alamat'), status: statuses[0], note: '', reminder: '', updated: ''});
  }
  if (!imported.length) throw new Error('Berkas tidak berisi entri pelanggan.');
  return imported;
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
    merged.set(row.id, {...followUp, address, officer: followUp.officer ?? existing.officer ?? row.officer});
  }
  return [...merged.values()];
}

function setStatusFilter(value) {
  filter.value = value;
  page = 0;
  render();
}

function renderSummary(counts) {
  renderOfficerSummary();
  const total = customers.length;
  const followedUp = total - (counts.get(statuses[0]) || 0);
  const percent = total ? Math.round(followedUp / total * 100) : 0;
  byId('progress').value = percent;
  byId('progress-percent').textContent = percent + '%';
  byId('progress-detail').textContent = total
    ? followedUp + ' dari ' + total + ' pelanggan sudah ditindaklanjuti'
    : 'Belum ada data pelanggan.';

  const summary = byId('summary');
  const previousFocus = summary.contains(document.activeElement)
    ? document.activeElement.dataset.filter : undefined;
  const tiles = ['', ...statuses].map((status, index) => {
    const tile = document.createElement('button');
    tile.className = 'tile';
    tile.dataset.tone = index - 1;
    tile.dataset.filter = status;
    tile.setAttribute('aria-pressed', String(filter.value === status));
    const count = document.createElement('strong');
    count.textContent = status ? counts.get(status) || 0 : total;
    const label = document.createElement('span');
    label.textContent = status || 'Total pelanggan';
    tile.append(count, label);
    tile.addEventListener('click', () => {
      workTab = 'all';
      showView('customers');
      setStatusFilter(status);
      jumpToCustomers();
    });
    return tile;
  });
  summary.replaceChildren(...tiles);
  tiles.find(tile => tile.dataset.filter === previousFocus)?.focus({preventScroll: true});
}

function updateStatusChip(card, status) {
  const chip = card.querySelector('.status-chip');
  chip.textContent = status;
  chip.dataset.tone = statuses.indexOf(status);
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
  const dateFormat = new Intl.DateTimeFormat('id-ID', {dateStyle: 'medium', timeStyle: 'short'});
  const parts = [];
  if (customer.reminder) {
    const reminder = new Date(customer.reminder + 'T00:00:00');
    if (Number.isFinite(reminder.valueOf())) parts.push('Follow-up berikutnya ' + reminder.toLocaleDateString('id-ID', {dateStyle:'medium'}));
  }
  if (customer.updated) parts.push('Diperbarui ' + dateFormat.format(new Date(customer.updated)));
  meta.textContent = parts.join(' · ');
  meta.hidden = !parts.length;
}

function makeCard(customer, phoneCounts) {
  const card = byId('card').content.firstElementChild.cloneNode(true);
  const phone = normalizePhone(customer.phone);
  const name = customer.name || 'Tanpa nama';
  card.querySelector('h3').textContent = name;
  updateStatusChip(card, customer.status);
  card.querySelector('.phone').textContent = customer.phone || 'Nomor belum tersedia';
  const address = card.querySelector('.address');
  address.querySelector('span').textContent = customer.address ?? '';
  address.hidden = !customer.address;
  card.querySelector('.area').textContent = customer.area;
  card.querySelector('.duplicate').hidden = (phoneCounts.get(phone) || 0) < 2;
  const chat = card.querySelector('.wa');
  if (phone) {
    const message = 'Halo, saya dari Blue Connect Indonesia. Saya ingin menindaklanjuti informasi pemasangan internet Starlite. Apakah Anda bersedia kami hubungi untuk membahas pemasangannya?';
    chat.href = 'https://wa.me/' + phone + '?text=' + encodeURIComponent(message);
  } else {
    chat.textContent = 'Nomor perlu diperiksa';
    chat.removeAttribute('target');
  }

  const handling = card.querySelector('.handling');
  if (customer.handlingOfficer && Date.parse(customer.handlingUntil) > Date.now()) {
    handling.hidden = false;
    handling.textContent = 'Sedang ditangani ' + customer.handlingOfficer;
  }
  chat.addEventListener('click', event => {
    if (!chat.href) return;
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
  card.querySelector('.assigned').textContent = 'Petugas: ' + (customer.officer || 'Belum ditetapkan');
  card.querySelector('.edit-result').addEventListener('click', () => openResult(customer.id));
  updateCardMeta(card, customer);
  return card;
}

function countStatuses() {
  const counts = new Map();
  for (const c of customers) counts.set(c.status, (counts.get(c.status) || 0) + 1);
  return counts;
}

function render() {
  const query = search.value.trim().toLowerCase();
  const selected = filter.value;
  const phoneCounts = new Map();
  for (const c of customers) {
    const phone = normalizePhone(c.phone);
    if (phone) phoneCounts.set(phone, (phoneCounts.get(phone) || 0) + 1);
  }
  const assigned = customers.filter(c => ownerTab !== 'mine' || Boolean(activeOfficer && c.officer === activeOfficer));
  byId('stat-assigned').textContent = assigned.length;
  byId('stat-followup').textContent = assigned.filter(c => ![statuses[3], statuses[5]].includes(c.status)).length;
  const visible = customers.filter(c =>
    (ownerTab !== 'mine' || Boolean(activeOfficer && c.officer === activeOfficer)) && matchesWork(c) && (!selected || c.status === selected) &&
    [c.name, c.phone, c.address ?? '', c.area, normalizePhone(c.phone)].some(value => value.toLowerCase().includes(query))
  );
  byId('address-hint').hidden = !customers.some(c => c.address === undefined);
  renderSummary(countStatuses());
  byId('stat-pending').textContent = customers.filter(c => c.status === statuses[0]).length;
  byId('stat-today').textContent = customers.filter(dueToday).length;
  byId('stat-installed').textContent = customers.filter(c => c.status === statuses[5]).length;
  document.querySelectorAll('[data-work]').forEach(button => button.setAttribute('aria-pressed', button.dataset.work === workTab));
  document.querySelectorAll('[data-owner]').forEach(button => button.setAttribute('aria-pressed', button.dataset.owner === ownerTab));
  const pages = Math.max(1, Math.ceil(visible.length / pageSize));
  page = Math.min(page, pages - 1);
  byId('count').textContent = visible.length + ' dari ' + customers.length + ' pelanggan';
  byId('clear-filters').hidden = !selected && !search.value && workTab === 'all' && ownerTab === 'all';
  const list = byId('list');
  list.replaceChildren(...visible.slice(page * pageSize, (page + 1) * pageSize).map(c => makeCard(c, phoneCounts)));
  if (!visible.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = customers.length ? 'Tidak ada pelanggan yang cocok.' : 'Impor Excel pelanggan untuk mulai follow-up.';
    list.append(empty);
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

filter.replaceChildren(new Option('Semua status', ''), ...statuses.map(value => new Option(value, value)));
filter.addEventListener('change', () => setStatusFilter(filter.value));
search.addEventListener('input', () => { page = 0; render(); });
byId('clear-filters').addEventListener('click', () => {
  search.value = '';
  workTab = 'all';
  ownerTab = 'all';
  setStatusFilter('');
  search.focus();
});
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
  try {
    const fromBackup = file.name.toLowerCase().endsWith('.json');
    const data = fromBackup
      ? validateBackup(JSON.parse(await file.text()))
      : {customers: await readExcel(await file.arrayBuffer())};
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
  const date = new Date();
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}
function dueToday(customer) {
  return Boolean(customer.reminder && customer.reminder <= todayKey() &&
    ![statuses[3], statuses[5]].includes(customer.status));
}
function matchesWork(customer) {
  if (workTab === 'today') return dueToday(customer);
  return workTab !== 'pending' || ![statuses[3], statuses[5]].includes(customer.status);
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
document.querySelectorAll('[data-quick]').forEach(button => button.addEventListener('click', () => {
  showView('customers');
  workTab = button.dataset.quick === 'today' ? 'today' : 'all';
  setStatusFilter(button.dataset.quick === 'installed' ? statuses[5] : button.dataset.quick === 'pending' ? statuses[0] : '');
  jumpToCustomers();
}));
function openResult(id) {
  const customer = customers.find(c => c.id === id);
  if (!customer) return;
  editingId = id;
  byId('result-name').textContent = customer.name;
  const choices = statuses.map((status, index) => {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'result-status';
    radio.value = status;
    radio.required = true;
    radio.checked = status === customer.status;
    label.dataset.tone = index;
    label.append(radio, status);
    return label;
  });
  byId('result-statuses').replaceChildren(...choices);
  fillOfficerPicker(byId('result-officer'), customer.officer || activeOfficer, 'Belum ditetapkan');
  byId('result-note').value = customer.note;
  byId('result-date').value = customer.reminder;
  byId('result-dialog').showModal();
}
byId('close-result').addEventListener('click', () => byId('result-dialog').close());
byId('result-form').addEventListener('submit', event => {
  event.preventDefault();
  const customer = customers.find(c => c.id === editingId);
  if (!customer) return;
  const update = {
    handlingOfficer: '',
    handlingUntil: '',
    status: byId('result-form').elements['result-status'].value,
    officer: byId('result-officer').value,
    note: byId('result-note').value,
    reminder: byId('result-date').value
  };
  const eventEntry = {id: crypto.randomUUID(), at: new Date().toISOString(),
    officer: update.officer, status: update.status, note: update.note, reminder: update.reminder};
  const entries = readHistory(customer);
  update.history = JSON.stringify([...entries, eventEntry]);
  if (updateCustomer(customer, update, 'Hasil follow-up tersimpan.')) {
    const y = window.scrollY;
    byId('result-dialog').close();
    render();
    window.scrollTo(0, y);
  }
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
  byId('history-name').textContent = customer.name;
  byId('history-phone').textContent = customer.phone;
  byId('history-current').textContent = customer.status;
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
    status.textContent = entry.status;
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
  page = 0;
  render();
  if (ownerTab === 'mine' && !activeOfficer) notify('Pilih petugas aktif untuk menampilkan pelanggan Anda.');
}));
byId('active-officer').addEventListener('change', () => { page = 0; render(); });

byId('stat-followup').parentElement.addEventListener('click', () => {
  workTab = 'pending';
  page = 0;
  render();
});

function renderOfficerSummary() {
  const names = collectOfficers(officers, customers);
  if (customers.some(customer => !customer.officer)) names.push('');
  const cards = names.map(name => {
    const assigned = customers.filter(customer => (customer.officer || '') === name);
    const counts = statuses.map(status => assigned.filter(customer => customer.status === status).length);
    const followedUp = assigned.length - counts[0];
    const percent = assigned.length ? Math.round(followedUp / assigned.length * 100) : 0;
    const card = document.createElement('article');
    card.className = 'officer-report';
    const title = document.createElement('h3');
    title.textContent = name || 'Belum ditetapkan';
    const caption = document.createElement('p');
    caption.textContent = followedUp + ' dari ' + assigned.length + ' pelanggan ditindaklanjuti · ' + percent + '%';
    const progress = document.createElement('progress');
    progress.max = 100;
    progress.value = percent;
    progress.setAttribute('aria-label', 'Progres ' + (name || 'belum ditetapkan'));
    const metrics = document.createElement('dl');
    const values = [
      ['Ditugaskan', assigned.length],
      ['Sudah ditindaklanjuti', followedUp],
      ['Belum dihubungi', counts[0]],
      ['Belum ada jawaban', counts[1]],
      ['Bersedia pasang', counts[2]],
      ['Tidak bersedia', counts[3]],
      ['Masih mikir-mikir', counts[4]],
      ['Sudah dipasang', counts[5]]
    ];
    for (const [index, [label, value]] of values.entries()) {
      const group = document.createElement('div');
      const term = document.createElement('dt');
      term.textContent = label;
      const amount = document.createElement('dd');
      const ratio = assigned.length ? value / assigned.length * 100 : 0;
      amount.textContent = value + ' · ' + Math.round(ratio) + '%';
      const bar = document.createElement('progress');
      bar.max = assigned.length || 1;
      bar.value = value;
      bar.setAttribute('aria-label', label + ' — ' + (name || 'Belum ditetapkan'));
      group.dataset.tone = index < 2 ? '-1' : String(index - 2);
      if (index === 0) {
        amount.textContent = value + ' pelanggan';
        group.className = 'assigned-total';
        group.append(term, amount);
      } else {
        group.append(term, amount, bar);
      }
      metrics.append(group);
    }
    card.append(title, caption, progress, metrics);
    return card;
  });
  byId('officer-summary').replaceChildren(...cards);
}
