import '../_shared/billing.js';
const origin = 'https://blueconnectin.github.io';
const limits = {id: 2048, name: 240, phone: 120, area: 600, address: 1600, note: 2000,
  reminder: 10, updated: 40, officer: 80, status: 100, history: 180000, handlingOfficer: 80, handlingUntil: 40, customerId: 1600, billingCycle: 8, customerStatus: 80, paymentStatus: 40, closeReason: 1600, lastSeen: 40, paidAt: 40, internetStart: 40, internetEnd: 40, isolationDate: 40, isolationDays: 40, billingType: 80};
const statuses = new Set([
  'Belum di-follow up', 'Sudah dihubungi, belum ada jawaban', 'Bersedia pasang',
  'Tidak bersedia', 'Masih mikir-mikir', 'Sudah dipasang Starlite', ...globalThis.Billing.statuses
]);

function respond(data, status = 200) {
  return new Response(data === null ? null : JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'X-Followup-Key, Content-Type',
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Origin'
    }
  });
}

function randomHex(bytes) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), b => b.toString(16).padStart(2, '0')).join('');
}

async function digest(text) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
    b => b.toString(16).padStart(2, '0')).join('');
}

async function isAdmin(key, secret) {
  if (!secret || key.length !== secret.length) return false;
  const left = await digest(key);
  const right = await digest(secret);
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}

async function body(request, maxLength = 4096) {
  if (Number(request.headers.get('content-length')) > maxLength) throw new Error('invalid');
  const raw = await request.text();
  if (raw.length > maxLength) throw new Error('invalid');
  return JSON.parse(raw);
}

function storage(url, serviceKey) {
  return async function query(table, filters, method = 'GET', payload) {
    const endpoint = new URL('/rest/v1/' + table, url);
    endpoint.search = new URLSearchParams(filters).toString();
    const result = await fetch(endpoint, {
      method,
      headers: {
        apikey: serviceKey,
        Authorization: 'Bearer ' + serviceKey,
        ...(payload ? {'Content-Type': 'application/json'} : {}),
        ...(method === 'GET' ? {} : {Prefer: 'return=representation'})
      },
      body: payload ? JSON.stringify(payload) : undefined
    });
    if (result.status === 409 && table === 'followup_state' && method === 'POST') return [];
    if (!result.ok) throw new Error('database');
    return result.status === 204 ? [] : await result.json();
  };
}

async function pair(request, query) {
  const {code} = await body(request);
  if (typeof code !== 'string' || !/^[a-f0-9]{32}$/.test(code)) return respond({error:'Kode tidak valid.'}, 400);
  const token = randomHex(32);
  const now = Date.now();
  const rows = await query('followup_devices', {
    code_hash: 'eq.' + await digest(code), expires:'gt.' + now, token_hash:'is.null', select:'id'
  }, 'PATCH', {token_hash: await digest(token), linked: now});
  return rows.length ? respond({token}) : respond({error:'Kode sudah dipakai, kedaluwarsa, atau tidak valid.'}, 401);
}

async function devices(request, query, path) {
  if (path === '/devices' && request.method === 'GET') {
    const rows = await query('followup_devices', {select:'id,label,expires,linked',order:'expires.desc'});
    return respond({devices: rows});
  }
  if (path === '/devices' && request.method === 'POST') {
    const {label, shared} = await body(request);
    if (typeof label !== 'string' || !label.trim() || label.length > 80 ||
      (shared !== undefined && typeof shared !== 'boolean')) return respond({error:'Nama akses tidak valid.'}, 400);
    const code = randomHex(16);
    const token = shared ? randomHex(32) : null;
    const now = Date.now();
    const expires = now + 86400000;
    await query('followup_devices', {select:'id'}, 'POST', {
      id: crypto.randomUUID(), label:label.trim(), code_hash: await digest(code), expires,
      token_hash: token ? await digest(token) : null, linked: token ? now : null
    });
    return respond(token ? {token} : {code, expires}, 201);
  }
  if (request.method === 'DELETE' && /^\/devices\/[a-f\d-]{36}$/.test(path)) {
    await query('followup_devices', {id:'eq.' + path.slice(9), select:'id'}, 'DELETE');
    return respond(null, 204);
  }
  return respond({error:'Rute tidak tersedia.'}, 404);
}

function cleanRecord(input) {
  if (!input || Array.isArray(input) || typeof input !== 'object') throw new Error('invalid');
  const row = {};
  for (const [key, limit] of Object.entries(limits)) {
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > limit) throw new Error('invalid');
    row[key] = value;
  }
  if (!row.id) throw new Error('invalid');
  return row;
}

function mergeState(current, changes, officers, dailyImport = false) {
  const records = new Map(current.customers.map(record => [record.id, record]));
  for (const change of changes) {
    const patch = cleanRecord(change);
    const previous = records.get(patch.id);
    if (patch.history !== undefined) {
      let incoming, existing;
      try {
        incoming = JSON.parse(patch.history);
        existing = JSON.parse(previous?.history || '[]');
      } catch { throw new Error('invalid'); }
      if (!Array.isArray(incoming) || incoming.length > 500 ||
        incoming.some(event => !event || typeof event.id !== 'string' || event.id.length > 80 ||
          typeof event.at !== 'string' || !Number.isFinite(Date.parse(event.at)) ||
          typeof event.officer !== 'string' || event.officer.length > 80 ||
          !statuses.has(event.status) || typeof event.note !== 'string' || event.note.length > 2000 ||
          typeof event.reminder !== 'string' || event.reminder.length > 10)) throw new Error('invalid');
      const events = new Map([...existing, ...incoming].map(event => [event.id, event]));
      patch.history = JSON.stringify([...events.values()].sort((a,b) => a.at.localeCompare(b.at)));
    }
    const record = {...previous, ...patch};
    if (['name','phone','area','note','reminder','updated'].some(key => typeof record[key] !== 'string') ||
      !statuses.has(record.status) ||
      (record.updated && !Number.isFinite(Date.parse(record.updated))) ||
      (record.reminder && !/^\d{4}-\d{2}-\d{2}$/.test(record.reminder))) throw new Error('invalid');
    if (record.customerId && (!/^\d+$/.test(record.billingCycle) ||
        !['ISOLIR','PERANGKAT SIAP DIAMBIL','PERANGKAT SUDAH DIAMBIL'].includes(record.customerStatus) ||
        !globalThis.Billing.payments.includes(record.paymentStatus))) throw new Error('invalid');
    if (globalThis.Billing.isEligible(record)) {
      // Ignore manual payment patches from older clients. Only a daily import confirms payment.
      if (!dailyImport && previous) record.paymentStatus = previous.paymentStatus;
      record.paymentStatus = globalThis.Billing.automaticPayment(record);
    }
    records.set(record.id, record);
  }
  return {customers:[...records.values()], officers:[...new Set([...current.officers, ...officers])]};
}

async function teamState(request, query, dailyImport = false) {
  const [row] = await query('followup_state', {id:'eq.1',select:'revision,data'});
  const stored = row?.data ?? {customers:[], officers:[]};
  const current = {...stored, customers:stored.customers.map(globalThis.Billing.normalizePayment)};
  if (request.method === 'GET') return respond({revision:row?.revision ?? 0, ...current});
  if (request.method !== 'PATCH') return respond({error:'Metode tidak tersedia.'}, 405);

  const payload = await body(request, 8000000);
  const {revision} = payload;
  let {changes, officers} = payload;
  let importStats;
  if (dailyImport) {
    if (!Number.isSafeInteger(revision) || revision !== (row?.revision ?? 0)) return respond({error:'Data tim berubah. Tinjau ulang preview impor.'}, 409);
    try {
      const result = globalThis.Billing.importDaily(current.customers, payload.rows, new Date().toISOString());
      changes = result.customers;
      officers = [];
      importStats = result.stats;
    } catch (error) { return respond({error:error.message},400); }
  }
  if (!Number.isSafeInteger(revision) || revision < 0 || !Array.isArray(changes) || changes.length > 15000 ||
    !Array.isArray(officers) || officers.length > 500 || officers.some(name => typeof name !== 'string' || !name || name.length > 80)) {
    return respond({error:'Perubahan tidak valid.'}, 400);
  }
  if ((row?.revision ?? 0) !== revision) return respond({error:'Data tim sudah berubah.'}, 409);
  const merged = mergeState(current, changes, officers, dailyImport);
  if (dailyImport) merged.lastImport = {at:new Date().toISOString(), filename:String(payload.filename || '').slice(0,240), ...importStats};
  else if (current.lastImport) merged.lastImport = current.lastImport;
  if (new TextEncoder().encode(JSON.stringify(merged)).length > 8000000) return respond({error:'Ukuran data tim melebihi kapasitas.'}, 413);
  const next = row
    ? await query('followup_state', {id:'eq.1', revision:'eq.' + revision, select:'revision'}, 'PATCH', {revision:revision + 1, data:merged})
    : await query('followup_state', {select:'revision'}, 'POST', {id:1, revision:1, data:merged});
  return next.length ? respond({revision:revision + 1, ...merged}) : respond({error:'Data tim sudah berubah.'}, 409);
}

export async function handle(request, projectUrl, serviceKey, adminKey) {
  const path = new URL(request.url).pathname.replace(/^\/(?:functions\/v1\/)?followup-sync(?=\/|$)/, '');
  const requestOrigin = request.headers.get('origin');
  if (requestOrigin && requestOrigin !== origin) return respond({error:'Asal permintaan tidak diizinkan.'}, 403);
  if (request.method === 'OPTIONS') return respond(null, 204);
  const key = request.headers.get('x-followup-key') ?? '';
  try {
    const query = storage(projectUrl, serviceKey);
    if (path === '/health' && request.method === 'GET') {
      await query('followup_state', {select:'id',limit:'1'});
      return respond({ok:true, reportedPaidFollowup:true});
    }
    if (path === '/pair' && request.method === 'POST') return await pair(request, query);
    if (path === '/devices' || path.startsWith('/devices/')) {
      if (!await isAdmin(key, adminKey)) return respond({error:'Kunci pengelola tidak valid.'}, 401);
      return await devices(request, query, path);
    }
    if (path !== '/state' && path !== '/billing-import') return respond({error:'Rute tidak tersedia.'}, 404);
    if (!/^[a-f0-9]{64}$/.test(key)) return respond({error:'Akses perangkat tidak berlaku.'}, 401);
    const rows = await query('followup_devices', {token_hash:'eq.' + await digest(key),select:'id',limit:'1'});
    if (!rows.length) return respond({error:'Akses perangkat tidak berlaku.'}, 401);
    return await teamState(request, query, path === '/billing-import');
  } catch (error) {
    return failure(error);
  }
}

if (typeof Deno !== 'undefined') {
  Deno.serve(request => handle(
    request,
    Deno.env.get('SUPABASE_URL'),
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    Deno.env.get('FOLLOWUP_ADMIN_KEY')
  ));
}

function failure(error) {
  if (error instanceof SyntaxError || error.message === 'invalid') return respond({error:'Format data tidak valid.'}, 400);
  return respond({error:'Penyimpanan tim sedang tidak tersedia.'}, 503);
}
