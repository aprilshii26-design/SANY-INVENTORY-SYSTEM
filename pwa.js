/* SANY Inventory PWA registration and install UX */
'use strict';

(() => {
  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', async () => {
      try {
        const registration = await navigator.serviceWorker.register('./service-worker.js', {
          scope: './',
          updateViaCache: 'none'
        });
        try { await registration.update(); } catch (updateError) { /* current worker remains active */ }
        console.info('SANY Inventory PWA service worker registered:', registration.scope);
      } catch (error) {
        console.error('SANY Inventory PWA registration failed:', error);
      }
    }, { once: true });
  }

  const installButtons = [
    document.getElementById('install-pwa-btn'),
    document.getElementById('install-pwa-login-btn')
  ].filter(Boolean);
  let deferredInstallPrompt = null;

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredInstallPrompt = event;
    installButtons.forEach(button => { button.hidden = false; });
  });

  installButtons.forEach(installButton => {
    installButton.addEventListener('click', async () => {
      if (!deferredInstallPrompt) {
        alert('Untuk memasang aplikasi, buka menu browser lalu pilih Install this site as an app / Aplikasi > Install.');
        return;
      }

      deferredInstallPrompt.prompt();
      try {
        const choice = await deferredInstallPrompt.userChoice;
        if (choice && choice.outcome === 'accepted') {
          installButton.hidden = true;
        }
      } finally {
        deferredInstallPrompt = null;
      }
    });
  });

  window.addEventListener('appinstalled', () => {
    installButtons.forEach(button => { button.hidden = true; });
    console.info('SANY Inventory installed as a PWA.');
  });
})();
