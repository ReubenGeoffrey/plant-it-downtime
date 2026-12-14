// ============================================================================
// YOKOHAMA MES PORTAL - SRI-ENFORCED ON-DEMAND ASSET LOADER
// Keeps initial login payload minimal while preserving pinned SHA-384 SRI.
// ============================================================================

(function(window, document) {
  'use strict';

  const ASSETS = Object.freeze({
    chartjs: {
      src: 'https://cdn.jsdelivr.net/npm/chart.js@4.6.2/dist/chart.umd.min.js',
      integrity: 'sha384-wFIO1nJgUOP2XDesMi2Xqyej8+jLnzOfBrJbdvz7Pp+UI88xOiL08fKFupi2KqR0',
      crossOrigin: 'anonymous'
    },
    threejs: {
      src: 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js',
      integrity: 'sha384-qOkzR5Ke/XkQxuGVJ9hpFEpDlcoLtWwVYhnJf06cLIZa2vaIptSqaubivErzmD5O',
      crossOrigin: 'anonymous'
    },
    sheetjs: {
      src: 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js',
      integrity: 'sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT',
      crossOrigin: 'anonymous'
    },
    exceljs: { src: 'exceljs.min.js' },
    filesaver: { src: 'FileSaver.min.js' },
    firebaseApp: {
      src: 'https://www.gstatic.com/firebasejs/10.8.0/firebase-app-compat.js',
      integrity: 'sha384-4gq9w/AGf72FXdNQ3Kn3EqWP7633NbCMjpYHt8YCZyXf23o2opcuAr4cif41tLrC',
      crossOrigin: 'anonymous'
    },
    firebaseAuth: {
      src: 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth-compat.js',
      integrity: 'sha384-xtdq4MQqPj1dB5DQsuw9O7dh4kHhMP/Wp5u8O1jiaWiou13ZfJIgiccjtVK2pBhL',
      crossOrigin: 'anonymous'
    },
    firebaseFirestore: {
      src: 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore-compat.js',
      integrity: 'sha384-Qgqc/HETq5lqJnRDqWnV1AZGw3pgMYNUVaqLLN1W/55XuWK94epwbCQrOvdoh1Zo',
      crossOrigin: 'anonymous'
    }
  });

  const inFlight = new Map();

  function loadScriptOnce(spec) {
    if (!spec || !spec.src) return Promise.reject(new Error('Invalid script spec'));
    if (inFlight.has(spec.src)) return inFlight.get(spec.src);

    const existing = document.querySelector(`script[src="${spec.src}"]`);
    if (existing && existing.dataset.loaded === 'true') {
      return Promise.resolve();
    }

    const p = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = spec.src;
      el.async = false;
      if (spec.integrity) el.integrity = spec.integrity;
      if (spec.crossOrigin) el.crossOrigin = spec.crossOrigin;
      el.addEventListener('load', () => {
        el.dataset.loaded = 'true';
        resolve();
      });
      el.addEventListener('error', () => {
        inFlight.delete(spec.src);
        el.remove();
        reject(new Error(`Failed to load script: ${spec.src}`));
      });
      document.head.appendChild(el);
    });

    inFlight.set(spec.src, p);
    return p;
  }

  function ensureChartJsLib() {
    if (typeof window.Chart !== 'undefined') return Promise.resolve();
    return loadScriptOnce(ASSETS.chartjs);
  }

  function ensureThreeJsLib() {
    if (typeof window.THREE !== 'undefined') return Promise.resolve();
    return loadScriptOnce(ASSETS.threejs);
  }

  function ensureSheetJsLib() {
    if (typeof window.XLSX !== 'undefined') return Promise.resolve();
    return loadScriptOnce(ASSETS.sheetjs);
  }

  function ensureExcelExportLibs() {
    const tasks = [];
    if (typeof window.ExcelJS === 'undefined') tasks.push(loadScriptOnce(ASSETS.exceljs));
    if (typeof window.saveAs === 'undefined') tasks.push(loadScriptOnce(ASSETS.filesaver));
    return Promise.all(tasks);
  }

  async function ensureFirebaseLibs() {
    if (typeof window.firebase !== 'undefined') return;
    await loadScriptOnce(ASSETS.firebaseApp);
    await loadScriptOnce(ASSETS.firebaseAuth);
    await loadScriptOnce(ASSETS.firebaseFirestore);
  }

  // Promote non-blocking print stylesheets to media="all" without inline onload handlers
  function activateAsyncStylesheets() {
    const links = document.querySelectorAll('link[data-async-css]');
    links.forEach((link) => {
      const enable = () => {
        if (link.media !== 'all') link.media = 'all';
      };
      if (link.sheet) {
        enable();
      } else {
        link.addEventListener('load', enable, { once: true });
        // Fallback if load event fired before this deferred script ran
        setTimeout(enable, 50);
      }
    });
  }

  activateAsyncStylesheets();

  // Only load Firebase SDKs when host explicitly injects a Firebase config (0 KB on Vercel/Supabase)
  if ((window.firebaseConfig && window.firebaseConfig.projectId) ||
      (window.FIREBASE_CONFIG && window.FIREBASE_CONFIG.projectId)) {
    ensureFirebaseLibs().then(() => {
      if (typeof window.initFirebase === 'function') window.initFirebase();
    }).catch(() => {});
  }

  window.YOKOHAMA_ASSETS = ASSETS;
  window.ensureChartJsLib = ensureChartJsLib;
  window.ensureThreeJsLib = ensureThreeJsLib;
  window.ensureSheetJsLib = ensureSheetJsLib;
  window.ensureExcelExportLibs = ensureExcelExportLibs;
  window.ensureFirebaseLibs = ensureFirebaseLibs;
})(window, document);
