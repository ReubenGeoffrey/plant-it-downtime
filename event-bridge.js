// ============================================================================
// YOKOHAMA MES PORTAL - STRICT-CSP DECLARATIVE EVENT DISPATCHER
// Replaces all inline on*="" HTML attributes so script-src requires zero
// 'unsafe-inline' and zero 'unsafe-eval'.
// ============================================================================

(function(window, document) {
  'use strict';

  function resolveArg(raw, el, event) {
    if (raw === '$event') return event;
    if (raw === '$this') return el;
    if (raw === '$value') return el ? el.value : '';
    if (raw === '$checked') return !!(el && el.checked);
    return raw;
  }

  function parseArgs(el, event) {
    const jsonArgs = el.getAttribute('data-args');
    if (jsonArgs !== null) {
      try {
        const parsed = JSON.parse(jsonArgs);
        if (Array.isArray(parsed)) {
          return parsed.map(item => resolveArg(item, el, event));
        }
      } catch (e) {
        return [];
      }
    }

    if (el.hasAttribute('data-arg')) {
      const raw = el.getAttribute('data-arg');
      const argType = el.getAttribute('data-arg-type');
      let val = resolveArg(raw, el, event);
      if (argType === 'bool') val = (val === 'true');
      else if (argType === 'num') val = Number(val);
      if (el.hasAttribute('data-arg2')) {
        return [val, resolveArg(el.getAttribute('data-arg2'), el, event)];
      }
      return [val];
    }

    return [];
  }

  function runSingleAction(actionName, args, el, event) {
    const name = String(actionName || '').trim();
    if (!name) return;

    if (name === '$triggerClick') {
      const targetId = args[0];
      if (targetId) {
        const target = document.getElementById(String(targetId));
        if (target) target.click();
      }
      return;
    }

    if (name === '$markManualOverride') {
      if (el && el.dataset) el.dataset.manualOverride = 'true';
      return;
    }

    if (name === '$confirmDestructiveEnter') {
      const btn = document.getElementById('btnExecuteDestructiveAction');
      if (btn && !btn.disabled && typeof window.executeDestructiveActionConfirmed === 'function') {
        window.executeDestructiveActionConfirmed();
      }
      return;
    }

    const fn = window[name];
    if (typeof fn === 'function') {
      fn.apply(window, args);
    }
  }

  function invokeElementActions(el, attrName, event) {
    if (!el) return;
    const rawActions = el.getAttribute(attrName);
    if (!rawActions) return;

    const actions = rawActions.split(';').map(s => s.trim()).filter(Boolean);
    const args = parseArgs(el, event);

    // Support compound actions where only the target action needs args (e.g. "closeDetailsModal;loadRecordForEdit")
    for (const action of actions) {
      if (action === 'closeDetailsModal' || action === 'closeMobileSidebar' || action === 'openCommandPalette' || action === '$markManualOverride') {
        runSingleAction(action, [], el, event);
      } else {
        runSingleAction(action, args, el, event);
      }
    }
  }

  document.addEventListener('click', (event) => {
    // Walk up from event.target, respecting data-stop-propagation boundaries cleanly
    let node = event.target && event.target.nodeType === 1 ? event.target : (event.target && event.target.parentElement);
    while (node && node !== document) {
      if (node.hasAttribute('data-on-click')) {
        invokeElementActions(node, 'data-on-click', event);
        if (node.getAttribute('data-stop-propagation') === 'true') {
          event.stopPropagation();
          break;
        }
        // Stop at first interactive action trigger so clicking a button inside a clickable card/row does not double-fire
        if (node.tagName === 'BUTTON' || node.tagName === 'A' || node.tagName === 'INPUT') {
          break;
        }
      }
      if (node.getAttribute('data-stop-propagation') === 'true') {
        event.stopPropagation();
        break;
      }
      node = node.parentElement;
    }
  });

  document.addEventListener('change', (event) => {
    const el = event.target && event.target.closest ? event.target.closest('[data-on-change]') : null;
    if (el) invokeElementActions(el, 'data-on-change', event);
  });

  document.addEventListener('input', (event) => {
    const el = event.target && event.target.closest ? event.target.closest('[data-on-input]') : null;
    if (el) invokeElementActions(el, 'data-on-input', event);
  });

  document.addEventListener('submit', (event) => {
    const form = event.target && event.target.closest ? event.target.closest('[data-on-submit]') : null;
    if (form) {
      invokeElementActions(form, 'data-on-submit', event);
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const el = event.target && event.target.closest ? event.target.closest('[data-on-keydown-enter]') : null;
    if (el) invokeElementActions(el, 'data-on-keydown-enter', event);
  });

  window.__yokohamaEventBridgeReady = true;
})(window, document);
