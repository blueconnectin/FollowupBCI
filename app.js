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
  card.querySelector('.initials').textContent = name.trim().split(/\s+/).slice(0, 2)
    .map(word => Array.from(word)[0] || '').join('').toLocaleUpperCase('id-ID');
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

  const officer = card.querySelector('.officer');
  officer.setAttribute('aria-label', 'Petugas follow-up ' + name);
  fillOfficerPicker(officer, customer.officer ?? '', 'Belum ditetapkan');
  officer.addEventListener('change', () => {
    if (!updateCustomer(customer, {officer: officer.value}, 'Petugas pelanggan tersimpan.', officer.value || activeOfficer)) {
      officer.value = customer.officer ?? '';
      return;
    }
    customer = customers.find(c => c.id === customer.id);
    renderActiveOfficer();
    updateCardMeta(card, customer);
  });

  const status = card.querySelector('.status');
  status.setAttribute('aria-label', 'Status follow-up ' + name);
  status.replaceChildren(...statuses.map(value => new Option(value, value)));
  status.value = customer.status;
  status.addEventListener('change', () => {
    if (!updateCustomer(customer, {status: status.value, officer: customer.officer || activeOfficer}, 'Status follow-up tersimpan.')) {
      status.value = customer.status;
      return;
    }
    customer = customers.find(c => c.id === customer.id);
    if (filter.value) render();
    else {
      officer.value = customer.officer;
      updateStatusChip(card, customer.status);
      renderSummary(countStatuses());
      updateCardMeta(card, customer);
    }
  });

  const note = card.querySelector('textarea');
  const reminder = card.querySelector('input[type=date]');
  note.defaultValue = customer.note;
  reminder.defaultValue = customer.reminder;
  card.querySelector('.save').addEventListener('click', () => {
    if (updateCustomer(customer, {note: note.value, reminder: reminder.value}, 'Catatan dan jadwal tersimpan.')) {
      customer = customers.find(c => c.id === customer.id);
      note.defaultValue = customer.note;
      reminder.defaultValue = customer.reminder;
      updateCardMeta(card, customer);
    }
  });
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
  const visible = customers.filter(c =>
    (!selected || c.status === selected) &&
    [c.name, c.phone, c.address ?? '', c.area, normalizePhone(c.phone)].some(value => value.toLowerCase().includes(query))
  );
  byId('address-hint').hidden = !customers.some(c => c.address === undefined);
  renderSummary(countStatuses());
  const pages = Math.max(1, Math.ceil(visible.length / pageSize));
  page = Math.min(page, pages - 1);
  byId('count').textContent = visible.length + ' dari ' + customers.length + ' pelanggan';
  byId('clear-filters').hidden = !selected && !search.value;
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
