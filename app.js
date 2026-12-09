'use strict';

/* Vinted Business 2.0 — local-first, autosave, Supabase realtime, indexed attachments. */
const STORAGE_KEY = 'vinted_business_v2';
const CLOUD_KEY = 'vinted_business_cloud_config';
const DB_NAME = 'vinted_business_assets_v2';
const STATUS = {
  to_post: { label: 'À poster', className: 'to_post' },
  for_sale: { label: 'Posté / en vente', className: 'for_sale' },
  to_pack: { label: 'Colis à faire', className: 'to_pack' },
  shipped: { label: 'Colis expédié', className: 'shipped' },
  sold: { label: 'Vendu', className: 'sold' },
  paid: { label: 'Argent reçu', className: 'paid' },
  archived: { label: 'Archivé', className: 'archived' }
};
const STOCK_FLOW = ['to_post', 'for_sale', 'to_pack', 'shipped', 'sold', 'paid'];
const ORDER_FLOW = ['to_pack', 'shipped', 'sold', 'paid'];
const COLLECTIONS = ['items', 'sales', 'orders', 'labels', 'expenses'];
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
const clone = value => JSON.parse(JSON.stringify(value));
const isoNow = () => new Date().toISOString();
const money = value => Number(value || 0).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const fresh = () => ({ items: [], sales: [], orders: [], labels: [], expenses: [], team: ['', ''], business: '', settingsUpdatedAt: null, _deleted: [] });

let db = loadLocal();
let modalCallback = null;
let assetDbPromise = null;
let supabaseClient = null;
let cloudChannel = null;
let cloudUser = null;
let cloudConnected = false;
let cloudBusy = false;
let cloudTimer = null;
let backupTimer = null;
let backupBusy = false;
let lastBackupAt = 0;
let pendingPhotoBlob = null;
let photoProcessing = Promise.resolve();
let photoSelectionToken = 0;
let objectUrls = new Map();
let signedUrls = new Map();
let lastSynced = new Map();
let toastTimer = null;

function loadLocal() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem('vbd_v1');
    const parsed = JSON.parse(raw || 'null');
    const result = { ...fresh(), ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    for (const collection of COLLECTIONS) if (!Array.isArray(result[collection])) result[collection] = [];
    if (!Array.isArray(result._deleted)) result._deleted = [];
    if (!Array.isArray(result.team)) result.team = ['', ''];
    for (const item of result.items) item.status = migrateStatus(item.status);
    for (const order of result.orders) order.status = migrateOrderStatus(order.status);
    return result;
  } catch (error) {
    console.warn('Lecture locale impossible, démarrage avec un espace vide.', error);
    return fresh();
  }
}
function migrateStatus(status) {
  return ({ draft: 'to_post', listed: 'for_sale', todo: 'to_pack', ready: 'to_pack', sent: 'shipped', done: 'sold' })[status] || (STATUS[status] ? status : 'to_post');
}
function migrateOrderStatus(status) {
  return ({ todo: 'to_pack', ready: 'to_pack', sent: 'shipped', done: 'sold' })[status] || (ORDER_FLOW.includes(status) ? status : 'to_pack');
}
function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 2600);
}
function member(index) { return db.team[Number(index)]?.trim() || `Membre ${Number(index) + 1}`; }
function setStatus(status) { const item = STATUS[status] || STATUS.to_post; return `<span class="tag ${item.className}">${item.label}</span>`; }
function statusLabel(status) { return (STATUS[status] || STATUS.to_post).label; }
function go(page) {
  $$('.page').forEach(section => section.classList.toggle('active', section.id === page));
  $$('.nav-link[data-page]').forEach(button => button.classList.toggle('active', button.dataset.page === page));
  const headings = { dashboard: 'Vue d’ensemble', stock: 'Stock & articles', sales: 'Ventes', orders: 'Commandes', labels: 'Bordereaux', expenses: 'Achats & dépenses', stats: 'Statistiques', team: 'Équipe', settings: 'Paramètres' };
  $('#heading').textContent = headings[page] || headings.dashboard;
  $('#side').classList.remove('open');
}

/* IndexedDB stores attachments separately from the small synchronised records. */
function openAssetDb() {
  if (assetDbPromise) return assetDbPromise;
  assetDbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('IndexedDB indisponible sur ce navigateur.'));
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains('assets')) database.createObjectStore('assets', { keyPath: 'id' });
      if (!database.objectStoreNames.contains('backups')) database.createObjectStore('backups', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Ouverture du stockage local impossible.'));
  });
  return assetDbPromise;
}
async function idbPut(store, value) {
  const database = await openAssetDb();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, 'readwrite');
    transaction.objectStore(store).put(value);
    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error);
  });
}
async function idbGet(store, id) {
  const database = await openAssetDb();
  return new Promise((resolve, reject) => {
    const request = database.transaction(store, 'readonly').objectStore(store).get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}
async function idbDelete(store, id) {
  const database = await openAssetDb();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, 'readwrite');
    transaction.objectStore(store).delete(id);
    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error);
  });
}
async function idbAll(store) {
  const database = await openAssetDb();
  return new Promise((resolve, reject) => {
    const request = database.transaction(store, 'readonly').objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}
async function idbClear(store) {
  const database = await openAssetDb();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, 'readwrite');
    transaction.objectStore(store).clear();
    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error);
  });
}
function assetKey(collection, id) { return `${collection}:${id}`; }
async function localAssetUrl(key) {
  if (!key) return null;
  if (objectUrls.has(key)) return objectUrls.get(key);
  const record = await idbGet('assets', key);
  if (!record?.blob) return null;
  const url = URL.createObjectURL(record.blob);
  objectUrls.set(key, url);
  return url;
}
async function remoteAssetUrl(path) {
  if (!path || !cloudConnected || !supabaseClient) return null;
  const cached = signedUrls.get(path);
  if (cached && cached.expires > Date.now()) return cached.url;
  const { data, error } = await supabaseClient.storage.from('vbd-assets').createSignedUrl(path, 3600);
  if (error || !data?.signedUrl) return null;
  signedUrls.set(path, { url: data.signedUrl, expires: Date.now() + 3500000 });
  return data.signedUrl;
}
async function hydrateImages(root = document) {
  const images = $$('img[data-local-key],img[data-cloud-path]', root);
  await Promise.all(images.map(async image => {
    const localKey = image.dataset.localKey;
    const path = image.dataset.cloudPath;
    let url = await localAssetUrl(localKey);
    if (!url && path) url = await remoteAssetUrl(path);
    if (url && image.isConnected) image.src = url;
  }));
}
async function migrateLegacyAssets() {
  let changed = false;
  for (const item of db.items) {
    if (item.photoData && !item.photoKey) {
      item.photoKey = assetKey('items', item.id);
      await idbPut('assets', { id: item.photoKey, blob: dataUrlToBlob(item.photoData), name: 'photo.jpg' });
      delete item.photoData;
      changed = true;
    }
  }
  for (const label of db.labels) {
    if (label.data && !label.assetKey) {
      label.assetKey = assetKey('labels', label.id);
      await idbPut('assets', { id: label.assetKey, blob: dataUrlToBlob(label.data), name: label.name, type: 'application/pdf' });
      delete label.data;
      changed = true;
    }
  }
  if (changed) persistLocalOnly();
}
function dataUrlToBlob(dataUrl) {
  const [header, encoded] = String(dataUrl).split(',');
  const mime = header?.match(/data:([^;]+)/)?.[1] || 'application/octet-stream';
  const binary = atob(encoded || '');
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime });
}

function persistLocalOnly() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
    const saved = new Date();
    $('#lastBackup').textContent = `Données enregistrées automatiquement · ${saved.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
    $('#sidebarSyncText').textContent = 'Enregistrement local actif';
    return true;
  } catch (error) {
    console.error('Échec de sauvegarde locale', error);
    toast('Sauvegarde locale impossible : espace navigateur insuffisant.');
    return false;
  }
}
function save(options = {}) {
  const { render: shouldRender = true, sync = true, backup = true } = options;
  const ok = persistLocalOnly();
  if (shouldRender) render();
  if (backup) scheduleAutoBackup();
  if (sync && cloudConnected) scheduleCloudSync();
  return ok;
}
function touch(record) { record.updatedAt = isoNow(); return record; }
function scheduleAutoBackup() {
  clearTimeout(backupTimer);
  backupTimer = setTimeout(() => createAutoBackup().catch(error => console.warn('Sauvegarde automatique', error)), 1100);
}
async function createAutoBackup() {
  if (backupBusy) return;
  backupBusy = true;
  try {
    const payload = clone(db);
    const snapshot = { id: `backup-${Date.now()}`, createdAt: isoNow(), payload };
    await idbPut('backups', snapshot);
    const all = (await idbAll('backups')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const old of all.slice(12)) await idbDelete('backups', old.id);
    lastBackupAt = Date.now();
    $('#lastBackup').textContent = `Dernière copie automatique : ${new Date(snapshot.createdAt).toLocaleString('fr-FR')}`;
    await renderBackups();
  } catch (error) {
    console.error('Sauvegarde automatique échouée', error);
    $('#backupStatus').textContent = 'À vérifier';
    $('#backupStatus').className = 'status-chip';
  } finally { backupBusy = false; }
}
async function renderBackups() {
  const holder = $('#backupList');
  if (!holder) return;
  try {
    const list = (await idbAll('backups')).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);
    holder.innerHTML = list.length ? list.map(backup => `<div class="backup-entry"><span>Copie automatique · ${new Date(backup.createdAt).toLocaleString('fr-FR')}</span><button class="mini-button" onclick="restoreBackup('${backup.id}')">Restaurer</button></div>`).join('') : '<div class="backup-entry">Les copies automatiques apparaîtront ici.</div>';
  } catch { holder.innerHTML = '<div class="backup-entry">Historique local indisponible sur ce navigateur.</div>'; }
}
window.restoreBackup = async id => {
  if (!confirm('Restaurer cette sauvegarde ? Les données actuelles seront remplacées sur cet appareil.')) return;
  const backup = await idbGet('backups', id);
  if (!backup?.payload) return toast('Sauvegarde introuvable.');
  db = { ...fresh(), ...backup.payload };
  persistLocalOnly(); render(); scheduleAutoBackup(); if (cloudConnected) scheduleCloudSync();
  toast('Sauvegarde restaurée.');
};

/* Cloud connection: every collection record is synced independently to reduce write conflicts. */
function readCloudConfig() {
  try { return JSON.parse(localStorage.getItem(CLOUD_KEY) || '{}'); } catch { return {}; }
}
function writeCloudConfig(config) { localStorage.setItem(CLOUD_KEY, JSON.stringify(config)); }
function updateCloudUi(state, message = '') {
  const pill = $('#syncPill');
  const text = $('#syncText');
  const status = $('#cloudStatus');
  pill.className = `sync-pill ${state}`;
  text.textContent = state === 'online' ? 'Synchronisé' : state === 'syncing' ? 'Synchronisation…' : state === 'error' ? 'Erreur de connexion' : 'Mode local';
  status.textContent = state === 'online' ? 'Connectée' : state === 'syncing' ? 'Synchronisation…' : state === 'error' ? 'Erreur' : 'Non connectée';
  status.className = `status-chip ${state === 'online' ? 'positive' : ''}`;
  $('#sidebarSyncText').textContent = state === 'online' ? 'Espace cloud synchronisé' : 'Enregistrement local actif';
  if (message) $('#cloudMessage').textContent = message;
  $('#disconnectCloud').hidden = !cloudConnected;
}
function collectRecords() {
  const records = [];
  for (const collection of COLLECTIONS) {
    for (const record of db[collection]) records.push({ collection, recordId: String(record.id), record });
  }
  records.push({ collection: 'settings', recordId: 'main', record: { id: 'main', business: db.business || '', team: db.team || ['', ''], updatedAt: db.settingsUpdatedAt || '1970-01-01T00:00:00.000Z' } });
  return records;
}
function cloudPayload(collection, record) {
  const value = clone(record);
  delete value.data;
  delete value.photoData;
  delete value.fileData;
  return value;
}
async function uploadRecordAsset(collection, record) {
  if (!supabaseClient) return;
  const key = record.assetKey || record.photoKey;
  if (!key) return;
  const asset = await idbGet('assets', key);
  if (!asset?.blob) return;
  const ext = collection === 'labels' ? 'pdf' : 'jpg';
  const path = `${readCloudConfig().workspaceId}/${collection}/${record.id}.${ext}`;
  const { error } = await supabaseClient.storage.from('vbd-assets').upload(path, asset.blob, { upsert: true, contentType: asset.blob.type || (ext === 'pdf' ? 'application/pdf' : 'image/jpeg'), cacheControl: '3600' });
  if (error) throw error;
  if (collection === 'items') record.photoPath = path;
  if (collection === 'labels') record.storagePath = path;
}
function syncSignature(collection, payload, deletedAt = null) { return JSON.stringify({ collection, payload, deletedAt }); }
function scheduleCloudSync() {
  if (!cloudConnected) return;
  clearTimeout(cloudTimer);
  cloudTimer = setTimeout(() => syncCloud().catch(error => { console.error(error); updateCloudUi('error', `Synchronisation interrompue : ${error.message || 'erreur inconnue'}. Vos données locales restent enregistrées.`); }), 650);
}
async function syncCloud() {
  if (!cloudConnected || !supabaseClient || cloudBusy) return;
  cloudBusy = true;
  updateCloudUi('syncing');
  try {
    const config = readCloudConfig();
    const rows = [];
    for (const entry of collectRecords()) {
      let record = entry.record;
      if (!record.updatedAt || (entry.collection === 'settings' && record.updatedAt === '1970-01-01T00:00:00.000Z')) { record.updatedAt = isoNow(); if (entry.collection === 'settings') db.settingsUpdatedAt = record.updatedAt; }
      if (entry.collection === 'items' && record.photoKey && !record.photoPath) await uploadRecordAsset('items', record);
      if (entry.collection === 'labels' && record.assetKey && !record.storagePath) await uploadRecordAsset('labels', record);
      const payload = cloudPayload(entry.collection, record);
      const signature = syncSignature(entry.collection, payload);
      const key = `${entry.collection}:${entry.recordId}`;
      if (lastSynced.get(key) === signature) continue;
      rows.push({ workspace_id: config.workspaceId, collection: entry.collection, record_id: entry.recordId, payload, updated_at: record.updatedAt, updated_by: cloudUser.id, deleted_at: null });
    }
    for (const deleted of db._deleted || []) {
      const payload = {};
      const signature = syncSignature(deleted.collection, payload, deleted.updatedAt);
      const key = `deleted:${deleted.collection}:${deleted.id}`;
      if (lastSynced.get(key) === signature) continue;
      rows.push({ workspace_id: config.workspaceId, collection: deleted.collection, record_id: String(deleted.id), payload, updated_at: deleted.updatedAt, updated_by: cloudUser.id, deleted_at: deleted.updatedAt });
    }
    for (let index = 0; index < rows.length; index += 100) {
      const batch = rows.slice(index, index + 100);
      const { error } = await supabaseClient.from('vbd_sync_records').upsert(batch, { onConflict: 'workspace_id,collection,record_id' });
      if (error) throw error;
      for (const row of batch) {
        const key = row.deleted_at ? `deleted:${row.collection}:${row.record_id}` : `${row.collection}:${row.record_id}`;
        lastSynced.set(key, syncSignature(row.collection, row.payload, row.deleted_at));
      }
    }
    db._deleted = (db._deleted || []).filter(deleted => !lastSynced.has(`deleted:${deleted.collection}:${deleted.id}`));
    persistLocalOnly();
    updateCloudUi('online', rows.length ? `${rows.length} élément(s) synchronisé(s). Les modifications des autres appareils sont reçues en temps réel.` : 'Toutes les données sont synchronisées. Les changements des autres appareils arrivent en direct.');
    $('#lastBackup').textContent = `Données locales enregistrées · ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
  } catch (error) {
    console.error('Cloud sync error', error);
    updateCloudUi('error', `Synchronisation impossible : ${error.message || 'vérifiez les identifiants, les tables et les règles SQL'}. Les données locales restent intactes.`);
    throw error;
  } finally { cloudBusy = false; }
}
function removeRecord(collection, id) {
  db[collection] = db[collection].filter(record => String(record.id) !== String(id));
  db._deleted = db._deleted || [];
  db._deleted.push({ collection, id: String(id), updatedAt: isoNow() });
}
function applyRemoteRow(row) {
  const collection = row.collection;
  if (collection === 'settings') {
    const localTime = Date.parse(db.settingsUpdatedAt || '1970-01-01T00:00:00.000Z');
    if (Date.parse(row.updated_at) >= localTime) {
      db.business = row.payload?.business || '';
      db.team = row.payload?.team || ['', ''];
      db.settingsUpdatedAt = row.updated_at;
      $('#business').value = db.business;
      $('#m1').value = db.team[0] || '';
      $('#m2').value = db.team[1] || '';
    }
    return;
  }
  if (!COLLECTIONS.includes(collection)) return;
  const index = db[collection].findIndex(record => String(record.id) === String(row.record_id));
  if (row.deleted_at) {
    const localTime = index >= 0 ? Date.parse(db[collection][index].updatedAt || 0) : 0;
    if (index >= 0 && Date.parse(row.updated_at || row.deleted_at) >= localTime) db[collection].splice(index, 1);
    return;
  }
  const remoteTime = Date.parse(row.updated_at || row.payload?.updatedAt || 0);
  const localTime = index >= 0 ? Date.parse(db[collection][index].updatedAt || 0) : 0;
  if (remoteTime >= localTime) {
    const remoteRecord = { ...row.payload, id: row.record_id, updatedAt: row.updated_at };
    if (index >= 0) db[collection][index] = remoteRecord;
    else db[collection].push(remoteRecord);
  }
}
async function refreshCloudSnapshot() {
  if (!cloudConnected || !supabaseClient) return;
  const config = readCloudConfig();
  const { data: rows, error } = await supabaseClient.from('vbd_sync_records').select('*').eq('workspace_id', config.workspaceId);
  if (error) throw error;
  for (const row of rows || []) {
    applyRemoteRow(row);
    const key = row.deleted_at ? `deleted:${row.collection}:${row.record_id}` : `${row.collection}:${row.record_id}`;
    lastSynced.set(key, syncSignature(row.collection, row.payload || {}, row.deleted_at));
  }
  persistLocalOnly();
  scheduleAutoBackup();
  render();
  scheduleCloudSync();
}

async function activateCloudSession(user, config) {
  cloudUser = user;
  updateCloudUi('syncing', 'Vérification de l’espace partagé…');
  const { data: membership, error: memberError } = await supabaseClient.from('vbd_workspace_members').select('workspace_id').eq('workspace_id', config.workspaceId).eq('user_id', cloudUser.id).maybeSingle();
  if (memberError) throw memberError;
  if (!membership) throw new Error('Ce compte ne fait pas partie de cet espace. Ajoutez son identifiant dans vbd_workspace_members via le tableau de bord Supabase.');
  const { data: remoteRows, error: readError } = await supabaseClient.from('vbd_sync_records').select('*').eq('workspace_id', config.workspaceId);
  if (readError) throw readError;
  lastSynced.clear();
  for (const row of remoteRows || []) {
    applyRemoteRow(row);
    const key = row.deleted_at ? `deleted:${row.collection}:${row.record_id}` : `${row.collection}:${row.record_id}`;
    lastSynced.set(key, syncSignature(row.collection, row.payload || {}, row.deleted_at));
  }
  persistLocalOnly(); render();
  cloudConnected = true;
  if (cloudChannel) await supabaseClient.removeChannel(cloudChannel);
  cloudChannel = supabaseClient.channel(`vbd-${config.workspaceId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'vbd_sync_records', filter: `workspace_id=eq.${config.workspaceId}` }, payload => {
      if (payload.new) {
        applyRemoteRow(payload.new);
        const row = payload.new;
        const key = row.deleted_at ? `deleted:${row.collection}:${row.record_id}` : `${row.collection}:${row.record_id}`;
        lastSynced.set(key, syncSignature(row.collection, row.payload || {}, row.deleted_at));
        persistLocalOnly(); scheduleAutoBackup(); render();
      }
    }).subscribe(status => {
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') updateCloudUi('error', 'Le canal temps réel est interrompu. Les données locales restent disponibles ; la synchronisation sera retentée.');
      if (status === 'SUBSCRIBED') { updateCloudUi('online', 'Connecté. Les changements sont diffusés en temps réel entre les appareils membres.'); refreshCloudSnapshot().catch(error => updateCloudUi('error', `Reprise de synchronisation impossible : ${error.message}`)); }
    });
  await syncCloud();
  await migrateLegacyAssets();
  render();
  $('#cloudPassword').value = '';
}
let supabaseSdkPromise = null;
function loadSupabaseSdk() {
  if (window.supabase?.createClient) return Promise.resolve(true);
  if (supabaseSdkPromise) return supabaseSdkPromise;
  supabaseSdkPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
    script.async = true;
    script.onload = () => window.supabase?.createClient ? resolve(true) : reject(new Error('SDK Supabase chargé mais indisponible.'));
    script.onerror = () => reject(new Error('Impossible de charger Supabase. Vérifiez votre connexion Internet ou réessayez.'));
    document.head.appendChild(script);
  }).catch(error => { supabaseSdkPromise = null; throw error; });
  return supabaseSdkPromise;
}

async function connectCloud() {
  const config = readCloudConfig();
  const email = $('#cloudEmail').value.trim();
  const password = $('#cloudPassword').value;
  if (!config.url || !config.anonKey || !config.workspaceId) return toast('Enregistrez d’abord les trois informations du projet Supabase.');
  if (!email || !password) return toast('Saisissez l’e-mail et le mot de passe du compte.');
  try {
    updateCloudUi('syncing', 'Chargement du service de synchronisation…');
    await loadSupabaseSdk();
    updateCloudUi('syncing', 'Connexion au compte et vérification de l’espace partagé…');
    supabaseClient = window.supabase.createClient(config.url, config.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
    const { data: authData, error: authError } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (authError) throw authError;
    await activateCloudSession(authData.user, config);
    toast('Connexion cloud établie.');
  } catch (error) {
    console.error('Cloud connection failed', error);
    try { await supabaseClient?.auth?.signOut(); } catch { /* ignore sign-out cleanup errors */ }
    cloudConnected = false; cloudUser = null;
    updateCloudUi('error', `Connexion impossible : ${error.message || 'vérifiez le paramétrage Supabase'}. Aucune donnée locale n’a été supprimée.`);
    toast('Connexion cloud impossible.');
  }
}
async function resumeCloudSession() {
  const config = readCloudConfig();
  if (!config.url || !config.anonKey || !config.workspaceId) return;
  try { await loadSupabaseSdk(); } catch (error) { updateCloudUi('error', error.message); return; }
  try {
    supabaseClient = window.supabase.createClient(config.url, config.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
    const { data, error } = await supabaseClient.auth.getSession();
    if (error) throw error;
    if (!data.session?.user) return;
    await activateCloudSession(data.session.user, config);
    updateCloudUi('online', 'Session restaurée. Les changements sont synchronisés entre les appareils membres.');
  } catch (error) {
    console.warn('Restauration de session cloud impossible', error);
    cloudConnected = false; cloudUser = null;
    updateCloudUi('error', `Session cloud non restaurée : ${error.message || 'reconnectez-vous'}. Les données locales restent accessibles.`);
  }
}
async function disconnectCloud() {
  try { if (cloudChannel && supabaseClient) await supabaseClient.removeChannel(cloudChannel); if (supabaseClient) await supabaseClient.auth.signOut(); } catch (error) { console.warn(error); }
  cloudChannel = null; cloudUser = null; cloudConnected = false; lastSynced.clear();
  updateCloudUi('local', 'Déconnecté. Les données déjà enregistrées sur cet appareil restent disponibles.');
}

/* Rendering */
function render() {
  const revenue = db.sales.reduce((sum, sale) => sum + Number(sale.price || 0), 0);
  const cost = db.sales.reduce((sum, sale) => sum + Number(sale.cost || 0), 0);
  $('#revenue').textContent = money(revenue);
  $('#profit').textContent = money(revenue - cost);
  $('#available').textContent = db.items.filter(item => ['to_post', 'for_sale'].includes(item.status)).length;
  $('#pending').textContent = db.orders.filter(order => order.status === 'to_pack').length;
  $('#recent').innerHTML = db.sales.length ? db.sales.slice().sort((a, b) => (b.createdAt || b.date || '').localeCompare(a.createdAt || a.date || '')).slice(0, 5).map(sale => `<div class="task-list"><p><span>${esc(sale.title)} · ${esc(sale.date || '')}</span><b>${money(sale.price)}</b></p></div>`).join('') : '<div class="empty-state">Aucune vente pour le moment.</div>';
  $('#todo').innerHTML = [
    ['Articles à poster', db.items.filter(item => item.status === 'to_post').length],
    ['Colis à faire', db.items.filter(item => item.status === 'to_pack').length],
    ['Colis expédiés', db.items.filter(item => item.status === 'shipped').length],
    ['Bordereaux importés', db.labels.length]
  ].map(([label, count]) => `<p><span>${label}</span><b>${count}</b></p>`).join('');
  $('#bars').innerHTML = STOCK_FLOW.map(status => `<p><span>${statusLabel(status)}</span><b>${db.items.filter(item => item.status === status).length}</b></p>`).join('');
  renderStock(); renderSales(); renderOrders(); renderLabels(); renderExpenses(); renderStats();
  hydrateImages();
}
function renderStock() {
  const query = ($('#stockQ')?.value || '').trim().toLowerCase();
  const status = $('#stockF')?.value || 'all';
  const items = db.items.filter(item => (status === 'all' || item.status === status) && `${item.title} ${item.sku} ${item.brand} ${item.size}`.toLowerCase().includes(query));
  $('#stockList').innerHTML = items.length ? items.slice().reverse().map(item => {
    const next = STOCK_FLOW[STOCK_FLOW.indexOf(item.status) + 1];
    const photo = item.photoKey || item.photoPath ? `<img alt="Photo de ${esc(item.title)}" loading="lazy" data-local-key="${esc(item.photoKey || '')}" data-cloud-path="${esc(item.photoPath || '')}">` : '<div class="photo-placeholder">▧</div>';
    return `<article class="product-card"><div class="product-photo">${photo}<span class="product-status">${setStatus(item.status)}</span></div><div class="product-info"><div class="product-title" title="${esc(item.title)}">${esc(item.title)}</div><div class="product-meta">${esc(item.sku || 'Sans référence')} · ${esc(item.brand || 'Marque non renseignée')}<br>${esc(item.size || 'Taille non renseignée')} · ${esc(item.location || 'Emplacement non renseigné')}</div><div class="product-prices"><span>Achat <b>${money(item.cost)}</b></span><span>Prix affiché <b>${money(item.ask)}</b></span></div><div class="product-actions"><button class="mini-button" onclick="editItem('${item.id}')">Modifier</button>${item.status === 'for_sale' ? `<button class="mini-button" onclick="sellItem('${item.id}')">Enregistrer vente</button>` : ''}${next ? `<button class="mini-button" onclick="nextItem('${item.id}')">Étape suivante</button>` : ''}<button class="mini-button" onclick="del('items','${item.id}')">Supprimer</button></div></div></article>`;
  }).join('') : '<div class="empty-list">Aucun article ne correspond à votre recherche.</div>';
}
function renderSales() {
  const query = ($('#salesQ')?.value || '').toLowerCase();
  const sales = db.sales.filter(sale => `${sale.title} ${sale.ref}`.toLowerCase().includes(query));
  $('#salesList').innerHTML = sales.length ? sales.slice().reverse().map(sale => `<div class="record-row"><div class="record-main"><strong>${esc(sale.title)}</strong><div class="record-meta">${esc(sale.date || '')} · ${esc(sale.ref || 'Sans référence')} · ${esc(member(sale.owner))}</div></div><div class="record-meta">Achat ${money(sale.cost)} · Marge ${money(Number(sale.price || 0) - Number(sale.cost || 0))}</div><strong>${money(sale.price)}</strong><button class="mini-button" onclick="del('sales','${sale.id}')">Supprimer</button></div>`).join('') : '<div class="empty-list">Aucune vente enregistrée.</div>';
}
function renderOrders() {
  const query = ($('#ordersQ')?.value || '').toLowerCase();
  const status = $('#ordersF')?.value || 'all';
  const orders = db.orders.filter(order => (status === 'all' || order.status === status) && `${order.title} ${order.ref} ${order.buyer}`.toLowerCase().includes(query));
  $('#ordersList').innerHTML = orders.length ? orders.slice().reverse().map(order => {
    const index = ORDER_FLOW.indexOf(order.status);
    const next = ORDER_FLOW[index + 1];
    return `<div class="record-row"><div class="record-main"><strong>${esc(order.title)}</strong><div class="record-meta">${esc(order.ref || 'Sans référence')} · ${esc(order.buyer || 'Acheteur non renseigné')} · ${esc(member(order.owner))}</div></div>${setStatus(order.status)}<strong>${money(order.price)}</strong><div class="record-actions"><button class="mini-button" onclick="editOrder('${order.id}')">Modifier</button>${next ? `<button class="mini-button" onclick="nextOrder('${order.id}')">Étape suivante</button>` : ''}<button class="mini-button" onclick="del('orders','${order.id}')">Supprimer</button></div></div>`;
  }).join('') : '<div class="empty-list">Aucune commande enregistrée.</div>';
}
function renderLabels() {
  $('#labelsList').innerHTML = db.labels.length ? db.labels.slice().reverse().map(label => `<div class="record-row"><div class="record-thumb file-thumb">PDF</div><div class="record-main"><strong>${esc(label.name)}</strong><div class="record-meta">${esc(label.date || '')} · ${Math.round((label.size || 0) / 1024)} Ko</div></div><span class="status-chip">${label.storagePath ? 'Cloud privé' : 'Local'}</span><div class="record-actions"><button class="mini-button" onclick="openLabel('${label.id}')">Ouvrir / imprimer</button><button class="mini-button" onclick="del('labels','${label.id}')">Supprimer</button></div></div>`).join('') : '<div class="empty-list">Aucun bordereau importé.</div>';
}
function renderExpenses() {
  const total = db.expenses.reduce((sum, expense) => sum + Number(expense.amount || 0), 0);
  const purchases = db.expenses.filter(expense => expense.category === 'purchase').reduce((sum, expense) => sum + Number(expense.amount || 0), 0);
  $('#expenseTotal').textContent = money(total); $('#purchaseTotal').textContent = money(purchases);
  $('#expensesList').innerHTML = db.expenses.length ? db.expenses.slice().reverse().map(expense => `<div class="record-row"><div class="record-main"><strong>${esc(expense.title)}</strong><div class="record-meta">${esc(expense.date || '')} · ${esc(expense.category || 'Autre')} · ${esc(member(expense.owner))}</div></div><strong>${money(expense.amount)}</strong><button class="mini-button" onclick="del('expenses','${expense.id}')">Supprimer</button></div>`).join('') : '<div class="empty-list">Aucune dépense enregistrée.</div>';
}
function renderStats() {
  const revenue = db.sales.reduce((sum, sale) => sum + Number(sale.price || 0), 0);
  const cost = db.sales.reduce((sum, sale) => sum + Number(sale.cost || 0), 0);
  $('#sRevenue').textContent = money(revenue); $('#sCost').textContent = money(cost); $('#sMargin').textContent = money(revenue - cost); $('#average').textContent = money(db.sales.length ? revenue / db.sales.length : 0);
  const months = [];
  for (let ago = 5; ago >= 0; ago--) {
    const date = new Date(); date.setDate(1); date.setMonth(date.getMonth() - ago);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    months.push({ label: date.toLocaleDateString('fr-FR', { month: 'short' }), value: db.sales.filter(sale => (sale.date || '').startsWith(key)).reduce((sum, sale) => sum + Number(sale.price || 0), 0) });
  }
  const maximum = Math.max(1, ...months.map(month => month.value));
  $('#chart').innerHTML = months.map(month => `<div class="barcol"><b>${Math.round(month.value)} €</b><i style="height:${Math.max(2, month.value / maximum * 112)}px"></i>${month.label}</div>`).join('');
  $('#members').innerHTML = [0, 1].map(index => {
    const sales = db.sales.filter(sale => Number(sale.owner) === index);
    return `<div class="task-list"><p><span>${esc(member(index))}</span><b>${sales.length} vente(s) · ${money(sales.reduce((sum, sale) => sum + Number(sale.price || 0), 0))}</b></p></div>`;
  }).join('');
}

/* Modal helpers and forms. */
const field = (label, name, value = '', type = 'text', extra = '') => `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
const selectField = (label, name, options, value) => `<label>${label}<select name="${name}">${options.map(([key, text]) => `<option value="${esc(key)}" ${String(key) === String(value) ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select></label>`;
const textareaField = (label, name, value = '') => `<label class="wide-field">${label}<textarea name="${name}">${esc(value)}</textarea></label>`;
function openModal(title, html, callback) {
  pendingPhotoBlob = null; photoProcessing = Promise.resolve(); photoSelectionToken++; modalCallback = callback;
  $('#modalTitle').textContent = title;
  $('#fields').innerHTML = html;
  $('#dlg').showModal();
}
function formValues() { return Object.fromEntries(new FormData($('#form')).entries()); }
$('#form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!modalCallback) return;
  $('#save').disabled = true; $('#save').textContent = 'Enregistrement…';
  try {
    await photoProcessing;
    const result = await modalCallback();
    if (result === false) return;
    $('#dlg').close(); save(); toast('Modifications enregistrées.');
  } catch (error) { console.error(error); toast(`Enregistrement impossible : ${error.message || 'erreur inattendue'}`); }
  finally { $('#save').disabled = false; $('#save').textContent = 'Enregistrer'; }
});
function closeModal() {
  const dialog = $('#dlg');
  if (dialog?.open) dialog.close();
  modalCallback = null;
  pendingPhotoBlob = null;
  photoProcessing = Promise.resolve();
  photoSelectionToken++;
}
$('#closeModal').addEventListener('click', event => { event.preventDefault(); closeModal(); });
$('#cancelModal').addEventListener('click', event => { event.preventDefault(); closeModal(); });
$('#dlg').addEventListener('cancel', event => { event.preventDefault(); closeModal(); });
$('#dlg').addEventListener('click', event => { if (event.target === $('#dlg')) closeModal(); });

async function compressPhoto(file) {
  if (!file || !file.type.startsWith('image/')) throw new Error('Choisissez un fichier image valide.');
  if (file.size > 18 * 1024 * 1024) throw new Error('La photo dépasse 18 Mo.');
  let image;
  if ('createImageBitmap' in window) image = await createImageBitmap(file);
  else image = await new Promise((resolve, reject) => { const url = URL.createObjectURL(file); const img = new Image(); img.onload = () => { URL.revokeObjectURL(url); resolve(img); }; img.onerror = reject; img.src = url; });
  const width = image.width || image.naturalWidth; const height = image.height || image.naturalHeight;
  const scale = Math.min(1, 1200 / Math.max(width, height));
  const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d', { alpha: false }); context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(image, 0, 0, canvas.width, canvas.height);
  if (image.close) image.close();
  return await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Compression de la photo impossible.')), 'image/jpeg', 0.78));
}
async function getPhotoPreview(item) {
  if (item?.photoKey) { const url = await localAssetUrl(item.photoKey); if (url) return url; }
  if (item?.photoPath) return await remoteAssetUrl(item.photoPath);
  return null;
}
function itemForm(item = {}) {
  const currentStatus = migrateStatus(item.status || 'to_post');
  const photoHtml = `<div class="photo-editor"><img id="photoPreview" alt="Aperçu de la photo" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='140'%3E%3Crect width='100%25' height='100%25' fill='%23eef1ed'/%3E%3Ctext x='50%25' y='54%25' text-anchor='middle' fill='%239aa69b' font-size='26'%3E+%3C/text%3E%3C/svg%3E"><div class="photo-editor-copy"><strong>Photo de l’article</strong><label class="button button-secondary">Ajouter / remplacer<input id="itemPhoto" type="file" accept="image/*"></label><small>JPG, PNG ou WEBP · optimisée automatiquement.</small></div></div>`;
  openModal(item.id ? 'Modifier un article' : 'Ajouter un article', `${photoHtml}${field('Nom / titre *', 'title', item.title || '', 'text', 'required maxlength="120"')}${field('Référence interne', 'sku', item.sku || '')}${field('Marque', 'brand', item.brand || '')}${field('Taille', 'size', item.size || '')}${field('Prix d’achat (€)', 'cost', item.cost ?? '', 'number', 'min="0" step="0.01"')}${field('Prix affiché (€)', 'ask', item.ask ?? '', 'number', 'min="0" step="0.01"')}${field('Emplacement', 'location', item.location || '')}${selectField('Statut de l’article', 'status', [...STOCK_FLOW.map(key => [key, statusLabel(key)]), ['archived', 'Archivé']], currentStatus)}${textareaField('Notes', 'notes', item.notes || '')}`, async () => {
    const values = formValues();
    if (!values.title?.trim()) { toast('Le nom de l’article est obligatoire.'); return false; }
    if (Number(values.cost) < 0 || Number(values.ask) < 0) { toast('Les prix ne peuvent pas être négatifs.'); return false; }
    const record = item.id ? db.items.find(value => value.id === item.id) : { id: uid(), createdAt: isoNow() };
    Object.assign(record, values, { cost: Number(values.cost || 0), ask: Number(values.ask || 0), status: values.status, updatedAt: isoNow() });
    if (!item.id) db.items.push(record);
    const linkedOrder = db.orders.find(order => order.itemId === record.id);
    if (linkedOrder && ORDER_FLOW.includes(record.status)) { linkedOrder.status = record.status; touch(linkedOrder); }
    if (pendingPhotoBlob) {
      record.photoKey = assetKey('items', record.id);
      await idbPut('assets', { id: record.photoKey, blob: pendingPhotoBlob, name: `${record.id}.jpg`, type: 'image/jpeg' });
      delete record.photoPath;
    }
  });
  const input = $('#itemPhoto');
  input.addEventListener('change', () => {
    const file = input.files?.[0]; if (!file) return;
    const token = ++photoSelectionToken;
    pendingPhotoBlob = null;
    photoProcessing = (async () => {
      try {
        const compressed = await compressPhoto(file);
        if (token !== photoSelectionToken) return;
        pendingPhotoBlob = compressed;
        const url = URL.createObjectURL(compressed);
        if ($('#photoPreview')) $('#photoPreview').src = url;
      } catch (error) { if (token === photoSelectionToken) { pendingPhotoBlob = null; toast(error.message); } }
    })();
  });
  getPhotoPreview(item).then(url => { if (url && $('#photoPreview')) $('#photoPreview').src = url; }).catch(() => {});
}
$('#newItem').onclick = () => itemForm();
window.editItem = id => { const item = db.items.find(record => record.id === id); if (item) itemForm(item); };
window.nextItem = id => {
  const item = db.items.find(record => record.id === id); if (!item) return;
  if (item.status === 'for_sale') return saleForm(item);
  const index = STOCK_FLOW.indexOf(item.status);
  if (index < 0 || index >= STOCK_FLOW.length - 1) return toast('Cet article est déjà à la dernière étape.');
  item.status = STOCK_FLOW[index + 1]; touch(item);
  const linkedOrder = db.orders.find(order => order.itemId === item.id);
  if (linkedOrder && ORDER_FLOW.includes(item.status)) { linkedOrder.status = item.status; touch(linkedOrder); }
  save(); toast(`Statut : ${statusLabel(item.status)}.`);
};
window.del = (collection, id) => {
  if (!COLLECTIONS.includes(collection)) return;
  if (!confirm('Supprimer définitivement cet élément ?')) return;
  const record = db[collection].find(value => String(value.id) === String(id));
  removeRecord(collection, id);
  if (collection === 'sales') {
    const linkedOrder = db.orders.find(order => order.saleId === id);
    if (linkedOrder) removeRecord('orders', linkedOrder.id);
    if (record?.itemId) { const linkedItem = db.items.find(item => item.id === record.itemId); if (linkedItem) { linkedItem.status = 'for_sale'; touch(linkedItem); } }
  }
  // Keep the attachment in IndexedDB so previous automatic backups can still be restored.
  save(); toast('Élément supprimé.');
};

function saleForm(item = null) {
  openModal('Enregistrer une vente', `${field('Article *', 'title', item?.title || '', 'text', 'required')}${field('Date', 'date', new Date().toISOString().slice(0, 10), 'date', 'required')}${field('Prix de vente (€)', 'price', item?.ask ?? '', 'number', 'min="0" step="0.01" required')}${field('Coût d’achat (€)', 'cost', item?.cost ?? '', 'number', 'min="0" step="0.01"')}${selectField('Responsable', 'owner', [[0, member(0)], [1, member(1)]], 0)}${field('Référence Vinted', 'ref', '')}${textareaField('Notes', 'notes', '')}`, async () => {
    const values = formValues();
    if (!values.title?.trim() || !values.date || Number(values.price) < 0 || Number(values.cost) < 0) { toast('Vérifiez les informations de vente.'); return false; }
    const sale = { id: uid(), ...values, itemId: item?.id || '', price: Number(values.price || 0), cost: Number(values.cost || 0), owner: Number(values.owner || 0), createdAt: isoNow(), updatedAt: isoNow() };
    db.sales.push(sale);
    if (item) {
      const target = db.items.find(value => value.id === item.id);
      if (target) { target.status = 'to_pack'; touch(target); }
      if (!db.orders.some(order => order.saleId === sale.id)) db.orders.push({ id: uid(), saleId: sale.id, itemId: item.id, title: sale.title, ref: sale.ref, buyer: '', price: sale.price, owner: sale.owner, status: 'to_pack', notes: sale.notes, createdAt: isoNow(), updatedAt: isoNow() });
    }
  });
}
$('#newSale').onclick = () => saleForm(); $('#quick').onclick = () => saleForm();
window.sellItem = id => { const item = db.items.find(record => record.id === id); if (item) saleForm(item); };
$('#salesQ').oninput = renderSales;

function orderForm(order = {}) {
  const itemOptions = [['', 'Aucun article lié'], ...db.items.map(item => [item.id, `${item.title} · ${item.sku || 'Sans réf.'}`])];
  openModal(order.id ? 'Modifier une commande' : 'Nouvelle commande', `${selectField('Article associé', 'itemId', itemOptions, order.itemId || '')}${field('Article / titre *', 'title', order.title || '', 'text', 'required')}${field('Référence Vinted', 'ref', order.ref || '')}${field('Acheteur (facultatif)', 'buyer', order.buyer || '')}${field('Prix de vente (€)', 'price', order.price ?? '', 'number', 'min="0" step="0.01"')}${selectField('Responsable', 'owner', [[0, member(0)], [1, member(1)]], order.owner ?? 0)}${selectField('Statut', 'status', ORDER_FLOW.map(key => [key, statusLabel(key)]), order.status || 'to_pack')}${textareaField('Notes', 'notes', order.notes || '')}`, () => {
    const values = formValues(); if (!values.title?.trim()) { toast('Le nom de l’article est obligatoire.'); return false; }
    const record = order.id ? db.orders.find(value => value.id === order.id) : { id: uid(), createdAt: isoNow() };
    Object.assign(record, values, { price: Number(values.price || 0), owner: Number(values.owner || 0), updatedAt: isoNow() });
    if (!order.id) db.orders.push(record);
    if (record.itemId) { const item = db.items.find(value => value.id === record.itemId); if (item) { item.status = record.status; touch(item); } }
  });
}
$('#newOrder').onclick = () => orderForm();
window.editOrder = id => { const order = db.orders.find(record => record.id === id); if (order) orderForm(order); };
window.nextOrder = id => {
  const order = db.orders.find(record => record.id === id); if (!order) return;
  const index = ORDER_FLOW.indexOf(order.status); if (index < 0 || index >= ORDER_FLOW.length - 1) return toast('Cette commande est déjà terminée.');
  order.status = ORDER_FLOW[index + 1]; touch(order);
  if (order.itemId) { const item = db.items.find(record => record.id === order.itemId); if (item) { item.status = order.status; touch(item); } }
  save(); toast(`Commande mise à jour : ${statusLabel(order.status)}.`);
};
$('#ordersQ').oninput = renderOrders; $('#ordersF').onchange = renderOrders;

/* PDF attachments are stored in IndexedDB and uploaded only to the private cloud bucket. */
$('#pdfs').addEventListener('change', async event => {
  const files = [...(event.target.files || [])]; event.target.value = '';
  for (const file of files) {
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) { toast(`${file.name} n’est pas un PDF.`); continue; }
    if (file.size > 25 * 1024 * 1024) { toast(`${file.name} dépasse la limite de 25 Mo.`); continue; }
    const record = { id: uid(), name: file.name, size: file.size, date: new Date().toLocaleDateString('fr-FR'), assetKey: '', createdAt: isoNow(), updatedAt: isoNow() };
    record.assetKey = assetKey('labels', record.id);
    try { await idbPut('assets', { id: record.assetKey, blob: file, name: file.name, type: 'application/pdf' }); db.labels.push(record); }
    catch (error) { toast(`Impossible d’enregistrer ${file.name} : ${error.message}`); }
  }
  save(); if (files.length) toast('Import des bordereaux terminé.');
});
window.openLabel = async id => {
  const label = db.labels.find(record => record.id === id); if (!label) return;
  const popup = window.open('about:blank', '_blank');
  if (!popup) return toast('Autorisez les fenêtres pop-up pour ouvrir le bordereau.');
  try {
    let blob = null;
    if (label.assetKey) blob = (await idbGet('assets', label.assetKey))?.blob || null;
    if (blob) popup.location.href = URL.createObjectURL(blob);
    else if (label.storagePath) { const url = await remoteAssetUrl(label.storagePath); if (url) popup.location.href = url; else throw new Error('Le bordereau n’est pas accessible.'); }
    else throw new Error('Fichier introuvable sur cet appareil et dans le cloud.');
  } catch (error) { popup.close(); toast(error.message); }
};

$('#newExpense').onclick = () => openModal('Ajouter une dépense', `${field('Libellé *', 'title', '', 'text', 'required')}${field('Date', 'date', new Date().toISOString().slice(0, 10), 'date')}${field('Montant (€)', 'amount', '', 'number', 'min="0" step="0.01" required')}${selectField('Catégorie', 'category', [['purchase', 'Achat de vêtements'], ['packaging', 'Emballages'], ['travel', 'Déplacement'], ['other', 'Autre']], 'purchase')}${selectField('Payé par', 'owner', [[0, member(0)], [1, member(1)]], 0)}`, () => {
  const values = formValues(); if (!values.title?.trim() || Number(values.amount) < 0) { toast('Vérifiez le libellé et le montant.'); return false; }
  db.expenses.push({ id: uid(), ...values, amount: Number(values.amount || 0), owner: Number(values.owner || 0), createdAt: isoNow(), updatedAt: isoNow() });
});

/* Team, settings, export/import and backups. */
$('#saveTeam').onclick = () => { db.team = [$('#m1').value.trim(), $('#m2').value.trim()]; db.settingsUpdatedAt = isoNow(); save(); toast('Équipe enregistrée.'); };
$('#saveSettings').onclick = () => { db.business = $('#business').value.trim(); db.settingsUpdatedAt = isoNow(); save(); toast('Paramètres enregistrés.'); };
function loadSettings() { $('#m1').value = db.team[0] || ''; $('#m2').value = db.team[1] || ''; $('#business').value = db.business || ''; }
async function blobToDataUrl(blob) { return await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(blob); }); }
$('#export').onclick = async () => {
  try {
    const portable = clone(db);
    for (const item of portable.items) if (item.photoKey) { const asset = await idbGet('assets', item.photoKey); if (asset?.blob) item.photoData = await blobToDataUrl(asset.blob); }
    for (const label of portable.labels) if (label.assetKey) { const asset = await idbGet('assets', label.assetKey); if (asset?.blob) label.data = await blobToDataUrl(asset.blob); }
    const blob = new Blob([JSON.stringify(portable, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `vinted-business-backup-${new Date().toISOString().slice(0, 10)}.json`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 3000);
  } catch (error) { toast(`Export impossible : ${error.message}`); }
};
$('#import').addEventListener('change', async event => {
  const file = event.target.files?.[0]; event.target.value = ''; if (!file) return;
  try {
    const imported = JSON.parse(await file.text());
    if (!Array.isArray(imported.items) || !Array.isArray(imported.sales) || !Array.isArray(imported.orders)) throw new Error('Structure de sauvegarde non reconnue.');
    if (!confirm('Remplacer les données locales actuelles par cette sauvegarde ?')) return;
    db = { ...fresh(), ...imported };
    for (const item of db.items) {
      item.status = migrateStatus(item.status);
      if (item.photoData) { item.photoKey = assetKey('items', item.id); await idbPut('assets', { id: item.photoKey, blob: dataUrlToBlob(item.photoData), name: 'photo.jpg' }); delete item.photoData; }
    }
    for (const label of db.labels) {
      if (label.data) { label.assetKey = assetKey('labels', label.id); await idbPut('assets', { id: label.assetKey, blob: dataUrlToBlob(label.data), name: label.name, type: 'application/pdf' }); delete label.data; }
    }
    for (const order of db.orders) order.status = migrateOrderStatus(order.status);
    loadSettings(); save(); toast('Sauvegarde importée.');
  } catch (error) { toast(`Fichier invalide : ${error.message}`); }
});
$('#backupNow').onclick = async () => { await createAutoBackup(); toast('Copie de sauvegarde créée.'); };
$('#reset').onclick = async () => {
  if (!confirm('Effacer les données, photos, PDF et sauvegardes locales de cet appareil ? Les données cloud ne seront pas supprimées.')) return;
  if (cloudConnected) await disconnectCloud();
  db = fresh();
  try { await idbClear('assets'); await idbClear('backups'); } catch (error) { toast(`Nettoyage du stockage local incomplet : ${error.message}`); }
  localStorage.removeItem('vbd_v1');
  persistLocalOnly(); render(); loadSettings(); renderBackups();
  toast('Données locales et sauvegardes effacées.');
};

/* Supabase settings and session controls. */
function loadCloudSettings() {
  const config = readCloudConfig();
  $('#cloudUrl').value = config.url || '';
  $('#cloudKey').value = config.anonKey || '';
  $('#workspaceId').value = config.workspaceId || '';
}
$('#saveCloudConfig').onclick = () => {
  const url = $('#cloudUrl').value.trim().replace(/\/$/, '');
  const anonKey = $('#cloudKey').value.trim();
  const workspaceId = $('#workspaceId').value.trim();
  if (url && !/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url)) return toast('URL Supabase non reconnue.');
  if (workspaceId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(workspaceId)) return toast('L’identifiant de l’espace doit être un UUID valide.');
  writeCloudConfig({ url, anonKey, workspaceId });
  toast('Configuration cloud enregistrée sur cet appareil.');
  if (cloudConnected) disconnectCloud();
};
$('#connectCloud').onclick = connectCloud;
$('#disconnectCloud').onclick = disconnectCloud;
window.addEventListener('online', () => { if (cloudConnected) refreshCloudSnapshot().catch(error => updateCloudUi('error', `Reconnexion impossible : ${error.message}`)); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && cloudConnected) refreshCloudSnapshot().catch(error => updateCloudUi('error', `Actualisation impossible : ${error.message}`)); });

/* Navigation and initialisation. */
$$('.nav-link[data-page]').forEach(button => button.addEventListener('click', () => go(button.dataset.page)));
$$('[data-goto]').forEach(button => button.addEventListener('click', () => go(button.dataset.goto)));
$('#menu').onclick = () => $('#side').classList.toggle('open');
$('#stockQ').oninput = renderStock; $('#stockF').onchange = renderStock;
$('#date').textContent = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
$('#longdate').textContent = new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
loadSettings(); loadCloudSettings(); updateCloudUi('local'); render(); renderBackups();

(async function boot() {
  try { await openAssetDb(); await migrateLegacyAssets(); persistLocalOnly(); await createAutoBackup(); }
  catch (error) { console.warn('Le stockage local avancé est indisponible.', error); toast('Attention : le stockage des pièces jointes peut être limité sur ce navigateur.'); }
  await resumeCloudSession();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(error => console.warn('Service worker non enregistré', error)));
  }
})();

window.addEventListener('error', event => {
  console.error('Erreur de l’application', event.error || event.message);
  toast('Une erreur est survenue. Rechargez la page ; vos dernières données sauvegardées restent disponibles.');
});
window.addEventListener('unhandledrejection', event => {
  console.error('Opération interrompue', event.reason);
  toast('Une opération n’a pas abouti. Vérifiez votre connexion puis réessayez.');
});
