
'use strict';

/**
 * SANY INVENTORY SYSTEM
 * FRONTEND APPLICATION
 * Version 1.8.0 — API Transport Diagnostics (keeps v1.7 upload engine)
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

function callInventoryApi(action, data = {}) {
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
        }, INVENTORY_API_TIMEOUT_MS);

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
// 11. QC PHOTO STATE + UPLOAD CONFIGURATION
// ==========================================

const photoState = {
  picking: [],
  part: []
};

const MAX_PICKING_PHOTOS = 10;
const SUPPORTED_PHOTO_MIME = /^image\/(jpeg|png|webp|heic|heif)$/i;
const PHOTO_UPLOAD_TYPE = {
  picking: 'PICKING_LIST',
  part: 'PART'
};

// Parallel Drive upload profile v1.6.0. One API request can carry up to 24 photos;
// backend uploads Drive files in parallel groups while writing Sheets once.
const QC_BATCH_MAX_FILES = 24;
const QC_DRIVE_CONCURRENCY_OPTIONS = [4, 6, 8];
const QC_DRIVE_CONCURRENCY_DEFAULT = 8;
const QC_BATCH_TARGET_BYTES = 9 * 1024 * 1024;

// Adaptive compression profile. Original files remain untouched in browser state.
const QC_IMAGE_MAX_EDGE = 2048;
const QC_IMAGE_JPEG_QUALITY = 0.86;
const QC_IMAGE_COMPRESS_THRESHOLD = 450 * 1024;

// Photo ID stabil selama sesi halaman ini. Jika request timeout,
// retry akan menggunakan Photo ID yang sama (idempotent di backend).
const photoIds = new WeakMap();
const previewUrls = new WeakMap();
const uploadedPhotoIds = new Set();
// Track only Photo IDs that need backend recovery lookup after a failed/uncertain attempt.
const qcRetryPhotoIds = new Set();

let pendingQCTransaction = null;
let qcSubmitting = false;
let qcCreationUncertain = false;

function getPhotoId(file) {
  if (!photoIds.has(file)) {
    photoIds.set(
      file,
      'photo-' + createRequestId().replace(/[^A-Za-z0-9_-]/g, '')
    );
  }

  return photoIds.get(file);
}

function getPreviewUrl(file) {
  if (!previewUrls.has(file)) {
    previewUrls.set(file, URL.createObjectURL(file));
  }

  return previewUrls.get(file);
}

function releasePreviewUrl(file) {
  const url = previewUrls.get(file);
  if (url) URL.revokeObjectURL(url);
  previewUrls.delete(file);
}


// ==========================================
// 12. QC UPLOAD STATUS UI
// ==========================================

const qcForm = document.getElementById('qc-form');
let qcProgressElement = null;
let qcSubmitButton = null;
let qcControlState = [];
let qcSubmitOriginalLabel = '';

function ensureQCProgressElement() {
  if (!qcForm) return null;
  if (qcProgressElement && qcProgressElement.isConnected) {
    return qcProgressElement;
  }

  qcProgressElement = document.createElement('div');
  qcProgressElement.id = 'qc-upload-progress';
  qcProgressElement.setAttribute('role', 'status');
  qcProgressElement.setAttribute('aria-live', 'polite');
  qcProgressElement.style.cssText = [
    'display:none',
    'margin:16px 0',
    'padding:14px',
    'border:1px solid #d7dce2',
    'border-radius:10px',
    'background:#f7f8fa',
    'color:#222',
    'font-size:14px',
    'line-height:1.5',
    'white-space:pre-wrap'
  ].join(';');

  qcSubmitButton = qcForm.querySelector(
    'button[type="submit"], input[type="submit"]'
  );

  if (qcSubmitButton && qcSubmitButton.parentNode) {
    qcSubmitButton.parentNode.insertBefore(
      qcProgressElement,
      qcSubmitButton
    );
  } else {
    qcForm.appendChild(qcProgressElement);
  }

  return qcProgressElement;
}

function ensureQCDriveConcurrencyControl() {
  if (!qcForm) return null;

  let wrapper = document.getElementById('qc-drive-concurrency-control');
  if (wrapper && wrapper.isConnected) return wrapper;

  wrapper = document.createElement('div');
  wrapper.id = 'qc-drive-concurrency-control';
  wrapper.style.cssText = [
    'display:flex',
    'flex-wrap:wrap',
    'align-items:center',
    'gap:8px 12px',
    'margin:12px 0',
    'padding:10px 12px',
    'border:1px solid #d7dce2',
    'border-radius:10px',
    'background:#f7f8fa',
    'font-size:13px'
  ].join(';');

  const label = document.createElement('label');
  label.htmlFor = 'qc-drive-concurrency';
  label.textContent = 'Drive upload concurrency';
  label.style.cssText = 'font-weight:600;color:#333';

  const select = document.createElement('select');
  select.id = 'qc-drive-concurrency';
  select.name = 'qcDriveConcurrency';
  select.style.cssText = [
    'min-width:150px',
    'padding:7px 9px',
    'border:1px solid #c7cbd1',
    'border-radius:7px',
    'background:#fff',
    'color:#222'
  ].join(';');

  QC_DRIVE_CONCURRENCY_OPTIONS.forEach(value => {
    const option = document.createElement('option');
    option.value = String(value);
    option.textContent = value === 8
      ? '8 — baseline (default)'
      : `${value} — benchmark`;
    select.appendChild(option);
  });
  select.value = String(QC_DRIVE_CONCURRENCY_DEFAULT);

  const hint = document.createElement('small');
  hint.textContent = 'Benchmark: 4, 6, dan 8; masing-masing 5 transaksi QC terpisah dengan 24 foto yang sama. Ikuti urutan di README dan jangan jalankan tes bersamaan.';
  hint.style.cssText = 'flex-basis:100%;color:#666;line-height:1.4';

  wrapper.appendChild(label);
  wrapper.appendChild(select);
  wrapper.appendChild(hint);

  if (qcSubmitButton && qcSubmitButton.parentNode) {
    qcSubmitButton.parentNode.insertBefore(wrapper, qcSubmitButton);
  } else {
    qcForm.appendChild(wrapper);
  }

  return wrapper;
}

function getQCDriveConcurrency() {
  const select = document.getElementById('qc-drive-concurrency');
  const value = Number(select && select.value ? select.value : QC_DRIVE_CONCURRENCY_DEFAULT);
  return QC_DRIVE_CONCURRENCY_OPTIONS.includes(value)
    ? value
    : QC_DRIVE_CONCURRENCY_DEFAULT;
}

function setQCProgress(message, state = 'info') {
  const element = ensureQCProgressElement();
  if (!element) return;

  element.style.display = 'block';
  element.textContent = message;
  element.style.borderColor =
    state === 'error' ? '#d93025' :
    state === 'success' ? '#188038' : '#d7dce2';
  element.style.background =
    state === 'error' ? '#fce8e6' :
    state === 'success' ? '#e6f4ea' : '#f7f8fa';
}

function setQCFormBusy(busy, label = '') {
  if (!qcForm) return;

  if (busy) {
    qcControlState = [...qcForm.querySelectorAll('input, button, select, textarea')]
      .map(control => ({ control, disabled: control.disabled }));

    qcControlState.forEach(item => {
      item.control.disabled = true;
    });

    if (qcSubmitButton) {
      if (qcSubmitButton.tagName === 'INPUT') {
        qcSubmitOriginalLabel = qcSubmitButton.value;
        qcSubmitButton.value = label || 'MENGUNGGAH...';
      } else {
        qcSubmitOriginalLabel = qcSubmitButton.textContent;
        qcSubmitButton.textContent = label || 'MENGUNGGAH...';
      }
    }

  } else {
    qcControlState.forEach(item => {
      item.control.disabled = item.disabled;
    });
    qcControlState = [];

    if (qcSubmitButton && qcSubmitOriginalLabel) {
      if (qcSubmitButton.tagName === 'INPUT') {
        qcSubmitButton.value = qcSubmitOriginalLabel;
      } else {
        qcSubmitButton.textContent = qcSubmitOriginalLabel;
      }
    }
    qcSubmitOriginalLabel = '';
  }
}


// ==========================================
// 13. PHOTO PREVIEW
// ==========================================

function renderPhotos(kind) {
  const files = photoState[kind];
  const count = document.getElementById(`${kind}-count`);
  const previews = document.getElementById(`${kind}-previews`);

  if (!count || !previews) return;

  const uploadedCount = files.filter(file =>
    uploadedPhotoIds.has(getPhotoId(file))
  ).length;

  count.textContent = kind === 'picking'
    ? `${files.length}/${MAX_PICKING_PHOTOS} foto dipilih · ${uploadedCount} berhasil`
    : `${files.length} foto dipilih · ${uploadedCount} berhasil`;

  previews.replaceChildren();

  files.forEach((file, index) => {
    const item = document.createElement('div');
    item.className = 'preview-item';

    const image = document.createElement('img');
    image.alt = file.name || `Foto ${index + 1}`;
    image.src = getPreviewUrl(file);

    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.textContent = '×';
    removeButton.setAttribute(
      'aria-label',
      `Hapus ${file.name || `foto ${index + 1}`}`
    );

    const isUploaded = uploadedPhotoIds.has(getPhotoId(file));
    removeButton.disabled = isUploaded || qcSubmitting;
    removeButton.title = isUploaded
      ? 'Foto sudah tersimpan dan tidak dapat dihapus dari transaksi.'
      : 'Hapus foto';

    removeButton.addEventListener('click', () => {
      if (uploadedPhotoIds.has(getPhotoId(file)) || qcSubmitting) return;
      releasePreviewUrl(file);
      files.splice(index, 1);
      renderPhotos(kind);
    });

    const name = document.createElement('small');
    name.textContent = isUploaded
      ? `${file.name} · TERUPLOAD`
      : (file.name || `Foto ${index + 1}`);

    item.append(image, removeButton, name);
    previews.append(item);
  });
}


// ==========================================
// 14. ADD PHOTO
// ==========================================

function addPhotos(kind, fileList) {
  const selected = [...fileList];
  const incoming = selected.filter(file =>
    SUPPORTED_PHOTO_MIME.test(file.type || '')
  );
  const unsupportedCount = selected.length - incoming.length;

  if (unsupportedCount > 0) {
    alert(
      `${unsupportedCount} file tidak ditambahkan. Format yang didukung: JPEG, PNG, WEBP, HEIC, dan HEIF.`
    );
  }

  if (kind === 'picking') {
    const remaining = MAX_PICKING_PHOTOS - photoState.picking.length;

    if (incoming.length > remaining) {
      alert(
        `Maksimal 10 foto Picking List. Slot tersisa: ${Math.max(0, remaining)}.`
      );
    }

    photoState.picking.push(
      ...incoming.slice(0, Math.max(0, remaining))
    );
  } else {
    // Foto PART tidak dibatasi jumlahnya oleh frontend.
    photoState.part.push(...incoming);
  }

  renderPhotos(kind);
}


// ==========================================
// 15. CAMERA BUTTON
// ==========================================

document.querySelectorAll('[data-camera]').forEach(button => {
  button.addEventListener('click', () => {
    const kind = button.dataset.camera;

    if (
      kind === 'picking' &&
      photoState.picking.length >= MAX_PICKING_PHOTOS
    ) {
      alert('Photo Picking List sudah mencapai batas 10 foto.');
      return;
    }

    const input = document.getElementById(`${kind}-camera`);
    if (input) input.click();
  });
});


// ==========================================
// 16. UPLOAD FILE BUTTON
// ==========================================

document.querySelectorAll('[data-upload]').forEach(button => {
  button.addEventListener('click', () => {
    const kind = button.dataset.upload;
    const input = document.getElementById(`${kind}-upload`);
    if (input) input.click();
  });
});


// ==========================================
// 17. PHOTO INPUT EVENTS
// ==========================================

['picking', 'part'].forEach(kind => {
  ['camera', 'upload'].forEach(source => {
    const input = document.getElementById(`${kind}-${source}`);
    if (!input) return;

    input.addEventListener('change', event => {
      addPhotos(kind, event.target.files);
      event.target.value = '';
    });
  });
});


// ==========================================
// 18. FILE READER + PHOTO UPLOAD
// ==========================================

function fileToDataUrl(fileOrBlob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => {
      if (typeof reader.result !== 'string' || !reader.result.includes(',')) {
        reject(new Error('Gagal membaca data foto.'));
        return;
      }
      resolve(reader.result);
    };

    reader.onerror = () => reject(new Error('Tidak dapat membaca data foto.'));
    reader.onabort = () => reject(new Error('Pembacaan foto dibatalkan.'));
    reader.readAsDataURL(fileOrBlob);
  });
}

function replaceImageExtension(fileName, mimeType) {
  const extensionByMime = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/heic': 'heic',
    'image/heif': 'heif'
  };
  const extension = extensionByMime[mimeType] || 'jpg';
  const baseName = String(fileName || 'qc-photo').replace(/\.[^.]+$/, '');
  return `${baseName}.${extension}`;
}

function loadQCImage(file) {
  // createImageBitmap is generally faster and respects EXIF orientation in modern browsers.
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(file, { imageOrientation: 'from-image' })
      .then(bitmap => ({
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close && bitmap.close()
      }));
  }

  // Fallback for browsers without createImageBitmap.
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => resolve({
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      cleanup: () => URL.revokeObjectURL(objectUrl)
    });
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Browser tidak dapat membaca format foto ini.'));
    };
    image.src = objectUrl;
  });
}

function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob) {
        reject(new Error('Browser gagal menyiapkan foto untuk upload.'));
        return;
      }
      resolve(blob);
    }, mimeType, quality);
  });
}

async function prepareQCPhoto(item) {
  const file = item.file;
  const originalBytes = Number(file.size || 0);
  const originalMime = String(file.type || '').toLowerCase();
  const photoId = getPhotoId(file);

  if (!SUPPORTED_PHOTO_MIME.test(originalMime)) {
    throw new Error(`Format file ${file.name} tidak didukung.`);
  }

  // HEIC/HEIF decoding is not consistently supported by browsers. Keep originals.
  const browserCanvasFormats = ['image/jpeg', 'image/png', 'image/webp'];
  const canCanvasEncode = browserCanvasFormats.includes(originalMime);

  if (!canCanvasEncode || originalBytes < QC_IMAGE_COMPRESS_THRESHOLD) {
    return {
      photoId,
      photoType: PHOTO_UPLOAD_TYPE[item.kind],
      fileName: file.name || `${photoId}.jpg`,
      mimeType: originalMime,
      base64: await fileToDataUrl(file),
      originalBytes,
      uploadBytes: originalBytes,
      compressed: false,
      compressionReason: !canCanvasEncode ? 'unsupported-browser-format' : 'below-450kb'
    };
  }

  let decoded;
  try {
    decoded = await loadQCImage(file);
  } catch (error) {
    // Fall back to the original rather than making an otherwise valid QC photo unusable.
    return {
      photoId,
      photoType: PHOTO_UPLOAD_TYPE[item.kind],
      fileName: file.name || `${photoId}.jpg`,
      mimeType: originalMime,
      base64: await fileToDataUrl(file),
      originalBytes,
      uploadBytes: originalBytes,
      compressed: false,
      compressionNote: 'original-fallback',
      compressionReason: 'decode-fallback'
    };
  }

  try {
    const largestEdge = Math.max(decoded.width, decoded.height);
    const scale = Math.min(1, QC_IMAGE_MAX_EDGE / largestEdge);
    const width = Math.max(1, Math.round(decoded.width * scale));
    const height = Math.max(1, Math.round(decoded.height * scale));
    const resized = scale < 1;

    // Preserve full-resolution PNGs when no resize is needed; PNG is lossless
    // and a canvas re-encode often gives little benefit for document images.
    if (!resized && originalMime === 'image/png') {
      return {
        photoId,
        photoType: PHOTO_UPLOAD_TYPE[item.kind],
        fileName: file.name || `${photoId}.png`,
        mimeType: originalMime,
        base64: await fileToDataUrl(file),
        originalBytes,
        uploadBytes: originalBytes,
        compressed: false,
        compressionReason: 'png-preserved'
      };
    }

    // Small images that are already within the resolution limit need no canvas pass.
    if (!resized && originalBytes < 900 * 1024) {
      return {
        photoId,
        photoType: PHOTO_UPLOAD_TYPE[item.kind],
        fileName: file.name || `${photoId}.jpg`,
        mimeType: originalMime,
        base64: await fileToDataUrl(file),
        originalBytes,
        uploadBytes: originalBytes,
        compressed: false,
        compressionReason: 'below-900kb'
      };
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: originalMime !== 'image/jpeg' });
    if (!context) throw new Error('Canvas tidak tersedia di browser.');

    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';

    // Preserve transparency for PNG and WEBP; JPEG sources are already opaque.
    if (originalMime === 'image/jpeg') {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
    }
    context.drawImage(decoded.source, 0, 0, width, height);

    const quality = originalBytes >= 4 * 1024 * 1024
      ? Math.min(QC_IMAGE_JPEG_QUALITY, 0.83)
      : QC_IMAGE_JPEG_QUALITY;
    const outputBlob = await canvasToBlob(
      canvas,
      originalMime,
      originalMime === 'image/png' ? undefined : quality
    );

    // Keep the source file when encoding does not give a meaningful size reduction.
    const meaningfulSaving = outputBlob.size < originalBytes * 0.97;
    if (!resized && !meaningfulSaving) {
      return {
        photoId,
        photoType: PHOTO_UPLOAD_TYPE[item.kind],
        fileName: file.name || `${photoId}.jpg`,
        mimeType: originalMime,
        base64: await fileToDataUrl(file),
        originalBytes,
        uploadBytes: originalBytes,
        compressed: false,
        compressionReason: 'no-meaningful-saving'
      };
    }

    const outputMime = outputBlob.type || originalMime;
    return {
      photoId,
      photoType: PHOTO_UPLOAD_TYPE[item.kind],
      fileName: replaceImageExtension(file.name || `${photoId}.jpg`, outputMime),
      mimeType: outputMime,
      base64: await fileToDataUrl(outputBlob),
      originalBytes,
      uploadBytes: outputBlob.size,
      compressed: outputBlob.size < originalBytes,
      resized,
      compressionReason: resized && outputBlob.size < originalBytes ? 'resized-and-compressed' : (resized ? 'resized' : (outputBlob.size < originalBytes ? 'compressed' : 'resized-no-size-saving'))
    };
  } finally {
    decoded.cleanup();
  }
}

async function uploadQCPhotoBatch(items, transaction, driveConcurrency) {
  const preparationStartedAt = performance.now();
  const preparedPhotos = await Promise.all(items.map(prepareQCPhoto));
  const preparationMs = Math.round(performance.now() - preparationStartedAt);

  const originalBytes = preparedPhotos.reduce((sum, photo) => sum + photo.originalBytes, 0);
  const uploadBytes = preparedPhotos.reduce((sum, photo) => sum + photo.uploadBytes, 0);
  const apiStartedAt = performance.now();

  const response = await callInventoryApi('UPLOAD_QC_BATCH', {
    qcTransactionId: transaction.qcTransactionId,
    folderId: transaction.folderId,
    doNumber: transaction.doNumber,
    pickingList: transaction.pickingList,
    remarks: transaction.remarks || '',
    retryPhotoIds: items
      .map(item => getPhotoId(item.file))
      .filter(photoId => qcRetryPhotoIds.has(photoId)),
    driveConcurrency: driveConcurrency || QC_DRIVE_CONCURRENCY_DEFAULT,
    photos: preparedPhotos.map(photo => ({
      photoId: photo.photoId,
      photoType: photo.photoType,
      fileName: photo.fileName,
      mimeType: photo.mimeType,
      base64: photo.base64
    }))
  });

  const apiRoundTripMs = Math.round(performance.now() - apiStartedAt);

  if (!response.uploadBatch || !Array.isArray(response.uploadBatch.results)) {
    throw new Error('Respons UPLOAD_QC_BATCH tidak memiliki daftar hasil foto.');
  }

  const savingPercent = originalBytes > 0
    ? Math.max(0, Math.round((1 - uploadBytes / originalBytes) * 100))
    : 0;
  const serverTimings = response.uploadBatch.timings || null;
  const doPostTimings = response.apiTimings || null;
  const clientTransport = response.__clientTransport || null;
  // This residual includes platform routing/redirect/iframe message delivery; it is not pure network time.
  const platformIframeResidualMs = clientTransport && Number.isFinite(Number(clientTransport.submitToMessageMs)) && doPostTimings && Number.isFinite(Number(doPostTimings.totalMs))
    ? Math.max(0, Number(clientTransport.submitToMessageMs) - Number(doPostTimings.totalMs))
    : null;

  return {
    results: response.uploadBatch.results,
    metrics: {
      preparationMs,
      apiRoundTripMs,
      platformIframeResidualMs,
      clientTransport,
      doPostTimings,
      originalBytes,
      uploadBytes,
      savingPercent,
      compressedCount: preparedPhotos.filter(photo => photo.compressed || photo.resized).length,
      compressionSkippedSmall: preparedPhotos.filter(photo => ['below-450kb', 'below-900kb'].includes(photo.compressionReason)).length,
      compressionSkippedFormat: preparedPhotos.filter(photo => ['unsupported-browser-format', 'png-preserved'].includes(photo.compressionReason)).length,
      compressionFallbacks: preparedPhotos.filter(photo => ['decode-fallback', 'no-meaningful-saving'].includes(photo.compressionReason)).length,
      formatCounts: preparedPhotos.reduce((counts, photo) => {
        const mime = String(photo.mimeType || 'unknown').toLowerCase();
        const label = mime === 'image/jpeg' ? 'JPEG' : mime === 'image/png' ? 'PNG' : mime === 'image/webp' ? 'WEBP' : mime === 'image/heic' || mime === 'image/heif' ? 'HEIC/HEIF' : mime;
        counts[label] = (counts[label] || 0) + 1;
        return counts;
      }, {}),
      server: serverTimings
    }
  };
}

function createQCPhotoBatches(items) {
  const batches = [];
  let current = [];
  let currentBytes = 0;

  items.forEach(item => {
    const size = Number(item.file.size || 0);
    const wouldExceedBytes = current.length > 0 &&
      currentBytes + size > QC_BATCH_TARGET_BYTES;
    const wouldExceedCount = current.length >= QC_BATCH_MAX_FILES;

    if (wouldExceedBytes || wouldExceedCount) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }

    // File yang ukurannya besar dikirim sendiri sebagai satu batch.
    current.push(item);
    currentBytes += size;
  });

  if (current.length) batches.push(current);
  return batches;
}

function getPendingPhotos() {
  const list = [];

  photoState.picking.forEach(file => {
    if (!uploadedPhotoIds.has(getPhotoId(file))) {
      list.push({ file, kind: 'picking' });
    }
  });

  photoState.part.forEach(file => {
    if (!uploadedPhotoIds.has(getPhotoId(file))) {
      list.push({ file, kind: 'part' });
    }
  });

  return list;
}


// ==========================================
// 19. QC TRANSACTION + FORM SUBMISSION
// ==========================================

function getQCFormValues() {
  const doInput = document.getElementById('do-number');
  const pickingInput = document.getElementById('picking-list');
  const remarksInput = document.getElementById('remarks');

  return {
    doNumber: doInput ? doInput.value.trim() : '',
    pickingList: pickingInput ? pickingInput.value.trim() : '',
    remarks: remarksInput ? remarksInput.value.trim() : ''
  };
}

function clearCompletedQCForm() {
  photoState.picking.forEach(releasePreviewUrl);
  photoState.part.forEach(releasePreviewUrl);

  photoState.picking = [];
  photoState.part = [];
  uploadedPhotoIds.clear();
  qcRetryPhotoIds.clear();
  pendingQCTransaction = null;
  qcCreationUncertain = false;

  const doInput = document.getElementById('do-number');
  const pickingInput = document.getElementById('picking-list');
  const remarksInput = document.getElementById('remarks');

  if (doInput) doInput.value = '';
  if (pickingInput) pickingInput.value = '';
  if (remarksInput) remarksInput.value = '';

  ['picking-camera', 'picking-upload', 'part-camera', 'part-upload']
    .forEach(id => {
      const input = document.getElementById(id);
      if (input) input.value = '';
    });

  renderPhotos('picking');
  renderPhotos('part');
}

async function submitQCForm(event) {
  event.preventDefault();

  if (qcSubmitting) return;

  if (!inventoryUser) {
    alert('Silakan login terlebih dahulu.');
    showView('login-view');
    return;
  }

  const formValues = getQCFormValues();

  if (!formValues.doNumber || !formValues.pickingList) {
    alert('DO Number dan Picking List wajib diisi.');
    return;
  }

  if (photoState.picking.length === 0 || photoState.part.length === 0) {
    alert('Foto Picking List dan Item / Part wajib ditambahkan.');
    return;
  }

  if (photoState.picking.length > MAX_PICKING_PHOTOS) {
    alert('Maksimal 10 foto Picking List per transaksi.');
    return;
  }

  const allFiles = [
    ...photoState.picking.map(file => ({ file, kind: 'picking' })),
    ...photoState.part.map(file => ({ file, kind: 'part' }))
  ];

  const unsupported = allFiles.filter(item =>
    !SUPPORTED_PHOTO_MIME.test(item.file.type || '')
  );

  const tooLargeFiles = allFiles.filter(item =>
    Number(item.file.size || 0) > 12 * 1024 * 1024
  );

  if (tooLargeFiles.length) {
    alert(
      `Ada ${tooLargeFiles.length} foto berukuran lebih dari 12 MB. Batas ini tetap diterapkan untuk menjaga proses decoding dan upload stabil. Foto JPEG/WEBP/PNG yang memenuhi syarat akan dioptimalkan otomatis sebelum dikirim.`
    );
    return;
  }

  if (unsupported.length) {
    alert(
      `Ada ${unsupported.length} foto dengan format yang tidak didukung. Gunakan JPEG, PNG, WEBP, HEIC, atau HEIF.`
    );
    return;
  }

  if (qcCreationUncertain && !pendingQCTransaction) {
    alert(
      'Status pembuatan transaksi sebelumnya belum dapat dipastikan karena koneksi timeout. Jangan submit ulang dulu. Periksa folder Drive QC dan Apps Script Executions untuk memastikan apakah folder QC sudah terbentuk.'
    );
    return;
  }

  if (pendingQCTransaction) {
    if (
      formValues.doNumber !== pendingQCTransaction.doNumber ||
      formValues.pickingList !== pendingQCTransaction.pickingList
    ) {
      alert(
        `Masih ada transaksi ${pendingQCTransaction.qcTransactionId} yang belum selesai di-upload. Gunakan DO Number dan Picking List yang sama untuk melanjutkan upload foto yang gagal.`
      );
      return;
    }
  }

  const selectedDriveConcurrency = getQCDriveConcurrency();

  qcSubmitting = true;
  setQCFormBusy(true, 'MENYIAPKAN QC...');

  try {
    // Create satu kali. Jika upload gagal sebagian, transaksi ini
    // dipertahankan dan submit berikutnya hanya mengulang foto gagal.
    if (!pendingQCTransaction) {
      setQCProgress('Membuat QC Transaction dan folder Drive...', 'info');

      let response;
      try {
        response = await callInventoryApi('CREATE_QC_TRANSACTION', {
          doNumber: formValues.doNumber,
          pickingList: formValues.pickingList,
          remarks: formValues.remarks
        });
      } catch (error) {
        if ((error.message || '').toLowerCase().includes('timeout') ||
            (error.message || '').toLowerCase().includes('waktu tunggu')) {
          qcCreationUncertain = true;
          setQCProgress(
            'Koneksi timeout saat membuat transaksi. Status pembuatan folder belum pasti. Jangan submit ulang sebelum memeriksa folder Drive QC dan Apps Script Executions.',
            'error'
          );
        }
        throw error;
      }

      const transaction = response.transaction;
      if (
        !transaction ||
        !transaction.qcTransactionId ||
        !transaction.folderId
      ) {
        throw new Error(
          'Respons CREATE_QC_TRANSACTION tidak lengkap. Periksa Web.gs dan Apps Script Executions.'
        );
      }

      pendingQCTransaction = {
        qcTransactionId: transaction.qcTransactionId,
        folderId: transaction.folderId,
        pickingListFolderId: transaction.pickingListFolderId,
        partFolderId: transaction.partFolderId,
        doNumber: transaction.doNumber || formValues.doNumber,
        pickingList: transaction.pickingList || formValues.pickingList,
        remarks: transaction.remarks !== undefined
          ? transaction.remarks
          : formValues.remarks
      };

      qcCreationUncertain = false;
      setQCProgress(
        `Transaksi ${pendingQCTransaction.qcTransactionId} berhasil dibuat. Menyiapkan upload foto...`,
        'info'
      );
    }

    const pendingPhotos = getPendingPhotos();
    const total = pendingPhotos.length;
    let completed = 0;
    let failed = 0;
    const errors = [];

    if (total === 0) {
      const completedQCId = pendingQCTransaction.qcTransactionId;
      const totalUploaded = uploadedPhotoIds.size;
      setQCProgress(
        `Semua ${totalUploaded} foto untuk ${completedQCId} sudah terkonfirmasi tersimpan.`,
        'success'
      );
      clearCompletedQCForm();
      setQCProgress(
        `QC BERHASIL\nTransaction ID: ${completedQCId}\nSemua foto telah tersimpan.`,
        'success'
      );
      return;
    }

    const batches = createQCPhotoBatches(pendingPhotos);
    let processedBeforeBatch = 0;
    const qcMetrics = [];

    for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
      const batch = batches[batchIndex];
      const batchStart = processedBeforeBatch + 1;
      const batchEnd = processedBeforeBatch + batch.length;

      setQCProgress(
        `QC ${pendingQCTransaction.qcTransactionId}\nBatch ${batchIndex + 1}/${batches.length}\nMenyiapkan dan mengoptimalkan foto ${batchStart}-${batchEnd} dari ${total}...`,
        'info'
      );

      let batchMetrics = null;
      try {
        const batchResponse = await uploadQCPhotoBatch(
          batch,
          pendingQCTransaction,
          selectedDriveConcurrency
        );
        const results = batchResponse.results;
        batchMetrics = batchResponse.metrics;
        qcMetrics.push(batchMetrics);

        const resultById = new Map(
          results.map(result => [String(result.photoId), result])
        );

        for (const item of batch) {
          const photoId = getPhotoId(item.file);
          const result = resultById.get(photoId);

          if (result && result.ok === true) {
            uploadedPhotoIds.add(photoId);
            qcRetryPhotoIds.delete(photoId);
            completed++;
            renderPhotos(item.kind);
          } else {
            qcRetryPhotoIds.add(photoId);
            failed++;
            errors.push(
              `${item.file.name || 'Foto'}: ${result?.message || 'Server tidak mengonfirmasi foto ini.'}`
            );
          }
        }
      } catch (batchError) {
        // Bila respons request hilang, jangan tandai sukses.
        // Retry memakai Photo ID yang sama dan backend akan memulihkan
        // file/log yang sebelumnya sempat tersimpan.
        for (const item of batch) {
          qcRetryPhotoIds.add(getPhotoId(item.file));
          failed++;
          errors.push(
            `${item.file.name || 'Foto'}: ${batchError.message || 'Request batch gagal.'}`
          );
        }
        console.error('QC batch upload failed:', batchError);
      }

      processedBeforeBatch += batch.length;
      let diagnosticLine = '';
      if (batchMetrics) {
        const server = batchMetrics.server || {};
        const mb = value => (Number(value || 0) / (1024 * 1024)).toFixed(2);
        const groupTrace = Array.isArray(server.driveGroups)
          ? server.driveGroups.map(group => `${group.requestCount}req/${group.successCount ?? 0}ok/${group.failureCount ?? 0}fail build:${group.buildMs ?? 'n/a'} fetch:${group.networkMs}ms`).join(' | ')
          : 'n/a';
        const formatTrace = Object.entries(batchMetrics.formatCounts || {}).map(([format, count]) => `${format}:${count}`).join(', ') || 'n/a';
        const ct = batchMetrics.clientTransport || {};
        const dp = batchMetrics.doPostTimings || {};
        diagnosticLine = `\nPrep ${batchMetrics.preparationMs} ms | API roundtrip ${batchMetrics.apiRoundTripMs} ms | CLIENT token ${ct.tokenMs ?? 'n/a'}; JSON ${ct.payloadBuildMs ?? 'n/a'} ms/${mb(ct.payloadBytes)} MB; iframe setup ${ct.iframeSetupMs ?? 'n/a'} ms; submit→message ${ct.submitToMessageMs ?? 'n/a'} ms | doPost parse ${dp.parseMs ?? 'n/a'}; auth ${dp.authMs ?? 'n/a'}; router ${dp.routerMs ?? 'n/a'}; total ${dp.totalMs ?? 'n/a'} ms | platform/iframe residual ${batchMetrics.platformIframeResidualMs ?? 'n/a'} ms (bukan network murni) | Engine ${server.totalMs ?? 'n/a'} ms [validasi ${server.validationMs ?? 'n/a'}; lock ${server.lockWaitMs ?? 'n/a'}; setup ${server.setupMs ?? 'n/a'}; index ${server.indexReadMs ?? 'n/a'}] | Drive ${server.driveMs ?? 'n/a'} ms (recovery ${server.driveRecoveryMs ?? 'n/a'}; build ${server.driveBuildMs ?? 'n/a'}; fetch ${server.driveNetworkMs ?? 'n/a'}) | Concurrency ${server.requestedDriveConcurrency ?? selectedDriveConcurrency} | Groups [${groupTrace}] | HTTP 403/429: ${server.rateLimitResponseCount ?? 0} | Sheets ${server.sheetWriteMs ?? 'n/a'} ms | ${mb(batchMetrics.originalBytes)} → ${mb(batchMetrics.uploadBytes)} MB (-${batchMetrics.savingPercent}%) | Kompresi/resized ${batchMetrics.compressedCount}/${batch.length}; file kecil ${batchMetrics.compressionSkippedSmall}; format dipertahankan ${batchMetrics.compressionSkippedFormat}; fallback ${batchMetrics.compressionFallbacks} | Format [${formatTrace}] | Cache ${server.cacheHit ? 'HIT' : 'MISS'}`;
      }

      setQCProgress(
        `QC ${pendingQCTransaction.qcTransactionId}\nBatch ${batchIndex + 1}/${batches.length} selesai\nBerhasil: ${uploadedPhotoIds.size}\nGagal/perlu retry: ${failed}\nSisa antrean: ${Math.max(0, total - completed - failed)}${diagnosticLine}`,
        failed > 0 ? 'error' : 'info'
      );
    }

    if (failed > 0) {
      const alreadyUploaded = uploadedPhotoIds.size;
      const sampleErrors = errors.slice(0, 8).join('\n');

      setQCProgress(
        `UPLOAD BELUM SELESAI\nQC ID: ${pendingQCTransaction.qcTransactionId}\nBerhasil pada proses ini: ${completed}\nGagal/perlu retry: ${failed}\nTotal sudah tersimpan: ${alreadyUploaded}\n\nFoto yang berhasil tidak akan di-upload ulang. Tekan SUBMIT QC lagi untuk mencoba foto yang gagal.\n\n${sampleErrors}`,
        'error'
      );
      return;
    }

    const completedQCId = pendingQCTransaction.qcTransactionId;
    const totalOriginalBytes = qcMetrics.reduce((sum, metric) => sum + metric.originalBytes, 0);
    const totalUploadBytes = qcMetrics.reduce((sum, metric) => sum + metric.uploadBytes, 0);
    const totalPrepareMs = qcMetrics.reduce((sum, metric) => sum + metric.preparationMs, 0);
    const totalApiMs = qcMetrics.reduce((sum, metric) => sum + metric.apiRoundTripMs, 0);
    const totalDriveMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.server?.driveMs || 0), 0);
    const totalSheetMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.server?.sheetWriteMs || 0), 0);
    const totalServerMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.server?.totalMs || 0), 0);
    const totalDriveBuildMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.server?.driveBuildMs || 0), 0);
    const totalDriveNetworkMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.server?.driveNetworkMs || 0), 0);
    const totalClientTokenMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.clientTransport?.tokenMs || 0), 0);
    const totalPayloadBuildMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.clientTransport?.payloadBuildMs || 0), 0);
    const totalIframeSetupMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.clientTransport?.iframeSetupMs || 0), 0);
    const totalSubmitToMessageMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.clientTransport?.submitToMessageMs || 0), 0);
    const totalPayloadBytes = qcMetrics.reduce((sum, metric) => sum + Number(metric.clientTransport?.payloadBytes || 0), 0);
    const totalDoPostParseMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.doPostTimings?.parseMs || 0), 0);
    const totalDoPostAuthMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.doPostTimings?.authMs || 0), 0);
    const totalDoPostRouterMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.doPostTimings?.routerMs || 0), 0);
    const totalDoPostMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.doPostTimings?.totalMs || 0), 0);
    const totalPlatformIframeResidualMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.platformIframeResidualMs || 0), 0);
    const totalValidationMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.server?.validationMs || 0), 0);
    const totalLockWaitMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.server?.lockWaitMs || 0), 0);
    const totalSetupMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.server?.setupMs || 0), 0);
    const totalIndexReadMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.server?.indexReadMs || 0), 0);
    const totalRecoveryMs = qcMetrics.reduce((sum, metric) => sum + Number(metric.server?.driveRecoveryMs || 0), 0);
    const groupTrace = qcMetrics.flatMap(metric => Array.isArray(metric.server?.driveGroups) ? metric.server.driveGroups : [])
      .map(group => `${group.requestCount}req/${group.successCount ?? 0}ok/${group.failureCount ?? 0}fail build:${group.buildMs ?? 'n/a'} fetch:${group.networkMs}ms`)
      .join(' | ');
    const rateLimitResponses = qcMetrics.reduce((sum, metric) => sum + Number(metric.server?.rateLimitResponseCount || 0), 0);
    const totalSavingPercent = totalOriginalBytes > 0
      ? Math.max(0, Math.round((1 - totalUploadBytes / totalOriginalBytes) * 100))
      : 0;
    const toMB = value => (value / (1024 * 1024)).toFixed(2);
    const cacheHits = qcMetrics.filter(metric => metric.server?.cacheHit).length;
    const totalCompressedCount = qcMetrics.reduce((sum, metric) => sum + Number(metric.compressedCount || 0), 0);
    const totalSmallSkipped = qcMetrics.reduce((sum, metric) => sum + Number(metric.compressionSkippedSmall || 0), 0);
    const totalFormatSkipped = qcMetrics.reduce((sum, metric) => sum + Number(metric.compressionSkippedFormat || 0), 0);
    const totalCompressionFallbacks = qcMetrics.reduce((sum, metric) => sum + Number(metric.compressionFallbacks || 0), 0);
    const totalFormatCounts = {};
    qcMetrics.forEach(metric => Object.entries(metric.formatCounts || {}).forEach(([format, count]) => {
      totalFormatCounts[format] = (totalFormatCounts[format] || 0) + Number(count || 0);
    }));
    const finalFormatTrace = Object.entries(totalFormatCounts).map(([format, count]) => `${format}:${count}`).join(', ') || 'n/a';

    clearCompletedQCForm();
    setQCProgress(
      `QC BERHASIL\nTransaction ID: ${completedQCId}\nSemua ${completed} foto telah tersimpan.\n\nUKURAN FOTO: ${toMB(totalOriginalBytes)} → ${toMB(totalUploadBytes)} MB (-${totalSavingPercent}%)\nWAKTU PERSIAPAN FOTO: ${totalPrepareMs} ms\nWAKTU API ROUNDTRIP: ${totalApiMs} ms\n  - Firebase token: ${totalClientTokenMs} ms\n  - JSON payload build: ${totalPayloadBuildMs} ms\n  - Payload size: ${toMB(totalPayloadBytes)} MB\n  - Iframe/form setup: ${totalIframeSetupMs} ms\n  - Submit→postMessage: ${totalSubmitToMessageMs} ms\nWAKTU doPost: ${totalDoPostMs} ms\n  - Request parse: ${totalDoPostParseMs} ms\n  - Firebase/USER_ACCESS auth: ${totalDoPostAuthMs} ms\n  - Router + engine: ${totalDoPostRouterMs} ms\n  - Platform/iframe residual: ${totalPlatformIframeResidualMs} ms (bukan network murni)\nWAKTU ENGINE: ${totalServerMs} ms\n  - Validasi: ${totalValidationMs} ms\n  - Lock wait: ${totalLockWaitMs} ms\n  - Setup: ${totalSetupMs} ms\n  - Index read: ${totalIndexReadMs} ms\n  - Drive recovery: ${totalRecoveryMs} ms\n  - Drive build: ${totalDriveBuildMs} ms\n  - Drive fetch: ${totalDriveNetworkMs} ms\n  - Drive total: ${totalDriveMs} ms\n  - Sheets: ${totalSheetMs} ms\nDRIVE CONCURRENCY: ${selectedDriveConcurrency}\nDRIVE GROUPS: [${groupTrace}]\nHTTP 403/429: ${rateLimitResponses}\nBATCH API: ${qcMetrics.length}\nKOMPRESI/RESIZE: ${totalCompressedCount}/${completed}\nDILEWATI KARENA FILE KECIL: ${totalSmallSkipped}\nFORMAT DIPERTAHANKAN: ${totalFormatSkipped}\nFALLBACK KOMPRESI: ${totalCompressionFallbacks}\nFORMAT FOTO: ${finalFormatTrace}\nCACHE: ${cacheHits}/${qcMetrics.length} batch HIT`,
      'success'
    );
  } catch (error) {
    console.error('QC submission failed:', error);

    if (!qcCreationUncertain) {
      setQCProgress(
        `Proses QC mengalami kendala: ${error.message || 'Kesalahan tidak diketahui.'}\nPeriksa koneksi dan Apps Script Executions. Jika transaksi sudah terbentuk, lanjutkan dengan DO Number dan Picking List yang sama.`,
        'error'
      );
    }

  } finally {
    qcSubmitting = false;
    setQCFormBusy(false);
    renderPhotos('picking');
    renderPhotos('part');
  }
}

if (qcForm) {
  qcSubmitButton = qcForm.querySelector(
    'button[type="submit"], input[type="submit"]'
  );
  ensureQCDriveConcurrencyControl();
  qcForm.addEventListener('submit', submitQCForm);
}

// Peringatkan jika halaman ditutup ketika upload parsial belum selesai.
window.addEventListener('beforeunload', event => {
  if (pendingQCTransaction && getPendingPhotos().length > 0) {
    event.preventDefault();
    event.returnValue = '';
  }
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
  'SANY INVENTORY SYSTEM FRONTEND INITIALIZED - QC API TRANSPORT DIAGNOSTICS 1.8.0'
);
