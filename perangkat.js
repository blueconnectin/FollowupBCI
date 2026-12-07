'use strict';

const control = id => document.getElementById(id);
const adminKey = () => control('admin-key').value.trim();

function deviceMessage(message) {
  control('device-status').textContent = message;
}

async function listDevices() {
  const {devices} = await syncRequest('/devices', {key: adminKey()});
  const children = devices.map(device => {
    const item = document.createElement('li');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Cabut akses';
    remove.addEventListener('click', async () => {
      if (!confirm('Cabut akses ' + device.label + '?')) return;
      remove.disabled = true;
      try {
        await syncRequest('/devices/' + device.id, {key: adminKey(), method: 'DELETE'});
        control('invite').hidden = true;
        control('device-code').textContent = '';
        deviceMessage('Akses perangkat dicabut.');
        await listDevices();
      } catch (error) {
        deviceMessage(error.message);
      } finally {
        remove.disabled = false;
      }
    });
    const status = device.linked ? 'Terhubung' : device.expires > Date.now() ? 'Menunggu pemasangan' : 'Kode kedaluwarsa';
    item.append(device.label + ' · ' + status, remove);
    return item;
  });
  control('devices-list').replaceChildren(...children);
}

control('load-devices').addEventListener('click', async () => {
  if (!control('admin-key').reportValidity()) return;
  try {
    await listDevices();
    deviceMessage('Daftar perangkat dimuat.');
  } catch (error) {
    deviceMessage(error.message);
  }
});

control('device-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  control('invite').hidden = true;
  control('device-code').textContent = '';
  try {
    const label = control('device-label').value.trim();
    const {code} = await syncRequest('/devices', {key: adminKey(), method: 'POST', payload: {label}});
    control('device-code').textContent = code;
    control('invite').hidden = false;
    control('device-label').value = '';
    deviceMessage('Kode siap dipakai.');
    await listDevices();
  } catch (error) {
    deviceMessage(error.message);
  } finally {
    button.disabled = false;
  }
});

control('copy-code').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(control('device-code').textContent);
    deviceMessage('Kode disalin.');
  } catch {
    deviceMessage('Pilih dan salin kode yang terlihat.');
  }
});
