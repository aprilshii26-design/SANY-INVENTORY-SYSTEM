
'use strict';

/**
 * SANY INVENTORY SYSTEM
 * FRONTEND APPLICATION
 * Version 2.1.1 — Required-photo notice removed; Save enabled only when required photo set exists
 *
 * Firebase Authentication
 * Google Apps Script API
 * USER_ACCESS Authorization
 * QC Transaction + Photo Upload Integration
 */

// ==========================================
// 1. APP CONFIGURATION
// ==========================================

const INVENTORY_API_URL =
  'https://script.google.com/macros/s/AKfycbyp8c-1v-sJkJxwa02nR5BpQdipayr82sotT9fha_7IkXX4nFRCt-xHI-gCP-nM0q8dpg/exec';

const views = [...document.querySelectorAll('.view')];

// Operational Drive concurrency is fixed at 8 and never exposed in the UI.
function removeLegacyConcurrencyControl(root = document) {
  root.querySelectorAll(
    '#qc-drive-concurrency-control, .qc-drive-concurrency-control, [data-qc-drive-concurrency-control], [id*="drive-concurrency"]'
  ).forEach(element => element.remove());

  // Remove only the compact legacy control wrapper; never its parent form.
  root.querySelectorAll('select').forEach(select => {
    let candidate = select.parentElement;
    while (candidate && candidate !== document.body && candidate.tagName !== 'FORM') {
      if (/drive\s+upload\s+concurrency/i.test(candidate.textContent || '')) {
        if (!candidate.querySelector('#qc-form, #do-number, #picking-list')) {
          candidate.remove();
        }
        break;
      }
      candidate = candidate.parentElement;
    }
  });
}

removeLegacyConcurrencyControl();
if (document.body && typeof MutationObserver !== 'undefined') {
  const concurrencyObserver = new MutationObserver(() => removeLegacyConcurrencyControl());
  concurrencyObserver.observe(document.body, { childList: true, subtree: true });
  window.setTimeout(() => concurrencyObserver.disconnect(), 3000);
}

const loginButton =
  document.getElementById('google-login-btn');

const logoutButton =
  document.getElementById('logout-btn');

const accountLabel =
  document.getElementById('account-label');

const loginStatus =
  document.getElementById('login-status');

let inventoryUser = null;
let authValidationRunning = false;


// ==========================================
// 2. VIEW MANAGEMENT
// ==========================================

function openView(viewId) {
  if (!inventoryUser && viewId !== 'login-view') {
    showView('login-view');
    return;
  }

  showView(viewId);
  if (viewId === 'dashboard-view') refreshQCTransactionList().catch(() => {});
}

function showView(viewId) {
  views.forEach(view => {
    view.hidden = view.id !== viewId;
  });

  window.scrollTo({
    top: 0,
    behavior: 'smooth'
  });
}

document.querySelectorAll('[data-open]').forEach(button => {
  button.addEventListener('click', () => {
    openView(button.dataset.open);
  });
});

function setLoginMessage(message, isError = false) {
  if (!loginStatus) return;

  loginStatus.textContent = message;

  loginStatus.classList.toggle(
    'error',
    Boolean(isError)
  );
}


// ==========================================
// 3. REQUEST ID GENERATOR
// ==========================================

function createRequestId() {
  const bytes = new Uint8Array(16);

  if (
    window.crypto &&
    typeof window.crypto.getRandomValues === 'function'
  ) {
    window.crypto.getRandomValues(bytes);

    return 'inv-' +
      Array.from(bytes)
        .map(value => value.toString(16).padStart(2, '0'))
        .join('');
  }

  return 'inv-' +
    Date.now() + '-' +
    Math.random().toString(36).slice(2) + '-' +
    Math.random().toString(36).slice(2);
}


// ==========================================
// 4. TRUSTED APPS SCRIPT ORIGIN
// ==========================================

function isTrustedAppsScriptOrigin(origin) {
  try {
    const parsed = new URL(origin);

    if (parsed.protocol !== 'https:') {
      return false;
    }

    const hostname = parsed.hostname.toLowerCase();

    return (
      hostname === 'script.google.com' ||
      hostname === 'googleusercontent.com' ||
      hostname.endsWith('.googleusercontent.com')
    );

  } catch (error) {
    return false;
  }
}


// ==========================================
// 5. APPS SCRIPT API TRANSPORT
//
// Hidden iframe + POST form + postMessage
//
// Catatan:
// Apps Script HTML Service dapat menggunakan
// nested sandbox iframe. Karena itu event.source
// tidak selalu sama dengan iframe luar.
//
// Respons diverifikasi menggunakan:
// - HTTPS Google Apps Script origin
// - Request ID unik
// ==========================================


const INVENTORY_API_TIMEOUT_MS = 240000;

function callInventoryApi(action, data = {}, options = {}) {
  const callStartedAt = performance.now();

  return new Promise((resolve, reject) => {
    (async function() {
      let iframe;
      let form;
      let timeoutId;
      let completed = false;
      let requestId = null;
      let submittedAt = null;

      const clientTiming = {
        tokenMs: null,
        payloadBuildMs: null,
        payloadBytes: null,
        iframeSetupMs: null,
        formSubmitCallMs: null,
        submitToMessageMs: null,
        messageParseMs: 0,
        totalMs: null
      };

      function cleanup() {
        window.removeEventListener('message', handleMessage);
        if (timeoutId) window.clearTimeout(timeoutId);
        if (form) form.remove();
        if (iframe) iframe.remove();
      }

      function finish(callback, value) {
        if (completed) return;
        completed = true;
        clientTiming.totalMs = Math.round(performance.now() - callStartedAt);
        cleanup();

        if (value && typeof value === 'object') {
          value.__clientTransport = { ...clientTiming };
        } else if (value instanceof Error) {
          value.clientTransport = { ...clientTiming };
        }
        callback(value);
      }

      function handleMessage(event) {
        if (!isTrustedAppsScriptOrigin(event.origin)) return;

        const messageReceivedAt = performance.now();
        if (submittedAt !== null) {
          clientTiming.submitToMessageMs = Math.round(messageReceivedAt - submittedAt);
        }

        let response = event.data;
        if (typeof response === 'string') {
          const parseStartedAt = performance.now();
          try {
            response = JSON.parse(response);
          } catch (error) {
            clientTiming.messageParseMs = Math.round(performance.now() - parseStartedAt);
            return;
          }
          clientTiming.messageParseMs = Math.round(performance.now() - parseStartedAt);
        }

        if (!response || typeof response !== 'object') return;
        if (!requestId || response.requestId !== requestId) return;

        if (response.success === true) {
          finish(resolve, response);
        } else {
          finish(
            reject,
            new Error(response.message || 'Permintaan API gagal.')
          );
        }
      }

      try {
        if (
          typeof firebase === 'undefined' ||
          !firebase.auth ||
          !firebase.auth().currentUser
        ) {
          throw new Error('Silakan login kembali.');
        }

        // Ukur pengambilan Firebase ID token secara terpisah.
        const tokenStartedAt = performance.now();
        const currentUser = firebase.auth().currentUser;
        const idToken = data.idToken || await currentUser.getIdToken();
        clientTiming.tokenMs = Math.round(performance.now() - tokenStartedAt);

        if (!idToken) {
          throw new Error('Firebase ID Token tidak tersedia.');
        }

        requestId = createRequestId();
        const frameName = 'inventory-api-' + requestId;

        // Ukur serialisasi payload besar (termasuk foto Base64).
        const payloadBuildStartedAt = performance.now();
        const requestPayload = JSON.stringify({
          ...data,
          idToken: idToken,
          action: action,
          requestId: requestId
        });
        clientTiming.payloadBuildMs = Math.round(performance.now() - payloadBuildStartedAt);
        clientTiming.payloadBytes = new Blob([requestPayload]).size;

        // Ukur pembuatan iframe/form dan pemasangan listener secara terpisah.
        const iframeSetupStartedAt = performance.now();
        iframe = document.createElement('iframe');
        iframe.name = frameName;
        iframe.title = 'SANY Inventory API';
        iframe.style.display = 'none';

        form = document.createElement('form');
        form.method = 'POST';
        form.action = INVENTORY_API_URL;
        form.target = frameName;
        form.enctype = 'application/x-www-form-urlencoded';
        form.style.display = 'none';

        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = 'payload';
        input.value = requestPayload;
        form.appendChild(input);

        window.addEventListener('message', handleMessage);
        document.body.append(iframe, form);
        clientTiming.iframeSetupMs = Math.round(performance.now() - iframeSetupStartedAt);

        timeoutId = window.setTimeout(() => {
          finish(
            reject,
            new Error(
              'Waktu tunggu API habis. Periksa koneksi dan status Apps Script sebelum mengulang transaksi.'
            )
          );
        }, Math.max(5000, Number(options.timeoutMs) || INVENTORY_API_TIMEOUT_MS));

        submittedAt = performance.now();
        const formSubmitStartedAt = performance.now();
        form.submit();
        clientTiming.formSubmitCallMs = Math.round(performance.now() - formSubmitStartedAt);

      } catch (error) {
        finish(reject, error);
      }
    })();
  });
}

// ==========================================
// 6. LOGIN BUTTON STATE
// ==========================================

function setLoginBusy(busy) {
  if (!loginButton) return;

  loginButton.disabled = Boolean(busy);

  loginButton.textContent = busy
    ? 'MEMERIKSA AKUN...'
    : 'G LOGIN DENGAN GOOGLE';
}


// ==========================================
// 7. FIREBASE AUTHORIZATION
// ==========================================

async function authorizeFirebaseUser(firebaseUser) {

  if (authValidationRunning) return;

  authValidationRunning = true;

  setLoginBusy(true);

  setLoginMessage(
    'Memverifikasi akun dan hak akses Inventory...'
  );

  try {

    const idToken = await firebaseUser.getIdToken(true);

    const response = await callInventoryApi(
      'AUTH_ME',
      {
        idToken: idToken
      }
    );

    if (!response.user) {
      throw new Error(
        'Data pengguna tidak diterima dari server.'
      );
    }

    inventoryUser = response.user;

    accountLabel.textContent =
      `${inventoryUser.email} | ${inventoryUser.role}`;

    logoutButton.hidden = false;

    setLoginMessage(
      'Akses Inventory berhasil diverifikasi.'
    );

    showView('dashboard-view');
    try { await restoreQCSessionForCurrentUser(); }
    catch (restoreError) { console.error('[SANY QC] Local queue restore failed:', restoreError); }
    await refreshQCTransactionList().catch(error => console.warn('[SANY QC] Dashboard transaction refresh deferred:', error));

  } catch (error) {

    inventoryUser = null;

    console.error(
      'Inventory authorization failed:',
      error
    );

    setLoginMessage(
      error.message || 'Akses Inventory ditolak.',
      true
    );

    try {
      await firebase.auth().signOut();

    } catch (signOutError) {
      console.error(
        'Firebase sign-out error:',
        signOutError
      );
    }

    accountLabel.textContent =
      'AKSES DITOLAK / BELUM LOGIN';

    logoutButton.hidden = true;

    showView('login-view');

  } finally {

    authValidationRunning = false;

    setLoginBusy(false);
  }
}


// ==========================================
// 8. GOOGLE SIGN-IN
// ==========================================


async function handleGoogleLogin() {
  if (
    typeof firebase === 'undefined' ||
    !firebase.auth
  ) {
    setLoginMessage(
      'Firebase SDK belum berhasil dimuat.',
      true
    );
    return;
  }

  setLoginBusy(true);
  setLoginMessage('Membuka login Google...');

  const auth = firebase.auth();
  const provider = new firebase.auth.GoogleAuthProvider();

  provider.setCustomParameters({
    prompt: 'select_account'
  });

  try {
    await auth.setPersistence(
      firebase.auth.Auth.Persistence.LOCAL
    );

    // Gunakan Popup untuk laptop dan HP.
    await auth.signInWithPopup(provider);

  } catch (error) {
    console.error('Google sign-in error:', error);

    let message = error.message || 'Login Google gagal.';

    if (
      error.code === 'auth/popup-blocked' ||
      error.code === 'auth/popup-closed-by-user'
    ) {
      message =
        'Jendela login Google tertutup atau diblokir. ' +
        'Izinkan popup untuk website Inventory lalu coba lagi.';
    }

    setLoginMessage(message, true);

  } finally {
    setLoginBusy(false);
  }
}

if (loginButton) {
  loginButton.addEventListener(
    'click',
    handleGoogleLogin
  );
}


// ==========================================
// 9. LOGOUT
// ==========================================

if (logoutButton) {

  logoutButton.addEventListener(
    'click',
    async () => {

      logoutButton.disabled = true;

      try {

        await firebase.auth().signOut();

        inventoryUser = null;
        resetQCInMemoryState();

        accountLabel.textContent = 'BELUM LOGIN';

        logoutButton.hidden = true;

        showView('login-view');

        setLoginMessage(
          'Anda sudah logout.'
        );

      } catch (error) {

        alert(
          'Logout gagal: ' + error.message
        );

      } finally {

        logoutButton.disabled = false;
      }
    }
  );
}


// ==========================================
// 10. FIREBASE SESSION RESTORATION
// ==========================================

if (
  typeof firebase !== 'undefined' &&
  firebase.auth
) {

  firebase.auth()
    .getRedirectResult()
    .catch(error => {

      console.error(
        'Google redirect result error:',
        error
      );

      setLoginMessage(
        error.message || 'Login Google gagal.',
        true
      );
    });

  firebase.auth()
    .onAuthStateChanged(user => {

      if (user) {

        authorizeFirebaseUser(user);

      } else {

        inventoryUser = null;
        resetQCInMemoryState();

        accountLabel.textContent = 'BELUM LOGIN';

        logoutButton.hidden = true;

        showView('login-view');

        setLoginBusy(false);
      }
    });

} else {

  setLoginMessage(
    'Firebase SDK tidak ditemukan. Periksa index.html.',
    true
  );

  showView('login-view');
}


// ==========================================
// 11. QC QUEUE + AUTOMATIC RELAY UPLOAD v2.0.0
// ==========================================

const photoState = { picking: [], part: [] };
const MAX_PICKING_PHOTOS = 10;
const MAX_QC_PHOTO_BYTES = 5 * 1024 * 1024;
const QC_DRIVE_CONCURRENCY_DEFAULT = 8;
const SUPPORTED_PHOTO_MIME = /^image\/(jpeg|png|webp|heic|heif)$/i;
const PHOTO_UPLOAD_TYPE = { picking: 'PICKING_LIST', part: 'PART' };
const QC_IDB_NAME = 'SANY_QC_QUEUE';
const QC_IDB_VERSION = 1;

// Self Pickup-inspired image preparation profile.
// The original photo remains in IndexedDB; only the upload copy is compressed.
const QC_IMAGE_COMPRESSION = Object.freeze({
  enabled: true,
  maxDimension: 1600,
  jpegQuality: 0.72,
  maxParallelPreparations: 2,
  minimumSavingBytes: 32 * 1024,
  minimumSavingRatio: 0.05
});
let qcCompressionActive = 0;
const qcCompressionWaiters = [];


const qcFileIds = new WeakMap();
const qcFileMeta = new WeakMap();
const qcPreviewUrls = new WeakMap();
const uploadedPhotoIds = new Set();
let currentLocalDraft = null;
let pendingQCTransaction = null;
let qcLocalDraftPromise = null;
let qcCreatePromise = null;
let qcUploadRunnerPromise = null;
// Dynamic unified upload scheduler. New photos join the live worker pool
// immediately; an available slot does not wait for the original selection group.
const qcDynamicUploadQueue = [];
const qcDynamicQueuedIds = new Set();
const qcDynamicInFlightIds = new Set();
const qcDynamicQueueWaiters = new Set();
let qcDynamicQueueVersion = 0;
let qcDynamicActiveWorkers = 0;
let qcDynamicQueueStats = null;
const qcPendingPhotoAddTasks = new Set();
const QC_QUEUE_IDLE_GRACE_MS = 500;
let qcSubmitting = false;
let qcSubmitPreflightRunning = false;
let qcDBPromise = null;
let qcProgressElement = null;
let qcSubmitButton = null;

const qcForm = document.getElementById('qc-form');

function createQCId(prefix) {
  const bytes = new Uint8Array(16);
  if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return (prefix || 'qc') + '-' + Array.from(bytes).map(v => v.toString(16).padStart(2, '0')).join('');
}

function resetQCInMemoryState() {
  photoState.picking.forEach(releaseQCPreviewUrl);
  photoState.part.forEach(releaseQCPreviewUrl);
  photoState.picking = [];
  photoState.part = [];
  uploadedPhotoIds.clear();
  currentLocalDraft = null;
  pendingQCTransaction = null;
  qcLocalDraftPromise = null;
  qcCreatePromise = null;
  qcUploadRunnerPromise = null;
  qcDynamicUploadQueue.length = 0;
  qcDynamicQueuedIds.clear();
  qcDynamicInFlightIds.clear();
  qcDynamicActiveWorkers = 0;
  qcDynamicQueueStats = null;
  signalQCUploadQueueChange();
  lockQCTransactionFields(false);
}

function openQCQueueDB() {
  if (qcDBPromise) return qcDBPromise;
  qcDBPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('Browser perangkat tidak mendukung IndexedDB.'));
      return;
    }
    const request = indexedDB.open(QC_IDB_NAME, QC_IDB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('transactions')) {
        const store = db.createObjectStore('transactions', { keyPath: 'localDraftId' });
        store.createIndex('ownerUid', 'ownerUid', { unique: false });
        store.createIndex('status', 'status', { unique: false });
      }
      if (!db.objectStoreNames.contains('photos')) {
        const store = db.createObjectStore('photos', { keyPath: 'photoId' });
        store.createIndex('localDraftId', 'localDraftId', { unique: false });
        store.createIndex('ownerUid', 'ownerUid', { unique: false });
        store.createIndex('status', 'status', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Gagal membuka penyimpanan antrean QC.'));
    request.onblocked = () => reject(new Error('Penyimpanan QC sedang dipakai tab lain. Tutup tab Inventory lain lalu coba lagi.'));
  });
  return qcDBPromise;
}

async function qcIDBRequest(storeName, mode, operation) {
  const db = await openQCQueueDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let request;
    try { request = operation(store); }
    catch (error) { reject(error); return; }
    let result;
    if (request) {
      request.onsuccess = () => { result = request.result; };
      request.onerror = () => reject(request.error || new Error('Operasi IndexedDB gagal.'));
    }
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error || new Error('Transaksi IndexedDB gagal.'));
    tx.onabort = () => reject(tx.error || new Error('Transaksi IndexedDB dibatalkan.'));
  });
}

function qcDBPut(store, value) { return qcIDBRequest(store, 'readwrite', s => s.put(value)); }
function qcDBGet(store, key) { return qcIDBRequest(store, 'readonly', s => s.get(key)); }
function qcDBDelete(store, key) { return qcIDBRequest(store, 'readwrite', s => s.delete(key)); }
function qcDBGetAll(store) { return qcIDBRequest(store, 'readonly', s => s.getAll()); }
function qcDBGetAllByIndex(store, index, value) {
  return qcIDBRequest(store, 'readonly', s => s.index(index).getAll(value));
}

async function requestQCPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      const granted = await navigator.storage.persist();
      console.info('[SANY QC] Persistent storage:', granted ? 'granted' : 'not granted');
    }
    if (navigator.storage && navigator.storage.estimate) {
      const estimate = await navigator.storage.estimate();
      console.info('[SANY QC] Storage estimate:', estimate);
    }
  } catch (error) {
    console.warn('[SANY QC] Persistent storage request unavailable:', error);
  }
}

function getQCFormValues() {
  return {
    doNumber: (document.getElementById('do-number')?.value || '').trim(),
    pickingList: (document.getElementById('picking-list')?.value || '').trim(),
    remarks: (document.getElementById('remarks')?.value || '').trim()
  };
}

function setQCProgress(message, state = 'info', force = false) {
  // During one-click submit, the submit flow owns the status panel. Upload
  // worker callbacks must not replace the wait/finalization message.
  if (qcSubmitting && !force) return;
  if (!qcForm) return;
  if (!qcProgressElement || !qcProgressElement.isConnected) {
    qcProgressElement = document.getElementById('qc-upload-progress');
    if (!qcProgressElement) {
      qcProgressElement = document.createElement('div');
      qcProgressElement.id = 'qc-upload-progress';
      qcProgressElement.setAttribute('role', 'status');
      qcProgressElement.setAttribute('aria-live', 'polite');
      qcProgressElement.style.cssText = 'display:none;margin:14px 0;padding:12px;border:1px solid #d7dce2;border-radius:10px;background:#f7f8fa;color:#222;font-size:13px;line-height:1.5;white-space:pre-wrap';
      const submit = qcForm.querySelector('button[type="submit"]');
      if (submit && submit.parentNode) submit.parentNode.insertBefore(qcProgressElement, submit);
      else qcForm.appendChild(qcProgressElement);
    }
  }
  qcProgressElement.style.display = 'block';
  qcProgressElement.textContent = message;
  qcProgressElement.style.borderColor = state === 'error' ? '#d93025' : state === 'success' ? '#188038' : state === 'warning' ? '#d99a00' : '#d7dce2';
  qcProgressElement.style.background = state === 'error' ? '#fce8e6' : state === 'success' ? '#e6f4ea' : state === 'warning' ? '#fff8e1' : '#f7f8fa';
}

function setQCSubmitBusy(busy, label) {
  if (!qcSubmitButton && qcForm) qcSubmitButton = qcForm.querySelector('button[type="submit"]');
  if (!qcSubmitButton) return;
  qcSubmitButton.disabled = Boolean(busy);
  qcSubmitButton.classList.toggle('is-busy', Boolean(busy));
  if (busy) {
    qcSubmitButton.setAttribute('aria-busy', 'true');
    qcSubmitButton.textContent = label || 'SEDANG MENYELESAIKAN...';
  } else {
    qcSubmitButton.removeAttribute('aria-busy');
    qcSubmitButton.textContent = label || 'SIMPAN TRANSAKSI';
  }
}

/** Freeze editable transaction fields and photo controls while a submit is waiting
 * for uploads and finalizing. This prevents the submitted photo set from changing.
 */
function setQCFormInteractionLocked_(locked) {
  const isLocked = Boolean(locked);
  ['do-number', 'picking-list', 'remarks'].forEach(id => {
    const element = document.getElementById(id);
    if (element) element.readOnly = isLocked;
  });
  ['picking-camera', 'picking-upload', 'part-camera', 'part-upload'].forEach(id => {
    const element = document.getElementById(id);
    if (element) element.disabled = isLocked;
  });
  document.querySelectorAll('[data-camera], [data-upload]').forEach(button => {
    button.disabled = isLocked;
    button.setAttribute('aria-disabled', String(isLocked));
  });
  document.querySelectorAll('#picking-previews .preview-item button, #part-previews .preview-item button').forEach(button => {
    button.disabled = isLocked || button.disabled;
  });
}

function hideMissingQCPhotoNotice_() {
  if (!qcProgressElement || !qcProgressElement.isConnected) {
    qcProgressElement = document.getElementById('qc-upload-progress');
  }
  if (!qcProgressElement) return;
  const message = String(qcProgressElement.textContent || '');
  if (/Pilih foto Picking List dan Item\s*\/\s*Part terlebih dahulu|Foto Picking List dan Item\s*\/\s*Part wajib ditambahkan/i.test(message)) {
    qcProgressElement.textContent = '';
    qcProgressElement.style.display = 'none';
  }
}

async function updateQCSubmitAvailability() {
  if (!qcForm || qcSubmitting || qcSubmitPreflightRunning) return;
  if (!qcSubmitButton && qcForm) qcSubmitButton = qcForm.querySelector('button[type="submit"], input[type="submit"]');
  if (!qcSubmitButton) return;

  const records = currentLocalDraft
    ? await getPhotosForCurrentDraft().catch(() => [])
    : [];
  const pickingCount = records.filter(record =>
    record.kind === 'picking' || record.photoType === 'PICKING_LIST'
  ).length;
  const partCount = records.filter(record =>
    record.kind === 'part' || record.photoType === 'PART'
  ).length;
  const failed = records.filter(record => record.status === 'FAILED' && record.blob && record.blob.size);
  const needsReselect = records.filter(record => record.status === 'NEEDS_RESELECT' ||
    (record.status === 'FAILED' && (!record.blob || !record.blob.size)));
  const doNumber = getQCFormValues().doNumber;

  qcSubmitButton.classList.remove('is-busy');
  qcSubmitButton.removeAttribute('aria-busy');

  // Required photo categories remain mandatory. Instead of displaying a
  // warning banner, keep Save disabled until both categories have a record.
  if (!pickingCount || !partCount) {
    qcSubmitButton.disabled = true;
    qcSubmitButton.textContent = 'SIMPAN TRANSAKSI';
    hideMissingQCPhotoNotice_();
    return;
  }

  if (needsReselect.length) {
    qcSubmitButton.disabled = true;
    qcSubmitButton.textContent = `PILIH ULANG ${needsReselect.length} FOTO`;
  } else if (!doNumber) {
    qcSubmitButton.disabled = true;
    qcSubmitButton.textContent = 'ISI DO NUMBER';
  } else {
    // Save stays enabled while uploads are pending: one click waits for the
    // live worker pool, retries available failures once, then finalizes.
    qcSubmitButton.disabled = false;
    qcSubmitButton.textContent = 'SIMPAN TRANSAKSI';
  }

  const pendingCount = records.filter(record =>
    ['WAITING_FOR_DO', 'QUEUED', 'UPLOADING'].includes(record.status)
  ).length;
  if (pendingCount && doNumber) {
    setQCProgress(
      `${records.length} foto · ${records.filter(record => record.status === 'REGISTERED').length} tersimpan · ${pendingCount} sedang diproses.`,
      'info'
    );
  } else if (failed.length && doNumber) {
    setQCProgress(
      `${failed.length} foto gagal. SIMPAN TRANSAKSI akan mencoba ulang sebelum finalisasi.`,
      'warning'
    );
  }
}

/** Delete all IndexedDB photo records and the transaction record for one finalized draft. */
async function deleteQCIndexedDBDraft_(localDraftId) {
  if (!localDraftId) return;
  const db = await openQCQueueDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['photos', 'transactions'], 'readwrite');
    const photoStore = tx.objectStore('photos');
    const transactionStore = tx.objectStore('transactions');
    const cursorRequest = photoStore.index('localDraftId').openCursor(IDBKeyRange.only(localDraftId));
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    cursorRequest.onerror = () => reject(cursorRequest.error || new Error('Gagal membersihkan foto lokal QC.'));
    transactionStore.delete(localDraftId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Gagal membersihkan draft QC lokal.'));
    tx.onabort = () => reject(tx.error || new Error('Pembersihan draft QC dibatalkan.'));
  });
}

/** Clear all visible QC form controls and gallery state after server FINALIZED. */
function resetQCFormInputsAndGallery_() {
  if (qcForm) qcForm.reset();
  ['do-number', 'picking-list', 'remarks', 'picking-camera', 'picking-upload', 'part-camera', 'part-upload']
    .forEach(id => {
      const element = document.getElementById(id);
      if (element) element.value = '';
    });
  const pickingCount = document.getElementById('picking-count');
  const partCount = document.getElementById('part-count');
  const pickingPreviews = document.getElementById('picking-previews');
  const partPreviews = document.getElementById('part-previews');
  if (pickingCount) pickingCount.textContent = `0/${MAX_PICKING_PHOTOS} foto dipilih`;
  if (partCount) partCount.textContent = '0 foto dipilih';
  if (pickingPreviews) pickingPreviews.replaceChildren();
  if (partPreviews) partPreviews.replaceChildren();
  if (qcProgressElement) {
    qcProgressElement.textContent = '';
    qcProgressElement.style.display = 'none';
  }
}

/**
 * This helper was called after finalization but was missing in v2.0.6.
 * The server is already FINALIZED at this point, so cleanup is local-only and
 * must never submit or upload anything again.
 */
async function clearCompletedQCForm() {
  const finalizedDraft = currentLocalDraft;
  const localDraftId = finalizedDraft && finalizedDraft.localDraftId;
  try {
    if (localDraftId) await deleteQCIndexedDBDraft_(localDraftId);
  } catch (cleanupError) {
    // Do not hide a server-confirmed FINALIZED success just because local cleanup failed.
    console.warn('[SANY QC] Local finalized draft cleanup deferred:', cleanupError);
  } finally {
    resetQCInMemoryState();
    resetQCFormInputsAndGallery_();
  }
}

function showQCFinalSuccess(qcTransactionId, photoCount) {
  const panel = document.getElementById('qc-final-success');
  const idNode = document.getElementById('qc-final-success-id');
  const countNode = document.getElementById('qc-final-success-count');
  if (idNode) idNode.textContent = String(qcTransactionId || '—');
  if (countNode) countNode.textContent = `${Number(photoCount || 0)} foto`;
  if (qcForm) qcForm.hidden = true;
  if (panel) panel.hidden = false;
  panel?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function startNewQCTransactionView() {
  const panel = document.getElementById('qc-final-success');
  if (panel) panel.hidden = true;
  if (qcForm) qcForm.hidden = false;
  // Defensive reset: a new transaction must never inherit the previous DO/PL/remarks.
  resetQCFormInputsAndGallery_();
  setQCSubmitBusy(false, 'SIMPAN TRANSAKSI');
  updateQCSubmitAvailability().catch(error => console.warn('[SANY QC] New form state refresh deferred:', error));
  document.getElementById('do-number')?.focus();
}

function inferQCMimeType(file) {
  const supplied = String(file.type || '').toLowerCase();
  if (SUPPORTED_PHOTO_MIME.test(supplied)) return supplied;
  const ext = String(file.name || '').split('.').pop().toLowerCase();
  const map = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' };
  return map[ext] || supplied;
}

function getPhotoId(file) {
  if (qcFileIds.has(file)) return qcFileIds.get(file);
  const id = createQCId('photo').replace(/[^A-Za-z0-9_-]/g, '');
  qcFileIds.set(file, id);
  return id;
}

function getQCPreviewUrl(file) {
  if (qcPreviewUrls.has(file)) return qcPreviewUrls.get(file);
  const url = URL.createObjectURL(file);
  qcPreviewUrls.set(file, url);
  return url;
}

function releaseQCPreviewUrl(file) {
  const url = qcPreviewUrls.get(file);
  if (url) URL.revokeObjectURL(url);
  qcPreviewUrls.delete(file);
}

async function getCurrentLocalDraft() {
  if (!inventoryUser || !inventoryUser.uid) throw new Error('Akun belum terverifikasi.');
  if (currentLocalDraft) return currentLocalDraft;
  if (qcLocalDraftPromise) return qcLocalDraftPromise;
  qcLocalDraftPromise = (async () => {
    const values = getQCFormValues();
    const draft = {
      localDraftId: createQCId('draft'),
      ownerUid: String(inventoryUser.uid),
      ownerEmail: String(inventoryUser.email || '').toLowerCase(),
      doNumber: values.doNumber,
      pickingList: values.pickingList,
      remarks: values.remarks,
      qcTransactionId: '',
      status: 'LOCAL_DRAFT',
      createdAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString()
    };
    await qcDBPut('transactions', draft);
    currentLocalDraft = draft;
    return draft;
  })();
  try { return await qcLocalDraftPromise; }
  finally { qcLocalDraftPromise = null; }
}

async function updateLocalDraftFromForm() {
  if (!currentLocalDraft) return;
  if (currentLocalDraft.qcTransactionId) return;
  const values = getQCFormValues();
  currentLocalDraft.doNumber = values.doNumber;
  currentLocalDraft.pickingList = values.pickingList;
  currentLocalDraft.remarks = values.remarks;
  currentLocalDraft.lastActivityAt = new Date().toISOString();
  await qcDBPut('transactions', currentLocalDraft);
}

function lockQCTransactionFields(locked) {
  ['do-number', 'picking-list', 'remarks'].forEach(id => {
    const input = document.getElementById(id);
    if (input) input.readOnly = Boolean(locked);
  });
}

async function ensureRemoteQCTransaction() {
  if (!currentLocalDraft) throw new Error('Draft QC lokal tidak ditemukan.');
  if (currentLocalDraft.qcTransactionId) return pendingQCTransaction || currentLocalDraft;
  const values = getQCFormValues();
  if (!values.doNumber) throw new Error('Isi DO Number terlebih dahulu. Foto sudah tersimpan sementara di perangkat.');
  if (qcCreatePromise) return qcCreatePromise;

  qcCreatePromise = (async () => {
    currentLocalDraft.doNumber = values.doNumber;
    currentLocalDraft.pickingList = values.pickingList;
    currentLocalDraft.remarks = values.remarks;
    currentLocalDraft.lastActivityAt = new Date().toISOString();
    await qcDBPut('transactions', currentLocalDraft);

    const response = await callInventoryApi('CREATE_QC_TRANSACTION', {
      draftId: currentLocalDraft.localDraftId,
      doNumber: currentLocalDraft.doNumber,
      pickingList: currentLocalDraft.pickingList,
      remarks: currentLocalDraft.remarks
    });
    const transaction = response.transaction;
    if (!transaction || !transaction.qcTransactionId) throw new Error('Backend tidak mengembalikan QC Transaction ID.');

    currentLocalDraft.qcTransactionId = transaction.qcTransactionId;
    currentLocalDraft.status = transaction.status || 'OPEN';
    currentLocalDraft.lastActivityAt = new Date().toISOString();
    await qcDBPut('transactions', currentLocalDraft);
    pendingQCTransaction = transaction;
    lockQCTransactionFields(true);
    return transaction;
  })();

  try { return await qcCreatePromise; }
  finally { qcCreatePromise = null; }
}

function getQCStatusLabel(status) {
  const labels = {
    WAITING_FOR_DO: 'MENUNGGU DO', QUEUED: 'SIAP DIUNGGAH', UPLOADING: 'MENGUNGGAH',
    REGISTERED: 'TERSIMPAN', FAILED: 'GAGAL', NEEDS_RESELECT: 'PILIH ULANG'
  };
  return labels[status] || status || 'SIAP DIUNGGAH';
}

async function getPhotosForCurrentDraft() {
  if (!currentLocalDraft) return [];
  return qcDBGetAllByIndex('photos', 'localDraftId', currentLocalDraft.localDraftId);
}

async function renderPhotos(kind) {
  const files = photoState[kind];
  const count = document.getElementById(`${kind}-count`);
  const previews = document.getElementById(`${kind}-previews`);
  if (!count || !previews) return;
  const records = await getPhotosForCurrentDraft().catch(() => []);
  const byId = new Map(records.map(r => [r.photoId, r]));
  const kindRecords = records.filter(r => r.kind === kind);
  const uploaded = kindRecords.filter(r => r.status === 'REGISTERED').length;
  const uploading = kindRecords.filter(r => r.status === 'UPLOADING').length;
  const queued = kindRecords.filter(r => ['QUEUED', 'WAITING_FOR_DO'].includes(r.status)).length;
  const failed = kindRecords.filter(r => ['FAILED', 'NEEDS_RESELECT'].includes(r.status)).length;
  const statusParts = [`${uploaded} tersimpan`];
  if (uploading) statusParts.push(`${uploading} mengunggah`);
  if (queued) statusParts.push(`${queued} siap diunggah`);
  if (failed) statusParts.push(`${failed} perlu tindakan`);
  count.textContent = `${files.length}${kind === 'picking' ? `/${MAX_PICKING_PHOTOS}` : ''} foto · ${statusParts.join(' · ')}`;
  previews.replaceChildren();

  files.forEach((file, index) => {
    const photoId = getPhotoId(file);
    const record = byId.get(photoId) || qcFileMeta.get(file) || {};
    const item = document.createElement('div');
    item.className = 'preview-item';
    if (record.blob && record.blob.size > 0) {
      const image = document.createElement('img');
      image.alt = record.fileName || file.name || `Foto ${index + 1}`;
      image.src = getQCPreviewUrl(file);
      item.appendChild(image);
    } else {
      const placeholder = document.createElement('div');
      placeholder.className = 'qc-photo-placeholder';
      placeholder.textContent = record.status === 'REGISTERED' ? 'DRIVE' : 'FILE';
      placeholder.style.cssText = 'height:88px;display:flex;align-items:center;justify-content:center;background:#eef1f4;color:#56606b;font-weight:700;border-radius:8px';
      item.appendChild(placeholder);
    }
    const status = document.createElement('small');
    status.textContent = getQCStatusLabel(record.status || 'QUEUED');
    status.style.color = record.status === 'REGISTERED' ? '#188038' : record.status === 'FAILED' || record.status === 'NEEDS_RESELECT' ? '#b3261e' : '#5f6368';
    const name = document.createElement('small');
    name.textContent = record.fileName || file.name || `Foto ${index + 1}`;
    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.textContent = '×';
    removeButton.setAttribute('aria-label', `Hapus ${name.textContent}`);
    removeButton.disabled = qcSubmitting || ['REGISTERED', 'UPLOADING', 'FAILED', 'NEEDS_RESELECT'].includes(record.status);
    removeButton.title = removeButton.disabled ? 'Foto sudah dicatat server atau perlu dicoba ulang; jangan hapus sebelum rekonsiliasi.' : 'Hapus foto dari antrean lokal';
    removeButton.addEventListener('click', async () => {
      if (qcSubmitting || removeButton.disabled) return;
      await qcDBDelete('photos', photoId);
      releaseQCPreviewUrl(file);
      photoState[kind] = photoState[kind].filter(f => getPhotoId(f) !== photoId);
      renderPhotos(kind);
      setQCProgress('Foto dihapus dari daftar dokumentasi lokal.', 'info');
    });
    item.append(status, removeButton, name);
    previews.append(item);
  });
}


// Coalesce rapid status changes from parallel workers into a single gallery redraw.
const qcPendingPhotoRenders = new Set();
let qcPhotoRenderFrame = 0;
function scheduleQCPhotoRender(kind) {
  qcPendingPhotoRenders.add(kind);
  if (qcPhotoRenderFrame) return;
  qcPhotoRenderFrame = window.requestAnimationFrame(async () => {
    qcPhotoRenderFrame = 0;
    const kinds = Array.from(qcPendingPhotoRenders);
    qcPendingPhotoRenders.clear();
    await Promise.all(kinds.map(name => renderPhotos(name).catch(error => {
      console.warn('[SANY QC] Photo gallery refresh deferred:', name, error);
    })));
  });
}

function buildQCPhotoFileRecord(file, kind, draft) {
  const photoId = getPhotoId(file);
  const mimeType = inferQCMimeType(file);
  return {
    photoId,
    localDraftId: draft.localDraftId,
    qcTransactionId: draft.qcTransactionId || '',
    ownerUid: String(currentLocalDraft && currentLocalDraft.ownerUid || inventoryUser.uid),
    kind,
    photoType: PHOTO_UPLOAD_TYPE[kind],
    fileName: file.name || `${photoId}.jpg`,
    mimeType,
    fileSize: Number(file.size || 0),
    originalFileName: file.name || `${photoId}.jpg`,
    originalMimeType: mimeType,
    originalFileSize: Number(file.size || 0),
    lastModified: Number(file.lastModified || Date.now()),
    // Keep the original file in IndexedDB for recovery and preview.
    blob: file,
    // The compressed upload copy is prepared once and reused for retries.
    uploadPrepared: false,
    uploadBlob: null,
    uploadFileName: '',
    uploadMimeType: '',
    uploadFileSize: 0,
    compressionApplied: false,
    compressionStatus: 'PENDING',
    compressionMs: 0,
    status: getQCFormValues().doNumber ? 'QUEUED' : 'WAITING_FOR_DO',
    fileId: '',
    fileUrl: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    error: ''
  };
}

async function addPhotos(kind, fileList) {
  if (qcSubmitting) return;
  const selected = Array.from(fileList || []);
  if (!selected.length) return;
  if (!inventoryUser) {
    setQCProgress('Login diperlukan sebelum memilih foto QC.', 'error');
    return;
  }
  const valid = [];
  const errors = [];
  selected.forEach(file => {
    const mime = inferQCMimeType(file);
    if (!SUPPORTED_PHOTO_MIME.test(mime)) errors.push(`${file.name}: format tidak didukung.`);
    else if (!file.size || file.size > MAX_QC_PHOTO_BYTES) errors.push(`${file.name}: ukuran melebihi batas awal 5 MB.`);
    else valid.push(file);
  });
  if (!valid.length) {
    setQCProgress(errors.join('\n') || 'Tidak ada foto yang dapat ditambahkan.', 'error');
    return;
  }
  try {
    const draft = await getCurrentLocalDraft();
    const existing = await getPhotosForCurrentDraft();
    const reselectQueue = existing.filter(r => r.kind === kind && r.status === 'NEEDS_RESELECT' && (!r.blob || !r.blob.size));
    const currentPicking = photoState.picking.length;
    const replaceablePicking = kind === 'picking' ? reselectQueue.length : 0;
    if (kind === 'picking' && currentPicking - replaceablePicking + valid.length > MAX_PICKING_PHOTOS) {
      const available = Math.max(0, MAX_PICKING_PHOTOS - (currentPicking - replaceablePicking));
      errors.push(`Maksimal 10 foto Picking List. Hanya ${available} foto yang dapat ditambahkan atau menggantikan foto yang belum tersedia.`);
      valid.splice(available);
    }

    for (const file of valid) {
      const replacement = reselectQueue.shift() || null;
      const record = buildQCPhotoFileRecord(file, kind, draft);
      if (replacement) {
        // Reuse the same Photo ID so replacing a missing local Blob retries the
        // existing server log row rather than creating another documentation item.
        const placeholderIndex = photoState[kind].findIndex(item => getPhotoId(item) === replacement.photoId);
        if (placeholderIndex >= 0) {
          releaseQCPreviewUrl(photoState[kind][placeholderIndex]);
          photoState[kind].splice(placeholderIndex, 1);
        }
        record.photoId = replacement.photoId;
        record.qcTransactionId = draft.qcTransactionId || replacement.qcTransactionId;
        qcFileIds.set(file, replacement.photoId);
      }
      await qcDBPut('photos', record);
      qcFileMeta.set(file, record);
      photoState[kind].push(file);
    }
    draft.lastActivityAt = new Date().toISOString();
    await qcDBPut('transactions', draft);
    await renderPhotos(kind);
    await updateQCSubmitAvailability();

    if (errors.length) setQCProgress(errors.join('\n'), 'warning');
    if (!getQCFormValues().doNumber) {
      setQCProgress('Foto tersimpan sementara di perangkat. Isi DO Number untuk memulai upload otomatis.', 'warning');
      return;
    }
    setQCProgress(`${valid.length} foto ditambahkan. Upload otomatis sedang dimulai...`, 'info');
    await startQCUploadPipeline(false);
    const remaining = (await getPhotosForCurrentDraft()).some(r => r.status === 'QUEUED' && r.blob && r.blob.size);
    if (remaining && !qcUploadRunnerPromise) await startQCUploadPipeline(false);
  } catch (error) {
    console.error('[SANY QC] Add photo failed:', error);
    setQCProgress('Foto belum dapat diproses: ' + (error.message || error), 'error');
  }
}

// Camera and file-selection buttons retain the original form controls.
document.querySelectorAll('[data-camera]').forEach(button => {
  button.addEventListener('click', () => {
    if (qcSubmitting) return;
    const kind = button.dataset.camera;
    if (kind === 'picking' && photoState.picking.length >= MAX_PICKING_PHOTOS) {
      setQCProgress('Foto Picking List sudah mencapai batas 10.', 'warning');
      return;
    }
    document.getElementById(`${kind}-camera`)?.click();
  });
});
document.querySelectorAll('[data-upload]').forEach(button => {
  button.addEventListener('click', () => {
    if (qcSubmitting) return;
    const kind = button.dataset.upload;
    if (kind === 'picking' && photoState.picking.length >= MAX_PICKING_PHOTOS) {
      setQCProgress('Foto Picking List sudah mencapai batas 10.', 'warning');
      return;
    }
    document.getElementById(`${kind}-upload`)?.click();
  });
});
['picking', 'part'].forEach(kind => {
  ['camera', 'upload'].forEach(source => {
    const input = document.getElementById(`${kind}-${source}`);
    if (!input) return;
    input.addEventListener('change', event => {
      const task = addPhotos(kind, event.target.files);
      qcPendingPhotoAddTasks.add(task);
      task.finally(() => {
        qcPendingPhotoAddTasks.delete(task);
      }).catch(error => {
        console.warn('[SANY QC] Photo selection task settled with error:', error);
      });
      event.target.value = '';
    });
  });
});

function fileToDataUrl(fileOrBlob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' && reader.result.includes(',')
      ? resolve(reader.result)
      : reject(new Error('Gagal membaca data foto.'));
    reader.onerror = () => reject(new Error('Tidak dapat membaca data foto.'));
    reader.onabort = () => reject(new Error('Pembacaan foto dibatalkan.'));
    reader.readAsDataURL(fileOrBlob);
  });
}

/** Limit simultaneous Canvas decodes so PDA memory/CPU is not overwhelmed. */
async function withQCCompressionSlot(task) {
  if (qcCompressionActive < QC_IMAGE_COMPRESSION.maxParallelPreparations) {
    qcCompressionActive++;
  } else {
    await new Promise(resolve => qcCompressionWaiters.push(resolve));
    // The released slot is handed directly to this waiter; active count stays unchanged.
  }
  try {
    return await task();
  } finally {
    const next = qcCompressionWaiters.shift();
    if (next) next();
    else qcCompressionActive = Math.max(0, qcCompressionActive - 1);
  }
}

function qcCompressedJpegName(originalName) {
  const name = String(originalName || 'qc-photo').trim() || 'qc-photo';
  const base = name.replace(/\.[^./\\]+$/, '') || 'qc-photo';
  return base + '.jpg';
}

/**
 * Prepare a Self Pickup-style JPEG upload artifact.
 * Profile: longest side <= 1600px, JPEG quality 0.72.
 * The source Blob is never modified and remains in IndexedDB.
 * If decoding/Canvas is unsupported (e.g. some HEIC browsers), or the result
 * does not save meaningful bytes, the original file is uploaded unchanged.
 */
async function createQCUploadArtifact(record) {
  const original = record.blob;
  const originalName = record.originalFileName || record.fileName || 'qc-photo';
  const originalMime = record.originalMimeType || record.mimeType || original.type || 'image/jpeg';
  const originalSize = Number(record.originalFileSize || record.fileSize || original.size || 0);
  const startedAt = performance.now();
  let bitmap = null;
  let canvas = null;

  const useOriginal = (reason, errorMessage = '') => ({
    blob: original,
    fileName: originalName,
    mimeType: originalMime,
    originalSize,
    uploadSize: originalSize,
    compressionApplied: false,
    compressionStatus: reason,
    compressionMs: Math.round(performance.now() - startedAt),
    compressionError: errorMessage
  });

  if (!QC_IMAGE_COMPRESSION.enabled || !/^image\//i.test(originalMime)) {
    return useOriginal('SKIPPED_UNSUPPORTED_TYPE');
  }

  try {
    if (typeof createImageBitmap !== 'function') {
      return useOriginal('FALLBACK_ORIGINAL', 'createImageBitmap tidak didukung browser.');
    }

    bitmap = await createImageBitmap(original);
    const maxSide = Math.max(bitmap.width, bitmap.height);
    if (!maxSide || !bitmap.width || !bitmap.height) {
      return useOriginal('FALLBACK_ORIGINAL', 'Dimensi foto tidak valid.');
    }

    const scale = Math.min(1, QC_IMAGE_COMPRESSION.maxDimension / maxSide);
    canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));

    const context = canvas.getContext('2d', { alpha: false });
    if (!context) return useOriginal('FALLBACK_ORIGINAL', 'Canvas 2D tidak tersedia.');

    // JPEG has no alpha channel; use white as a predictable background.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    const compressed = await new Promise((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Canvas gagal menghasilkan JPEG.')),
        'image/jpeg', QC_IMAGE_COMPRESSION.jpegQuality);
    });

    const savingBytes = originalSize - compressed.size;
    const requiredSaving = Math.max(
      QC_IMAGE_COMPRESSION.minimumSavingBytes,
      Math.round(originalSize * QC_IMAGE_COMPRESSION.minimumSavingRatio)
    );

    if (savingBytes < requiredSaving) {
      return useOriginal('SKIPPED_NOT_SMALLER_ENOUGH');
    }

    return {
      blob: compressed,
      fileName: qcCompressedJpegName(originalName),
      mimeType: 'image/jpeg',
      originalSize,
      uploadSize: compressed.size,
      compressionApplied: true,
      compressionStatus: 'COMPRESSED_JPEG_1600_Q72',
      compressionMs: Math.round(performance.now() - startedAt),
      compressionError: ''
    };
  } catch (error) {
    return useOriginal('FALLBACK_ORIGINAL', String(error.message || error));
  } finally {
    if (bitmap && typeof bitmap.close === 'function') bitmap.close();
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

async function prepareQCPhotoForUpload(record) {
  // Reuse the same prepared bytes after refresh/retry; do not recompress.
  if (record.uploadPrepared) {
    const cachedBlob = record.uploadBlob && record.uploadBlob.size ? record.uploadBlob : record.blob;
    return {
      blob: cachedBlob,
      fileName: record.uploadFileName || record.fileName,
      mimeType: record.uploadMimeType || record.mimeType,
      originalSize: Number(record.originalFileSize || record.fileSize || record.blob.size || 0),
      uploadSize: Number(record.uploadFileSize || cachedBlob.size || 0),
      compressionApplied: Boolean(record.compressionApplied),
      compressionStatus: record.compressionStatus || 'REUSED_PREPARED_FILE',
      compressionMs: 0,
      compressionError: ''
    };
  }

  const artifact = await withQCCompressionSlot(() => createQCUploadArtifact(record));
  record.uploadPrepared = true;
  record.uploadBlob = artifact.compressionApplied ? artifact.blob : null;
  record.uploadFileName = artifact.fileName;
  record.uploadMimeType = artifact.mimeType;
  record.uploadFileSize = artifact.uploadSize;
  record.compressionApplied = artifact.compressionApplied;
  record.compressionStatus = artifact.compressionStatus;
  record.compressionMs = artifact.compressionMs;
  record.compressionError = artifact.compressionError || '';
  await qcDBPut('photos', record);
  return artifact;
}

async function uploadOneQCPhoto(record) {
  const photoStartedAt = performance.now();
  if (!record.blob || !record.blob.size) {
    record.status = 'NEEDS_RESELECT';
    record.error = 'File asli tidak tersedia di perangkat ini. Pilih ulang foto.';
    record.updatedAt = new Date().toISOString();
    await qcDBPut('photos', record);
    return { ok: false, message: record.error, durationMs: Math.round(performance.now() - photoStartedAt) };
  }

  record.status = 'UPLOADING';
  record.updatedAt = new Date().toISOString();
  record.error = '';
  await qcDBPut('photos', record);
  scheduleQCPhotoRender(record.kind);

  let artifact = null;
  try {
    artifact = await prepareQCPhotoForUpload(record);
    if (!artifact.blob || !artifact.blob.size) throw new Error('File hasil persiapan upload kosong.');
    if (artifact.uploadSize > MAX_QC_PHOTO_BYTES) throw new Error('Ukuran foto setelah persiapan masih melebihi 5 MB.');

    const dataUrl = await fileToDataUrl(artifact.blob);
    const base64 = dataUrl.substring(dataUrl.indexOf(',') + 1);
    const uploadPayload = {
      photoId: record.photoId,
      qcTransactionId: currentLocalDraft.qcTransactionId,
      photoType: record.photoType,
      fileName: artifact.fileName,
      mimeType: artifact.mimeType,
      fileSize: artifact.uploadSize,
      base64: base64
    };

    let response = await callInventoryApi('UPLOAD_QC_PHOTO', uploadPayload);
    let upload = response.upload || {};
    // A retry that races an earlier in-flight request waits for the deterministic
    // Photo ID rather than creating a duplicate Drive file. Re-send identical bytes only.
    for (let attempt = 0; upload.inProgress && attempt < 4; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      response = await callInventoryApi('UPLOAD_QC_PHOTO', uploadPayload);
      upload = response.upload || {};
    }
    if (!upload.fileId || upload.status !== 'UPLOADED') throw new Error(upload.message || 'Backend belum mengonfirmasi File ID.');

    record.qcTransactionId = currentLocalDraft.qcTransactionId;
    record.status = 'REGISTERED';
    record.fileId = upload.fileId;
    record.fileUrl = upload.fileUrl || '';
    record.uploadedAt = new Date().toISOString();
    record.uploadedFileSize = Number(upload.fileSize || artifact.uploadSize);
    record.updatedAt = new Date().toISOString();
    record.error = '';
    await qcDBPut('photos', record);
    uploadedPhotoIds.add(record.photoId);

    const reductionPercent = artifact.originalSize > 0
      ? Math.max(0, Number(((artifact.originalSize - artifact.uploadSize) / artifact.originalSize * 100).toFixed(1)))
      : 0;
    console.info('[SANY QC] Photo upload completed', {
      photoId: record.photoId,
      originalFileName: record.originalFileName || record.fileName,
      uploadFileName: artifact.fileName,
      originalFileSize: artifact.originalSize,
      uploadFileSize: artifact.uploadSize,
      compressionApplied: artifact.compressionApplied,
      compressionStatus: artifact.compressionStatus,
      compressionMs: artifact.compressionMs,
      reductionPercent,
      clientTransport: response.__clientTransport || null
    });

    currentLocalDraft.lastActivityAt = new Date().toISOString();
    await qcDBPut('transactions', currentLocalDraft);
    scheduleQCPhotoRender(record.kind);
    return {
      ok: true,
      photoId: record.photoId,
      fileId: record.fileId,
      durationMs: Math.round(performance.now() - photoStartedAt),
      originalFileSize: artifact.originalSize,
      uploadFileSize: artifact.uploadSize,
      compressionApplied: artifact.compressionApplied,
      compressionMs: artifact.compressionMs,
      reductionPercent,
      clientTransport: response.__clientTransport || null
    };
  } catch (error) {
    record.status = 'FAILED';
    record.error = String(error.message || error).slice(0, 400);
    record.updatedAt = new Date().toISOString();
    await qcDBPut('photos', record);
    scheduleQCPhotoRender(record.kind);
    console.error('[SANY QC] Photo upload failed:', record.photoId, error);
    return {
      ok: false,
      photoId: record.photoId,
      message: record.error,
      durationMs: Math.round(performance.now() - photoStartedAt),
      originalFileSize: Number(record.originalFileSize || record.fileSize || 0),
      uploadFileSize: Number(record.uploadFileSize || record.fileSize || 0),
      compressionApplied: Boolean(record.compressionApplied),
      compressionMs: Number(record.compressionMs || 0)
    };
  }
}

function signalQCUploadQueueChange() {
  qcDynamicQueueVersion++;
  const waiters = Array.from(qcDynamicQueueWaiters);
  qcDynamicQueueWaiters.clear();
  waiters.forEach(wake => wake());
}

function waitForQCUploadQueueChange(timeoutMs) {
  return new Promise(resolve => {
    let timer = null;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      qcDynamicQueueWaiters.delete(finish);
      if (timer) window.clearTimeout(timer);
      resolve();
    };
    qcDynamicQueueWaiters.add(finish);
    timer = window.setTimeout(finish, Math.max(50, Number(timeoutMs) || 300));
  });
}

function enqueueQCUploadRecord(record) {
  if (!record || !record.photoId || !record.blob || !record.blob.size) return false;
  if (record.status !== 'QUEUED') return false;
  if (qcDynamicQueuedIds.has(record.photoId) || qcDynamicInFlightIds.has(record.photoId)) return false;
  qcDynamicQueuedIds.add(record.photoId);
  qcDynamicUploadQueue.push(record);
  signalQCUploadQueueChange();
  return true;
}

async function runQCUploadWorkers() {
  const queueStartedAt = performance.now();
  const stats = {
    photoCount: 0,
    succeeded: 0,
    failed: 0,
    totalBytes: 0,
    totalUploadedBytes: 0,
    compressionAppliedCount: 0,
    totalCompressionMs: 0,
    maxConcurrent: 0,
    totalPhotoDurationMs: 0,
    totalClientApiMs: 0,
    totalSubmitToMessageMs: 0,
    errors: []
  };
  qcDynamicQueueStats = stats;

  async function workerLoop(workerIndex) {
    while (true) {
      let record = null;
      while (qcDynamicUploadQueue.length && !record) {
        const candidate = qcDynamicUploadQueue.shift();
        if (!candidate) continue;
        qcDynamicQueuedIds.delete(candidate.photoId);
        if (qcDynamicInFlightIds.has(candidate.photoId)) continue;
        qcDynamicInFlightIds.add(candidate.photoId);
        record = candidate;
      }

      if (record) {
        qcDynamicActiveWorkers++;
        stats.photoCount++;
        stats.totalBytes += Number(record.fileSize || record.blob.size || 0);
        stats.maxConcurrent = Math.max(stats.maxConcurrent, qcDynamicActiveWorkers);
        signalQCUploadQueueChange();

        let result;
        try {
          result = await uploadOneQCPhoto(record);
        } catch (error) {
          result = { ok: false, photoId: record.photoId, message: String(error.message || error) };
        } finally {
          qcDynamicActiveWorkers = Math.max(0, qcDynamicActiveWorkers - 1);
          qcDynamicInFlightIds.delete(record.photoId);
          signalQCUploadQueueChange();
        }

        stats.totalPhotoDurationMs += Number(result.durationMs || 0);
        stats.totalCompressionMs += Number(result.compressionMs || 0);
        if (result.ok) {
          stats.succeeded++;
          stats.totalUploadedBytes += Number(result.uploadFileSize || record.fileSize || 0);
          if (result.compressionApplied) stats.compressionAppliedCount++;
          const transport = result.clientTransport || {};
          stats.totalClientApiMs += Number(transport.totalMs || 0);
          stats.totalSubmitToMessageMs += Number(transport.submitToMessageMs || 0);
        } else {
          stats.failed++;
          stats.errors.push(`${record.fileName}: ${result.message || 'Upload gagal.'}`);
        }

        if (!qcSubmitting) {
          setQCProgress(
            `Upload otomatis berjalan · ${stats.succeeded} tersimpan · ${qcDynamicActiveWorkers} sedang diproses · ${stats.failed} gagal`,
            stats.failed ? 'warning' : 'info'
          );
        }
        signalQCUploadQueueChange();
        continue;
      }

      // Workers remain available briefly so photos selected during active uploads
      // can immediately use a free slot instead of waiting for a selection group.
      const observedVersion = qcDynamicQueueVersion;
      if (qcDynamicActiveWorkers === 0) {
        await waitForQCUploadQueueChange(QC_QUEUE_IDLE_GRACE_MS);
        if (!qcDynamicUploadQueue.length && qcDynamicActiveWorkers === 0 &&
            qcDynamicQueueVersion === observedVersion) return;
      } else {
        await waitForQCUploadQueueChange(300);
      }
    }
  }

  // Keep a fixed ceiling of eight workers. Idle workers do not issue network
  // requests; they only wait for new IndexedDB records to be signalled.
  await Promise.all(Array.from({ length: QC_DRIVE_CONCURRENCY_DEFAULT }, (_, index) => workerLoop(index)));

  const durationMs = Math.round(performance.now() - queueStartedAt);
  console.info('[SANY QC] Upload queue completed', {
    queueModel: 'CONTINUOUS_DYNAMIC',
    photoCount: stats.photoCount,
    succeeded: stats.succeeded,
    failed: stats.failed,
    concurrencyLimit: QC_DRIVE_CONCURRENCY_DEFAULT,
    maxConcurrentObserved: stats.maxConcurrent,
    durationMs,
    totalOriginalBytes: stats.totalBytes,
    totalUploadedBytes: stats.totalUploadedBytes,
    bytesSaved: Math.max(0, stats.totalBytes - stats.totalUploadedBytes),
    reductionPercent: stats.totalBytes > 0
      ? Number((Math.max(0, stats.totalBytes - stats.totalUploadedBytes) / stats.totalBytes * 100).toFixed(1))
      : 0,
    compressionAppliedCount: stats.compressionAppliedCount,
    averageCompressionMs: stats.photoCount ? Math.round(stats.totalCompressionMs / stats.photoCount) : 0,
    averageQueueMsPerPhoto: stats.photoCount ? Math.round(durationMs / stats.photoCount) : 0,
    averagePhotoDurationMs: stats.photoCount ? Math.round(stats.totalPhotoDurationMs / stats.photoCount) : 0,
    averageClientApiMs: stats.succeeded ? Math.round(stats.totalClientApiMs / stats.succeeded) : 0,
    averageSubmitToMessageMs: stats.succeeded ? Math.round(stats.totalSubmitToMessageMs / stats.succeeded) : 0,
    errors: stats.errors
  });
  qcDynamicQueueStats = null;
  await Promise.all(['picking', 'part'].map(kind => renderPhotos(kind).catch(() => {})));
  await updateQCSubmitAvailability();
  return { succeeded: stats.succeeded, failed: stats.failed, errors: stats.errors, durationMs, totalBytes: stats.totalBytes };
}

async function startQCUploadPipeline(retryFailed) {
  if (!currentLocalDraft || !inventoryUser) return;
  const values = getQCFormValues();
  if (!values.doNumber) {
    setQCProgress('Foto tersimpan sementara di perangkat. Isi DO Number untuk mulai upload otomatis.', 'warning');
    await updateQCSubmitAvailability();
    return;
  }

  // Every call scans IndexedDB before checking the active runner. That lets new
  // photos join a pool that is already running instead of waiting for a new group.
  await ensureRemoteQCTransaction();
  const currentValues = getQCFormValues();
  if (currentValues.doNumber !== currentLocalDraft.doNumber || currentValues.pickingList !== currentLocalDraft.pickingList) {
    throw new Error('DO Number/Picking List berbeda dari transaksi yang sedang berjalan. Selesaikan transaksi ini terlebih dahulu.');
  }

  const all = await getPhotosForCurrentDraft();
  for (const record of all) {
    let changed = false;
    if (record.status === 'WAITING_FOR_DO') {
      record.status = 'QUEUED';
      changed = true;
    } else if (record.status === 'UPLOADING' && !qcDynamicInFlightIds.has(record.photoId)) {
      // A UPLOADING status without a live worker means the previous page/session
      // stopped before completing. Reuse the same Photo ID and recover safely.
      record.status = record.blob && record.blob.size ? 'QUEUED' : 'NEEDS_RESELECT';
      changed = true;
    } else if (retryFailed && ['FAILED', 'NEEDS_RESELECT'].includes(record.status) &&
               record.blob && record.blob.size) {
      record.status = 'QUEUED';
      record.error = '';
      changed = true;
    }
    if (changed) await qcDBPut('photos', record);
    if (record.status === 'QUEUED') enqueueQCUploadRecord(record);
  }

  // New selections may have joined the active dynamic pool during the scan.
  if (qcUploadRunnerPromise) {
    signalQCUploadQueueChange();
    return qcUploadRunnerPromise;
  }

  if (!qcDynamicUploadQueue.length) {
    const after = await getPhotosForCurrentDraft();
    const uploadedCount = after.filter(record => record.status === 'REGISTERED').length;
    const failedCount = after.filter(record => ['FAILED', 'NEEDS_RESELECT'].includes(record.status)).length;
    if (failedCount) setQCProgress(`${uploadedCount} foto tersimpan. ${failedCount} foto memerlukan tindakan.`, 'warning');
    else if (uploadedCount) setQCProgress(`${uploadedCount} foto sudah tersimpan di Drive. Transaksi siap difinalisasi.`, 'success');
    await updateQCSubmitAvailability();
    await refreshQCTransactionList();
    return { succeeded: 0, failed: failedCount, errors: [] };
  }

  qcUploadRunnerPromise = runQCUploadWorkers();
  try {
    const result = await qcUploadRunnerPromise;
    const allAfter = await getPhotosForCurrentDraft();
    const uploadedCount = allAfter.filter(record => record.status === 'REGISTERED').length;
    const failedCount = allAfter.filter(record => ['FAILED', 'NEEDS_RESELECT'].includes(record.status)).length;
    const pendingCount = allAfter.filter(record => ['QUEUED', 'UPLOADING', 'WAITING_FOR_DO'].includes(record.status)).length;

    if (failedCount) {
      setQCProgress(`${uploadedCount} foto sudah tersimpan. ${failedCount} foto gagal diunggah. Gunakan ULANGI FOTO GAGAL hanya untuk foto yang gagal.`, 'warning');
    } else if (pendingCount) {
      setQCProgress(`${uploadedCount} foto tersimpan. ${pendingCount} foto sedang menunggu slot upload.`, 'info');
    } else if (uploadedCount) {
      setQCProgress(`${uploadedCount} foto sudah tersimpan di Drive. Transaksi siap difinalisasi.`, 'success');
    }
    await updateQCSubmitAvailability();
    await refreshQCTransactionList();
    return result;
  } catch (error) {
    setQCProgress('Upload otomatis belum dapat dilanjutkan: ' + (error.message || error), 'error');
    throw error;
  } finally {
    qcUploadRunnerPromise = null;
    // Close the narrow race where a photo is added just as the idle workers exit.
    const leftovers = (await getPhotosForCurrentDraft().catch(() => []))
      .filter(record => record.status === 'QUEUED' && record.blob && record.blob.size);
    leftovers.forEach(enqueueQCUploadRecord);
    if (leftovers.length && getQCFormValues().doNumber) {
      window.setTimeout(() => startQCUploadPipeline(false).catch(error => {
        console.error('[SANY QC] Deferred queue restart failed:', error);
      }), 0);
    }
    await updateQCSubmitAvailability();
  }
}

async function waitForPendingQCPhotoAdds_() {
  // A camera/file picker may still be saving Blobs into IndexedDB while the
  // operator taps Save. Wait until those selection handlers have registered.
  while (qcPendingPhotoAddTasks.size) {
    await Promise.allSettled(Array.from(qcPendingPhotoAddTasks));
  }
}

/**
 * Drain all pending uploads before finalization. Existing in-flight workers are
 * awaited; queued/recovered records are started; failed records with a retained
 * Blob receive one automatic retry per Save attempt. No photo is uploaded twice
 * because the same Photo ID remains the idempotency key.
 */
async function waitForQCPhotoUploadsBeforeFinalize_() {
  let automaticRetryUsed = false;

  for (let pass = 0; pass < 8; pass++) {
    await waitForPendingQCPhotoAdds_();

    let records = await getPhotosForCurrentDraft();
    const needsReselect = records.filter(photo =>
      photo.status === 'NEEDS_RESELECT' ||
      (photo.status === 'FAILED' && (!photo.blob || !photo.blob.size))
    );
    if (needsReselect.length) {
      const label = `PILIH ULANG ${needsReselect.length} FOTO`;
      throw Object.assign(
        new Error(`${needsReselect.length} foto tidak tersedia di perangkat. Pilih ulang foto tersebut sebelum menyimpan transaksi.`),
        { retryLabel: label }
      );
    }

    const pending = records.filter(photo =>
      ['WAITING_FOR_DO', 'QUEUED', 'UPLOADING'].includes(photo.status)
    );
    if (pending.length) {
      if (!getQCFormValues().doNumber) {
        throw new Error('DO Number wajib diisi sebelum upload dapat diselesaikan.');
      }

      // Await an already-running dynamic worker pool first. If it has stopped,
      // startQCUploadPipeline will recover UPLOADING/QUEUED records and run them.
      if (qcUploadRunnerPromise) {
        await qcUploadRunnerPromise;
      } else {
        await startQCUploadPipeline(false);
      }
      continue;
    }

    const failed = records.filter(photo =>
      photo.status === 'FAILED' && photo.blob && photo.blob.size
    );
    if (failed.length) {
      if (automaticRetryUsed) {
        throw Object.assign(
          new Error(`${failed.length} foto masih gagal setelah percobaan ulang otomatis. Periksa koneksi lalu tekan SIMPAN TRANSAKSI untuk mencoba lagi.`),
          { retryLabel: `ULANGI ${failed.length} FOTO GAGAL` }
        );
      }
      automaticRetryUsed = true;
      setQCProgress(
        `Mengulang ${failed.length} foto yang gagal. Foto yang sudah tersimpan tidak diunggah ulang.`,
        'warning',
        true
      );
      await startQCUploadPipeline(true);
      continue;
    }

    records = await getPhotosForCurrentDraft();
    const incomplete = records.filter(photo => photo.status !== 'REGISTERED');
    if (incomplete.length) {
      throw new Error(`${incomplete.length} foto belum terkonfirmasi tersimpan di Drive.`);
    }
    return records;
  }

  throw new Error('Upload belum dapat diselesaikan setelah beberapa pemeriksaan. Foto yang sudah tersimpan tetap aman; coba lanjutkan kembali.');
}

async function submitQCForm(event) {
  event.preventDefault();
  if (qcSubmitting || qcSubmitPreflightRunning) return;
  if (!inventoryUser) {
    setQCProgress('Silakan login kembali.', 'error');
    showView('login-view');
    return;
  }

  const values = getQCFormValues();
  if (!values.doNumber) {
    setQCProgress('DO Number wajib diisi.', 'error');
    document.getElementById('do-number')?.focus();
    return;
  }

  // Quiet preflight: wait for any active camera/file selection to persist its
  // Blob. If a required photo category is missing, leave Save disabled without
  // displaying the long validation notice inside the form.
  let requiredPhotoSetReady = false;
  qcSubmitPreflightRunning = true;
  try {
    await waitForPendingQCPhotoAdds_();
    const preflightRecords = currentLocalDraft
      ? await getPhotosForCurrentDraft()
      : [];
    const hasPicking = preflightRecords.some(photo => photo.kind === 'picking' || photo.photoType === 'PICKING_LIST');
    const hasPart = preflightRecords.some(photo => photo.kind === 'part' || photo.photoType === 'PART');
    requiredPhotoSetReady = Boolean(hasPicking && hasPart);
  } finally {
    qcSubmitPreflightRunning = false;
  }
  if (!requiredPhotoSetReady) {
    hideMissingQCPhotoNotice_();
    await updateQCSubmitAvailability();
    return;
  }

  // Lock immediately on the first Save tap after both required photo categories
  // exist. Uploads may still be in progress; this submit waits for them automatically.
  qcSubmitting = true;
  let finalized = false;
  let retryLabel = 'COBA FINALISASI LAGI';
  let completedId = '';
  let progressTimer = null;
  let progressTickRunning = false;
  let submitStartedAt = Date.now();
  let submitPhase = 'UPLOAD';

  setQCFormInteractionLocked_(true);
  setQCSubmitBusy(true, 'MENYELESAIKAN TRANSAKSI...');
  setQCProgress('Menyelesaikan upload foto dan transaksi QC...', 'info', true);

  const updateSubmitProgress = async () => {
    if (progressTickRunning || !qcSubmitting) return;
    progressTickRunning = true;
    try {
      const records = await getPhotosForCurrentDraft();
      const total = records.length;
      const registered = records.filter(photo => photo.status === 'REGISTERED').length;
      const pending = records.filter(photo => ['WAITING_FOR_DO', 'QUEUED', 'UPLOADING'].includes(photo.status)).length;
      const failed = records.filter(photo => ['FAILED', 'NEEDS_RESELECT'].includes(photo.status)).length;
      const elapsedSeconds = Math.floor((Date.now() - submitStartedAt) / 1000);

      if (submitPhase === 'UPLOAD') {
        setQCProgress(
          `Menyelesaikan transaksi · ${registered}/${total} foto tersimpan · ${pending} diproses${failed ? ` · ${failed} perlu tindakan` : ''}.`,
          failed ? 'warning' : 'info',
          true
        );
      } else {
        setQCProgress(
          `${total} foto tersimpan. Sedang memfinalisasi transaksi QC (${elapsedSeconds} detik).`,
          'info',
          true
        );
      }
    } catch (error) {
      console.warn('[SANY QC] Submit progress refresh deferred:', error);
    } finally {
      progressTickRunning = false;
    }
  };

  try {
    // Start progress reporting immediately after the Save tap, including while
    // file-selection handlers are still persisting their Blobs or upload workers
    // are already running.
    await updateSubmitProgress();
    progressTimer = window.setInterval(updateSubmitProgress, 1500);

    await waitForPendingQCPhotoAdds_();
    if (!currentLocalDraft) {
      hideMissingQCPhotoNotice_();
      return;
    }

    // Validate photo categories from the durable local queue after any active
    // file-selection handlers have finished persisting their records.
    let initialRecords = await getPhotosForCurrentDraft();
    const initialPickingCount = initialRecords.filter(photo =>
      photo.kind === 'picking' || photo.photoType === 'PICKING_LIST'
    ).length;
    const initialPartCount = initialRecords.filter(photo =>
      photo.kind === 'part' || photo.photoType === 'PART'
    ).length;
    if (!initialPickingCount || !initialPartCount) {
      hideMissingQCPhotoNotice_();
      return;
    }
    if (initialPickingCount > MAX_PICKING_PHOTOS) {
      throw new Error('Maksimal 10 foto Picking List per transaksi.');
    }

    await updateLocalDraftFromForm();

    // Ensure the remote transaction exists before draining local/in-flight photos.
    await ensureRemoteQCTransaction();
    completedId = currentLocalDraft.qcTransactionId;
    if (!completedId) throw new Error('QC Transaction ID belum tersedia.');

    // One-click behavior: do not reject while photos are still uploading.
    // Wait for ongoing selection operations, drain the dynamic worker pool,
    // retry available failed photos once, then continue directly to finalization.
    const photos = await waitForQCPhotoUploadsBeforeFinalize_();

    const picking = photos.filter(photo => photo.photoType === 'PICKING_LIST' || photo.kind === 'picking').length;
    const part = photos.filter(photo => photo.photoType === 'PART' || photo.kind === 'part').length;
    if (!picking || !part) throw new Error('Minimal satu foto Picking List dan satu foto Item / Part wajib tersedia.');

    submitPhase = 'FINALIZE';
    await updateSubmitProgress();

    const response = await callInventoryApi('FINALIZE_QC_TRANSACTION', {
      qcTransactionId: completedId
    }, { timeoutMs: 120000 });

    const final = response.finalized || {};
    if (final.status !== 'FINALIZED') {
      throw new Error('Server belum mengonfirmasi status FINALIZED. Silakan periksa status transaksi.');
    }

    const total = Number(final.photoCount || photos.length);
    console.info('[SANY QC] Finalized', {
      qcTransactionId: completedId,
      photoCount: total,
      status: final.status,
      duplicate: Boolean(final.duplicate),
      timings: final.timings || null,
      clientTransport: response.__clientTransport || null,
      submitElapsedMs: Date.now() - submitStartedAt
    });

    await markLocalQCFinalizedAndShowSuccess(completedId, total);
    finalized = true;
  } catch (error) {
    console.error('[SANY QC] One-click submit failed:', error);

    // A lost response may still mean the backend committed. Reconcile before
    // presenting a retry action so the same QC Transaction ID is never finalized twice.
    let remoteStatus = '';
    let remotePhotoCount = 0;
    let remotePendingCount = 0;
    if (completedId) {
      try {
        const statusResponse = await callInventoryApi('GET_QC_TRANSACTION_STATUS', {
          qcTransactionId: completedId
        }, { timeoutMs: 20000 });
        const remote = statusResponse.detail || {};
        remoteStatus = String(remote.transaction && remote.transaction.status || '').toUpperCase();
        remotePhotoCount = Array.isArray(remote.photos)
          ? remote.photos.filter(photo => ['UPLOADED', 'SUCCESS'].includes(String(photo.status).toUpperCase())).length
          : 0;
        remotePendingCount = Array.isArray(remote.photos)
          ? remote.photos.filter(photo => !['UPLOADED', 'SUCCESS'].includes(String(photo.status).toUpperCase())).length
          : 0;
      } catch (statusError) {
        console.warn('[SANY QC] Unable to reconcile submit status:', statusError);
      }
    }

    if (remoteStatus === 'FINALIZED') {
      console.warn('[SANY QC] Server already finalized this transaction; restoring success view.', completedId);
      await markLocalQCFinalizedAndShowSuccess(
        completedId,
        remotePhotoCount || (await getPhotosForCurrentDraft()).length
      );
      finalized = true;
    } else {
      let localPhotos = [];
      try { localPhotos = await getPhotosForCurrentDraft(); } catch (_) {}
      const failedPhotos = localPhotos.filter(photo => photo.status === 'FAILED' && photo.blob && photo.blob.size);
      const missingPhotos = localPhotos.filter(photo =>
        photo.status === 'NEEDS_RESELECT' || (photo.status === 'FAILED' && (!photo.blob || !photo.blob.size))
      );
      const pendingPhotos = localPhotos.filter(photo => ['QUEUED', 'UPLOADING', 'WAITING_FOR_DO'].includes(photo.status));
      const hasPendingUploads = pendingPhotos.length > 0 || remotePendingCount > 0;

      if (error && error.retryLabel) retryLabel = error.retryLabel;
      else if (missingPhotos.length) retryLabel = `PILIH ULANG ${missingPhotos.length} FOTO`;
      else if (failedPhotos.length) retryLabel = `ULANGI ${failedPhotos.length} FOTO GAGAL`;
      else retryLabel = 'COBA FINALISASI LAGI';

      const detail = remoteStatus ? `Status server: ${remoteStatus}. ` : '';
      const safeMessage = error && error.message ? error.message : 'Terjadi gangguan komunikasi.';
      const missingRequiredPhotoSelection = /Pilih foto Picking List dan Item\s*\/\s*Part terlebih dahulu|Foto Picking List dan Item\s*\/\s*Part wajib ditambahkan/i.test(safeMessage);
      if (missingRequiredPhotoSelection) {
        hideMissingQCPhotoNotice_();
      } else {
        const nextAction = missingPhotos.length
          ? 'Pilih ulang foto yang tidak tersedia.'
          : failedPhotos.length
            ? 'Foto yang berhasil tetap aman. Tekan kembali tombol untuk mencoba ulang foto yang gagal dan menyelesaikan transaksi.'
            : hasPendingUploads
              ? 'Upload yang sedang berjalan akan dilanjutkan saat sistem aktif kembali.'
              : 'Coba finalisasi kembali. Foto yang sudah tersimpan tidak akan diunggah ulang.';

        setQCProgress(
          `${detail}${safeMessage} ${nextAction}`,
          hasPendingUploads ? 'info' : 'error',
          true
        );
      }
    }
  } finally {
    if (progressTimer) {
      window.clearInterval(progressTimer);
      progressTimer = null;
    }
    qcSubmitting = false;
    if (!finalized) {
      setQCFormInteractionLocked_(false);
      setQCSubmitBusy(false, retryLabel);
      await updateQCSubmitAvailability();
    }
    await renderPhotos('picking');
    await renderPhotos('part');
  }
}

async function markLocalQCFinalizedAndShowSuccess(qcTransactionId, photoCount) {
  // The backend FINALIZED status is authoritative. A local IndexedDB write
  // failure must not hide a transaction that the server has already committed.
  if (currentLocalDraft) {
    try {
      currentLocalDraft.status = 'FINALIZED';
      currentLocalDraft.finalizedAt = new Date().toISOString();
      await qcDBPut('transactions', currentLocalDraft);
    } catch (localStateError) {
      console.warn('[SANY QC] Server finalized; local status update will be recovered later:', localStateError);
    }
  }
  try {
    await clearCompletedQCForm();
  } catch (cleanupError) {
    console.warn('[SANY QC] Local queue cleanup deferred after finalization:', cleanupError);
    resetQCInMemoryState();
  }
  showQCFinalSuccess(qcTransactionId, photoCount);
}

// If the user selects photos before entering a DO Number, the Blob stays in
// IndexedDB. Once DO Number is completed, auto-upload begins without waiting
// for the final Save button.
document.getElementById('do-number')?.addEventListener('input', () => {
  updateQCSubmitAvailability().catch(error => console.warn('[SANY QC] Submit availability refresh deferred:', error));
});
document.getElementById('do-number')?.addEventListener('blur', async () => {
  if (!currentLocalDraft) return;
  await updateLocalDraftFromForm();
  await updateQCSubmitAvailability();
  if (getQCFormValues().doNumber) startQCUploadPipeline(false).catch(() => {});
});
document.getElementById('picking-list')?.addEventListener('change', () => updateLocalDraftFromForm().catch(() => {}));
document.getElementById('remarks')?.addEventListener('change', () => updateLocalDraftFromForm().catch(() => {}));

// Open transaction list: ADMIN sees all OPEN/STALE; PIC sees only owned records.
async function refreshQCTransactionList() {
  const container = document.getElementById('qc-open-transactions-list');
  const panel = document.getElementById('dashboard-qc-open-panel');
  const countNode = document.getElementById('qc-open-transactions-count');
  if (!container || !panel) return;
  if (!inventoryUser) {
    panel.hidden = true;
    container.replaceChildren();
    if (countNode) countNode.textContent = '0';
    return;
  }

  const refreshButton = document.getElementById('qc-refresh-transactions');
  if (refreshButton) refreshButton.disabled = true;
  if (!panel.hidden) container.textContent = 'Memuat transaksi...';

  try {
    const response = await callInventoryApi('LIST_OPEN_QC_TRANSACTIONS', {});
    const transactions = Array.isArray(response.transactions) ? response.transactions : [];
    container.replaceChildren();

    // Keep the dashboard clean when there is nothing to resume.
    if (!transactions.length) {
      panel.hidden = true;
      if (countNode) countNode.textContent = '0';
      return;
    }

    panel.hidden = false;
    if (countNode) countNode.textContent = String(transactions.length);

    transactions.forEach(tx => {
      const card = document.createElement('div');
      card.className = 'qc-open-transaction-card';

      const top = document.createElement('div');
      top.className = 'qc-open-transaction-top';
      const title = document.createElement('strong');
      title.textContent = tx.qcTransactionId;
      const status = document.createElement('span');
      status.className = `qc-open-status ${String(tx.status || '').toLowerCase()}`;
      status.textContent = tx.status || 'OPEN';
      top.append(title, status);

      const details = document.createElement('p');
      details.className = 'qc-open-transaction-meta';
      const counts = tx.photoCounts || {};
      details.textContent = `DO: ${tx.doNumber} · PL: ${tx.pickingList || '-'} · Foto PL: ${counts.pickingList || 0} · Part: ${counts.part || 0} · PIC: ${tx.ownerEmail || '-'}`;

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button button-outline qc-resume-button';
      button.textContent = 'LANJUTKAN TRANSAKSI';
      button.addEventListener('click', async () => {
        button.disabled = true;
        button.textContent = 'MEMBUKA...';
        try {
          await loadQCTransaction(tx.qcTransactionId);
        } catch (error) {
          button.disabled = false;
          button.textContent = 'LANJUTKAN TRANSAKSI';
          window.alert(error.message || 'Transaksi belum dapat dibuka.');
        }
      });

      card.append(top, details, button);
      container.appendChild(card);
    });
  } catch (error) {
    container.replaceChildren();
    const message = document.createElement('p');
    message.className = 'qc-open-load-error';
    message.textContent = 'Daftar transaksi belum dapat dimuat. Tekan REFRESH untuk mencoba lagi.';
    container.appendChild(message);
    panel.hidden = false;
    if (countNode) countNode.textContent = '—';
    console.error('[SANY QC] Unable to refresh open transactions:', error);
  } finally {
    if (refreshButton) refreshButton.disabled = false;
  }
}

async function loadQCTransaction(qcId) {
  if (currentLocalDraft && currentLocalDraft.qcTransactionId && currentLocalDraft.qcTransactionId !== qcId) {
    const currentPhotos = await getPhotosForCurrentDraft();
    if (currentPhotos.some(p => !['REGISTERED'].includes(p.status))) {
      throw new Error('Selesaikan atau finalisasi transaksi QC yang sedang aktif sebelum membuka transaksi lain.');
    }
  }
  const response = await callInventoryApi('GET_QC_TRANSACTION_STATUS', { qcTransactionId: qcId });
  const detail = response.detail;
  const tx = detail.transaction;
  if (!tx) throw new Error('Detail transaksi tidak ditemukan.');

  const oldDraft = currentLocalDraft;
  if (oldDraft && oldDraft.localDraftId !== tx.draftId) {
    const oldPhotos = await getPhotosForCurrentDraft();
    if (!oldPhotos.some(p => !['REGISTERED'].includes(p.status))) await clearLocalQCDraft(oldDraft.localDraftId);
  }
  currentLocalDraft = {
    localDraftId: tx.draftId,
    ownerUid: tx.ownerUid,
    ownerEmail: tx.ownerEmail,
    doNumber: tx.doNumber,
    pickingList: tx.pickingList,
    remarks: tx.remarks,
    qcTransactionId: tx.qcTransactionId,
    status: tx.status,
    createdAt: tx.createdAt,
    lastActivityAt: new Date().toISOString()
  };
  await qcDBPut('transactions', currentLocalDraft);
  pendingQCTransaction = tx;
  document.getElementById('do-number').value = tx.doNumber || '';
  document.getElementById('picking-list').value = tx.pickingList || '';
  document.getElementById('remarks').value = tx.remarks || '';
  lockQCTransactionFields(true);

  photoState.picking.forEach(releaseQCPreviewUrl);
  photoState.part.forEach(releaseQCPreviewUrl);
  photoState.picking = [];
  photoState.part = [];
  uploadedPhotoIds.clear();

  const existingLocal = await getPhotosForCurrentDraft();
  const serverPhotoIds = new Set((detail.photos || []).map(p => p.photoId));
  for (const serverPhoto of (detail.photos || [])) {
    const local = existingLocal.find(p => p.photoId === serverPhoto.photoId);
    const record = local || {
      photoId: serverPhoto.photoId,
      localDraftId: tx.draftId,
      qcTransactionId: tx.qcTransactionId,
      ownerUid: tx.ownerUid,
      kind: serverPhoto.photoType === 'PICKING_LIST' ? 'picking' : 'part',
      photoType: serverPhoto.photoType,
      fileName: serverPhoto.fileName || serverPhoto.photoId,
      mimeType: serverPhoto.mimeType || 'image/jpeg',
      fileSize: Number(serverPhoto.fileSize || 0),
      lastModified: Date.now(),
      blob: null,
      status: ['UPLOADED', 'SUCCESS'].includes(serverPhoto.status) ? 'REGISTERED' : 'NEEDS_RESELECT',
      fileId: serverPhoto.fileId || '',
      fileUrl: serverPhoto.fileUrl || '',
      uploadedAt: serverPhoto.uploadedAt || '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      error: ''
    };
    if (local) {
      record.qcTransactionId = tx.qcTransactionId;
      if (['UPLOADED', 'SUCCESS'].includes(serverPhoto.status)) {
        record.status = 'REGISTERED';
        record.fileId = serverPhoto.fileId;
        record.fileUrl = serverPhoto.fileUrl;
      } else if (!record.blob || !record.blob.size) {
        record.status = 'NEEDS_RESELECT';
      }
    }
    await qcDBPut('photos', record);
    const file = record.blob && record.blob.size
      ? new File([record.blob], record.fileName, { type: record.mimeType, lastModified: record.lastModified || Date.now() })
      : new File([], record.fileName, { type: record.mimeType, lastModified: Date.now() });
    qcFileIds.set(file, record.photoId);
    qcFileMeta.set(file, record);
    photoState[record.kind].push(file);
    if (record.status === 'REGISTERED') uploadedPhotoIds.add(record.photoId);
  }
  // A local record marked REGISTERED must be checked against the server log.
  // If the server has no matching Photo ID, queue the local Blob again rather
  // than letting a stale local status block or falsely pass finalization.
  for (const record of existingLocal) {
    if (!serverPhotoIds.has(record.photoId)) {
      if (!record.blob || !record.blob.size) record.status = 'NEEDS_RESELECT';
      else if (['REGISTERED', 'UPLOADING', 'WAITING_FOR_DO'].includes(record.status)) record.status = 'QUEUED';
      record.qcTransactionId = tx.qcTransactionId;
      await qcDBPut('photos', record);
    }
  }
  // Retain local photo blobs that have not yet reached the server.
  for (const record of existingLocal) {
    if (localIds.has(record.photoId) && !(detail.photos || []).some(p => p.photoId === record.photoId)) {
      const file = record.blob && record.blob.size
        ? new File([record.blob], record.fileName, { type: record.mimeType, lastModified: record.lastModified || Date.now() })
        : new File([], record.fileName, { type: record.mimeType });
      qcFileIds.set(file, record.photoId);
      qcFileMeta.set(file, record);
      photoState[record.kind].push(file);
    }
  }
  await renderPhotos('picking');
  await renderPhotos('part');
  showView('qc-view');
  await updateQCSubmitAvailability();
  setQCProgress(`Melanjutkan ${qcId}. Foto yang belum selesai akan diperiksa dan dilanjutkan dari IndexedDB.`, 'info');
  const remaining = (await getPhotosForCurrentDraft()).filter(p => ['QUEUED', 'FAILED', 'UPLOADING'].includes(p.status) && p.blob && p.blob.size);
  if (remaining.length) startQCUploadPipeline(true).catch(() => {});
}

async function restoreQCSessionForCurrentUser() {
  if (!inventoryUser || !inventoryUser.uid) return;
  await openQCQueueDB();
  await requestQCPersistentStorage();
  const all = await qcDBGetAll('transactions');
  const drafts = all.filter(t => t.ownerUid === String(inventoryUser.uid) && t.status !== 'FINALIZED')
    .sort((a, b) => String(b.lastActivityAt || '').localeCompare(String(a.lastActivityAt || '')));
  if (!drafts.length) return;
  const draft = drafts[0];
  currentLocalDraft = draft;
  document.getElementById('do-number').value = draft.doNumber || '';
  document.getElementById('picking-list').value = draft.pickingList || '';
  document.getElementById('remarks').value = draft.remarks || '';
  pendingQCTransaction = draft.qcTransactionId ? { qcTransactionId: draft.qcTransactionId, status: draft.status } : null;
  lockQCTransactionFields(Boolean(draft.qcTransactionId));
  const records = await getPhotosForCurrentDraft();
  photoState.picking = [];
  photoState.part = [];
  uploadedPhotoIds.clear();
  for (const record of records) {
    if (record.status === 'UPLOADING') record.status = record.blob && record.blob.size ? 'QUEUED' : 'NEEDS_RESELECT';
    if (record.status !== 'REGISTERED' && (!record.blob || !record.blob.size)) record.status = 'NEEDS_RESELECT';
    if (record.status === 'REGISTERED') uploadedPhotoIds.add(record.photoId);
    const file = record.blob && record.blob.size
      ? new File([record.blob], record.fileName, { type: record.mimeType, lastModified: record.lastModified || Date.now() })
      : new File([], record.fileName, { type: record.mimeType || 'image/jpeg' });
    qcFileIds.set(file, record.photoId);
    qcFileMeta.set(file, record);
    photoState[record.kind].push(file);
    await qcDBPut('photos', record);
  }
  await renderPhotos('picking');
  await renderPhotos('part');
  if (draft.qcTransactionId) {
    try {
      const response = await callInventoryApi('GET_QC_TRANSACTION_STATUS', { qcTransactionId: draft.qcTransactionId });
      if (response.detail && response.detail.transaction && response.detail.transaction.status === 'FINALIZED') {
        await clearLocalQCDraft(draft.localDraftId);
        photoState.picking.forEach(releaseQCPreviewUrl);
        photoState.part.forEach(releaseQCPreviewUrl);
        photoState.picking = [];
        photoState.part = [];
        uploadedPhotoIds.clear();
        currentLocalDraft = null;
        pendingQCTransaction = null;
        lockQCTransactionFields(false);
        ['do-number', 'picking-list', 'remarks'].forEach(id => {
          const input = document.getElementById(id);
          if (input) input.value = '';
        });
        await renderPhotos('picking');
        await renderPhotos('part');
        showQCFinalSuccess(draft.qcTransactionId, (response.detail.photos || []).length || records.length);
        refreshQCTransactionList();
        return;
      }
      const serverPhotos = response.detail.photos || [];
      const serverPhotoIds = new Set(serverPhotos.map(p => p.photoId));
      for (const p of serverPhotos) {
        let local = await qcDBGet('photos', p.photoId);
        if (!local) {
          local = {
            photoId: p.photoId, localDraftId: draft.localDraftId, qcTransactionId: draft.qcTransactionId,
            ownerUid: draft.ownerUid, kind: p.photoType === 'PICKING_LIST' ? 'picking' : 'part',
            photoType: p.photoType, fileName: p.fileName || p.photoId, mimeType: p.mimeType || 'image/jpeg',
            fileSize: Number(p.fileSize || 0), lastModified: Date.now(), blob: null,
            status: ['UPLOADED', 'SUCCESS'].includes(p.status) ? 'REGISTERED' : 'NEEDS_RESELECT',
            fileId: p.fileId || '', fileUrl: p.fileUrl || '', uploadedAt: p.uploadedAt || '',
            createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), error: ''
          };
          await qcDBPut('photos', local);
          const placeholder = new File([], local.fileName, { type: local.mimeType });
          qcFileIds.set(placeholder, local.photoId);
          qcFileMeta.set(placeholder, local);
          photoState[local.kind].push(placeholder);
        } else if (['UPLOADED', 'SUCCESS'].includes(p.status)) {
          local.status = 'REGISTERED'; local.fileId = p.fileId; local.fileUrl = p.fileUrl;
          await qcDBPut('photos', local);
          uploadedPhotoIds.add(p.photoId);
        } else if (!local.blob || !local.blob.size) {
          local.status = 'NEEDS_RESELECT';
          await qcDBPut('photos', local);
        }
      }
      const localAfterReconcile = await getPhotosForCurrentDraft();
      for (const local of localAfterReconcile) {
        if (!serverPhotoIds.has(local.photoId)) {
          if (!local.blob || !local.blob.size) local.status = 'NEEDS_RESELECT';
          else if (['REGISTERED', 'UPLOADING', 'WAITING_FOR_DO'].includes(local.status)) local.status = 'QUEUED';
          await qcDBPut('photos', local);
        }
      }
    } catch (error) {
      console.warn('[SANY QC] Server status reconciliation deferred:', error);
    }
    const pending = (await getPhotosForCurrentDraft()).filter(p => ['QUEUED', 'FAILED'].includes(p.status) && p.blob && p.blob.size);
    if (pending.length) startQCUploadPipeline(true).catch(() => {});
  } else if (draft.doNumber) {
    const pending = (await getPhotosForCurrentDraft()).filter(p => ['QUEUED', 'WAITING_FOR_DO'].includes(p.status) && p.blob && p.blob.size);
    if (pending.length) startQCUploadPipeline(false).catch(() => {});
  }
  setQCProgress(`Draft QC dipulihkan dari perangkat. ${records.length} foto ditemukan.`, 'success');
  await updateQCSubmitAvailability();
}

if (qcForm) {
  qcSubmitButton = qcForm.querySelector('button[type="submit"], input[type="submit"]');
  qcForm.addEventListener('submit', submitQCForm);
  updateQCSubmitAvailability().catch(error => console.warn('[SANY QC] Initial submit availability refresh deferred:', error));
}

document.getElementById('qc-new-transaction-btn')?.addEventListener('click', startNewQCTransactionView);
document.getElementById('qc-refresh-transactions')?.addEventListener('click', refreshQCTransactionList);

// Keep queue in local storage if the page is refreshed or closed. No background
// upload is promised after the browser is fully closed; resume occurs on reopen.
window.addEventListener('beforeunload', event => {
  if (currentLocalDraft && (qcUploadRunnerPromise || !['FINALIZED'].includes(currentLocalDraft.status))) {
    event.preventDefault();
    event.returnValue = '';
  }
});

openQCQueueDB().then(() => requestQCPersistentStorage()).catch(error => {
  console.error('[SANY QC] IndexedDB unavailable:', error);
});


// ==========================================
// 18. PDA LASER SCANNER
// ==========================================

// Laser PDA diharapkan mengirim hasil scan
// ke kolom input yang sedang fokus.
//
// Syarat:
// Scanner dikonfigurasi sebagai HID / Keyboard Wedge.
//
// Tidak ada kamera barcode scanner pada Inventory.
// Kamera hanya untuk dokumentasi QC.

console.log(
  'SANY INVENTORY SYSTEM FRONTEND INITIALIZED - QC ONE-CLICK FINALIZE 2.1.1'
);
