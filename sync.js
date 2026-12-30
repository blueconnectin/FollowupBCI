'use strict';

const syncEndpoint = supabaseProjectUrl
  ? new URL('/functions/v1/followup-sync', supabaseProjectUrl).href
  : '';
let connection = {token: '', pending: []};
let syncing = false;
let revisionSeen = -1;

async function syncRequest(path, {key = connection.token, method = 'GET', payload} = {}) {
  if (!syncEndpoint) throw new Error('Sinkronisasi belum dikonfigurasi.');
  const response = await fetch(syncEndpoint + path, {
    method,
    cache: 'no-store',
    headers: {
      ...(key ? {'X-Followup-Key': key} : {}),
      ...(payload ? {'Content-Type': 'application/json'} : {})
    },
    body: payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(12000)
  });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) {
    const error = new Error(data?.error || 'Layanan sinkronisasi tidak tersedia.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function delta(before, after, names) {
  const previous = new Map(before.map(row => [row.id, row]));
  const changes = [];
  for (const row of after) {
    const patch = Object.fromEntries(Object.entries(row).filter(([key, value]) =>
      key !== 'id' && value !== undefined && previous.get(row.id)?.[key] !== value
    ));
    if (Object.keys(patch).length) changes.push({...patch, id: row.id});
  }
  return {changes, officers: names};
}

function queueChanges(next, names) {
  if (!connection.token) return connection;
  const item = delta(customers, next, names.filter(name => !officers.includes(name)));
  if (!item.changes.length && !item.officers.length) return connection;
  return {...connection, pending: [...connection.pending, item]};
}

function writeCache(records, names, active, link) {
  localStorage.setItem(storageKey, JSON.stringify({...savedData(records, names, active), connection: link}));
}

function showSync(message) {
  byId('sync-status').textContent = message === 'Tersinkron dengan tim' ? '✓ Terhubung ke data tim' : message;
  byId('sync-status').classList.toggle('connected', message === 'Tersinkron dengan tim');
  const visibleStatus = document.getElementById('sync-brief');
  if (visibleStatus) {
    const state = message === 'Tersinkron dengan tim' ? 'ready'
      : /dicabut|tidak valid/.test(message) ? 'revoked'
      : /terputus|belum dapat|tidak tersedia|cadangan/.test(message) ? 'offline'
      : /menunggu sinkronisasi|berubah/.test(message) ? 'pending'
      : connection.token ? 'connecting' : 'local';
    visibleStatus.textContent = ({ready:'Tersinkron',revoked:'Akses dicabut',offline:'Periksa koneksi',pending:'Belum tersinkron',connecting:'Menghubungkan…',local:'Mode lokal'})[state];
    visibleStatus.dataset.state = state;
    visibleStatus.title = message;
    if (typeof renderEmptyState === 'function') renderEmptyState();
  }
  byId('pair-form').hidden = Boolean(connection.token);
  byId('unlink').hidden = !connection.token;
}

function applyTeamState(data, link) {
  data = {...data, customers:data.customers.map(Billing.normalizePayment)};
  const names = collectOfficers(data.officers, data.customers);
  const active = names.includes(activeOfficer) ? activeOfficer : '';
  writeCache(data.customers, names, active, link);
  customers = data.customers;
  officers = names;
  activeOfficer = active;
  connection = link;
  renderActiveOfficer();
  render();
}

function editingCustomer() {
  if (document.querySelector('#result-dialog[open], #history-dialog[open], #import-preview[open], #filter-dialog[open]')) return true;
  return document.activeElement?.matches('#list input, #list textarea, #list select') ||
    Array.from(document.querySelectorAll('#list details[open] textarea, #list details[open] input'))
      .some(field => field.value !== field.defaultValue);
}

async function synchronize() {
  if (!connection.token || syncing || document.hidden) return;
  if (editingCustomer() && !connection.pending.length) return;
  const token = connection.token;
  syncing = true;
  try {
    let snapshot = await syncRequest('/state', {key: token});
    if (connection.token !== token) return;
    if (connection.needsMerge) {
      const merged = importRows(customers, true, snapshot.customers);
      const initial = delta(snapshot.customers, merged, officers);
      const link = {...connection, pending: [initial], needsMerge: false};
      writeCache(customers, officers, activeOfficer, link);
      connection = link;
    }
    const pending = connection.pending.slice();
    if (pending.length) {
      const changes = new Map();
      const names = new Set();
      for (const batch of pending) {
        for (const row of batch.changes) changes.set(row.id, {...changes.get(row.id), ...row});
        for (const name of batch.officers) names.add(name);
      }
      snapshot = await syncRequest('/state', {key: token, method: 'PATCH', payload: {
        revision: snapshot.revision, changes: [...changes.values()], officers: [...names]
      }});
    }
    if (connection.token !== token) return;
    const link = {...connection, pending: connection.pending.slice(pending.length)};
    if (link.pending.length || editingCustomer()) {
      writeCache(customers, officers, activeOfficer, link);
      connection = link;
    } else if (snapshot.revision !== revisionSeen) {
      applyTeamState(snapshot, link);
      revisionSeen = snapshot.revision;
    }
    showSync(connection.pending.length ? 'Perubahan menunggu sinkronisasi' : 'Tersinkron dengan tim');
  } catch (error) {
    if (connection.token !== token) return;
    if (error.status === 401) showSync('Akses dicabut. Buka tautan tim terbaru dari pengelola.');
    else if (error.status === 409) showSync('Data tim berubah. Sinkronisasi akan dicoba lagi.');
    else if (error.status === 400 || error.status === 413) showSync(error.message + ' Unduh cadangan untuk menyimpan perubahan lokal.');
    else showSync('Koneksi terputus. Perubahan lokal akan dikirim saat tersambung.');
  } finally {
    syncing = false;
  }
}

async function openTeamLink() {
  const token = new URLSearchParams(location.hash.slice(1)).get('tim');
  if (!token) return;
  if (!/^[a-f0-9]{64}$/.test(token)) {
    showView('settings');
    showSync('Tautan tim tidak valid.');
    return;
  }

  try {
    if (connection.token !== token) {
      await syncRequest('/state', {key:token});
      const link = {token, endpoint:syncEndpoint, pending:[], needsMerge:true};
      writeCache(customers, officers, activeOfficer, link);
      connection = link;
      revisionSeen = -1;
    }
    history.replaceState(null, '', location.pathname + location.search);
    showSync('Menghubungkan ke data tim…');
    await synchronize();
  } catch (error) {
    showView('settings');
    showSync(error.status === 401
      ? 'Tautan tim dicabut. Minta tautan terbaru dari pengelola.'
      : 'Tautan tim belum dapat dibuka. Periksa koneksi lalu muat ulang halaman.');
  }
}

function initSync() {
  if (!syncEndpoint) {
    showSync('Sinkronisasi belum dikonfigurasi');
    byId('pair-form').hidden = true;
    return;
  }
  showSync(connection.token ? 'Menghubungkan ke data tim…' : 'Mode lokal • data tersimpan di browser ini');
  byId('pair-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button');
    const code = byId('pair-code').value.trim().toLowerCase();
    button.disabled = true;
    try {
      const {token} = await syncRequest('/pair', {key: '', method: 'POST', payload: {code}});
      const link = {token, endpoint: syncEndpoint, pending: [], needsMerge: true};
      writeCache(customers, officers, activeOfficer, link);
      connection = link;
      form.reset();
      showSync('Menghubungkan ke data tim…');
      await synchronize();
    } catch (error) {
      showSync(error.message || 'Perangkat belum dapat dihubungkan.');
    } finally {
      button.disabled = false;
    }
  });

  byId('unlink').addEventListener('click', () => {
    if (connection.pending.length && !confirm('Masih ada perubahan lokal yang belum terkirim. Putuskan koneksi?')) return;
    const link = {token: '', pending: []};
    try {
      writeCache(customers, officers, activeOfficer, link);
      connection = link;
      revisionSeen = -1;
      showSync('Mode lokal • data tersimpan di browser ini');
    } catch {
      showSync('Koneksi tidak dapat dihapus dari penyimpanan browser.');
    }
  });

  window.addEventListener('online', synchronize);
  document.addEventListener('visibilitychange', synchronize);
  setInterval(synchronize, 5000);
  if (new URLSearchParams(location.hash.slice(1)).has('tim')) openTeamLink();
  else synchronize();
}
