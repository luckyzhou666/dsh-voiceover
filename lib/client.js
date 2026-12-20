// Web client entry: rebuilt/loaded by DSH from the package's ./client export.
window.__ModuleLoader__.load({
  id: 'dsh-voiceover',
  factory() {
    const module = { exports: {} };
    const exports = module.exports;
    const STYLE_ID = 'dsh-voiceover-process-style';
    const FOLD_ATTR = 'data-dsh-voiceover-fold';
    const FOLDED_ATTR = 'data-dsh-voiceover-folded';
    const EXPANDED_ATTR = 'data-dsh-voiceover-expanded';
    const FOLD_OWNER_KEY = '__dshVoiceoverFoldOwner';
    let serial = 0;

    // DSH already decides which assistant messages are process members and
    // which one is the final answer. We only make the former read like
    // compact commentary instead of another full reply.
    const CSS = `
/* dsh-voiceover 0.4.1 — compact narration in the execution chain.
   DSH owns the outer flow row, its CSS-module class is hashed, and a settled
   process member is collapsed with content-visibility on that row. Never
   restyle the outer row: attach layout and the label to its inner wrapper.
   Every selector below is scoped by stable DOM contract attributes only. */
[data-chat-flow-kind="assistant-step"][data-turn-process-member="true"][data-chat-group-part="response"] > [data-slot="conversation.chat.node"] > div {
  --narrator-accent: var(--dsw-alias-brand-primary, #5e6ad2);
  box-sizing: border-box !important;
  display: flex !important;
  align-items: flex-start !important;
  gap: 8px !important;
  width: 100% !important;
  min-width: 0 !important;
  margin: 0 !important;
  padding: 1px 0 1px 11px !important;
  border-left: 2px solid rgba(94, 106, 210, .42) !important;
  border-left-color: color-mix(in srgb, var(--narrator-accent) 42%, transparent) !important;
  color: var(--dsw-alias-label-secondary, #596273) !important;
  font-size: var(--dsh-content-font-size-secondary, 13px) !important;
  font-weight: 400 !important;
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)) !important;
}

[data-chat-flow-kind="assistant-step"][data-turn-process-member="true"][data-chat-group-part="response"] > [data-slot="conversation.chat.node"] > div::before {
  content: "旁白";
  display: inline-flex !important;
  flex: 0 0 auto !important;
  align-items: center !important;
  justify-content: center !important;
  height: 18px !important;
  margin-top: 1px !important;
  padding: 0 5px !important;
  border-radius: 4px !important;
  color: var(--narrator-accent) !important;
  background: rgba(94, 106, 210, .10) !important;
  background: color-mix(in srgb, var(--narrator-accent) 11%, transparent) !important;
  font-size: 11px !important;
  font-weight: 600 !important;
  line-height: 18px !important;
  letter-spacing: .06em !important;
  white-space: nowrap !important;
}

[data-chat-flow-kind="assistant-step"][data-turn-process-member="true"][data-chat-group-part="response"] > [data-slot="conversation.chat.node"] > div > div {
  display: flex !important;
  flex: 1 1 auto !important;
  flex-direction: column !important;
  align-items: stretch !important;
  gap: 4px !important;
  width: auto !important;
  min-width: 0 !important;
  max-width: none !important;
  margin: 0 !important;
  padding: 0 !important;
  color: inherit !important;
  font-size: inherit !important;
  font-weight: inherit !important;
  line-height: inherit !important;
}

[data-chat-flow-kind="assistant-step"][data-turn-process-member="true"][data-chat-group-part="response"] > [data-slot="conversation.chat.node"] > div > div > div {
  display: block !important;
  flex: 1 1 auto !important;
  width: auto !important;
  min-width: 0 !important;
  max-width: none !important;
  margin: 0 !important;
  padding: 0 !important;
  color: inherit !important;
  font-size: inherit !important;
  font-weight: inherit !important;
  line-height: inherit !important;
}

[data-chat-flow-kind="assistant-step"][data-turn-process-member="true"][data-chat-group-part="response"] > [data-slot="conversation.chat.node"] > div > div > div p,
[data-chat-flow-kind="assistant-step"][data-turn-process-member="true"][data-chat-group-part="response"] > [data-slot="conversation.chat.node"] > div > div > div li {
  margin: 0 !important;
  color: inherit !important;
  font-size: inherit !important;
  line-height: inherit !important;
}

[data-chat-flow-kind="assistant-step"][data-turn-process-member="true"][data-chat-group-part="response"] > [data-slot="conversation.chat.node"] > div > div > div p + p {
  margin-top: 4px !important;
}

[data-chat-flow-kind="assistant-step"][data-turn-process-member="true"][data-chat-group-part="response"] > [data-slot="conversation.chat.node"] > div > div > div ul,
[data-chat-flow-kind="assistant-step"][data-turn-process-member="true"][data-chat-group-part="response"] > [data-slot="conversation.chat.node"] > div > div > div ol {
  margin: 0 !important;
  padding-left: 1.35em !important;
}

/* DSH's turnProcessAlwaysOpen keeps stopped, failed, and interrupted turns
   open and disables their Turn header. The controller below marks those
   headers and makes them toggle this plugin's stopped-turn fold. Only the
   marked header gets the chevron; ordinary completed turns keep DSH's own. */
button[data-dsh-voiceover-fold="stopped"]::after {
  content: "▾";
  flex: none;
  margin-left: 4px;
  font-size: 11px;
  line-height: 1;
  opacity: .7;
}

button[data-dsh-voiceover-fold="stopped"][aria-expanded="false"]::after {
  content: "▸";
}
`;

    function warn(error) {
      try { console.warn('[dsh-voiceover] process narration style:', error); } catch {}
    }

    /**
     * Install or refresh the single style element. Every mount gets a new
     * owner token so a late dispose from a superseded HMR generation cannot
     * remove the style installed by the newer one.
     */
    function installStyle(doc) {
      const host = doc && (doc.head || doc.documentElement);
      if (!host || typeof doc.createElement !== 'function') return function noop() {};
      let el = doc.getElementById(STYLE_ID);
      if (!el) {
        el = doc.createElement('style');
        el.id = STYLE_ID;
        if (typeof el.setAttribute === 'function') el.setAttribute('data-dsh-voiceover', 'process-narration');
        host.appendChild(el);
      }
      el.textContent = CSS;
      const owner = Date.now().toString(36) + '-' + (++serial).toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      if (el.dataset) el.dataset.narratorOwner = owner;
      return function dispose() {
        try {
          if (el.dataset && el.dataset.narratorOwner !== owner) return;
          if (typeof el.remove === 'function') el.remove();
          else if (el.parentNode && typeof el.parentNode.removeChild === 'function') el.parentNode.removeChild(el);
        } catch (error) {
          warn(error);
        }
      };
    }

    function escapeAttr(value) {
      return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    }

    /**
     * DSH deliberately keeps live, stopped, and failed turns open
     * (`turnProcessAlwaysOpen`), which also disables their Turn header and
     * leaves every process row visible after the user presses Stop. Completed
     * turns fold natively; mirror that for the stopped/failed/interrupted
     * turns without touching DSH's files.
     *
     * We only touch headers that DSH rendered as disabled with
     * aria-expanded="true": that combination is its stable DOM shape for a
     * folded-eligible turn that it refuses to collapse. The user's expand
     * choice is kept on our own attribute so React re-renders (which restore
     * DSH's disabled/aria-expanded attributes) cannot lose it.
     */
    function installStoppedFold(doc) {
      if (!doc || typeof doc.querySelectorAll !== 'function' || typeof doc.addEventListener !== 'function') {
        return function noop() {};
      }
      const owner = Date.now().toString(36) + '-' + (++serial).toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      try { doc[FOLD_OWNER_KEY] = owner; } catch {}
      let disposed = false;
      let scheduled = false;
      let observer = null;
      const view = doc.defaultView || null;
      const MutationObserverCtor = (view && view.MutationObserver)
        || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);

      function defer(run) {
        if (view && typeof view.queueMicrotask === 'function') { view.queueMicrotask(run); return; }
        if (typeof queueMicrotask === 'function') { queueMicrotask(run); return; }
        Promise.resolve().then(run);
      }

      function schedule() {
        if (disposed || scheduled) return;
        scheduled = true;
        defer(function () {
          scheduled = false;
          if (disposed) return;
          try { sync(); } catch (error) { warn(error); }
        });
      }

      function setRowHidden(row, hide) {
        if (hide) {
          if (row.getAttribute(FOLDED_ATTR) !== 'true') row.setAttribute(FOLDED_ATTR, 'true');
          if (!row.hasAttribute('hidden')) row.setAttribute('hidden', '');
          return;
        }
        if (row.getAttribute(FOLDED_ATTR) === 'true') {
          row.removeAttribute(FOLDED_ATTR);
          if (row.hasAttribute('hidden')) row.removeAttribute('hidden');
        }
      }

      function sync() {
        if (disposed) return;
        const states = new Map();
        const headers = Array.from(doc.querySelectorAll('button[data-turn-process]'));
        for (const button of headers) {
          if (!button || typeof button.getAttribute !== 'function') continue;
          let marked = button.getAttribute(FOLD_ATTR) === 'stopped';
          if (!marked) {
            const locked = button.hasAttribute('disabled') || button.disabled === true;
            const expanded = button.getAttribute('aria-expanded') === 'true';
            const rawTurn = button.getAttribute('data-turn-process');
            if (!locked || !expanded || rawTurn === null || rawTurn === '') continue;
            // Only closed turns render this header, and a live turn returns
            // null above it. Disabled + expanded therefore means DSH's
            // turnProcessAlwaysOpen kept a stopped/failed turn open. Require
            // at least one rendered process member too, so we do not override
            // a profile that deliberately disabled DSH's foldCompletedTurns
            // policy (in that mode processMember is false everywhere).
            if (doc.querySelectorAll('[data-chat-turn="' + escapeAttr(rawTurn) + '"][data-turn-process-member="true"]').length === 0) continue;
            button.setAttribute(FOLD_ATTR, 'stopped');
            marked = true;
          }
          if (!marked) continue;
          const rawTurn = button.getAttribute('data-turn-process');
          if (rawTurn === null || rawTurn === '') continue;
          const expanded = button.getAttribute(EXPANDED_ATTR) === 'true';
          states.set(String(rawTurn), expanded);

          // Re-enable DSH's own header so it can receive click and keyboard input.
          if (button.hasAttribute('disabled')) button.removeAttribute('disabled');
          try { if (button.disabled === true) button.disabled = false; } catch {}
          const aria = expanded ? 'true' : 'false';
          if (button.getAttribute('aria-expanded') !== aria) button.setAttribute('aria-expanded', aria);
          if (expanded) {
            if (button.getAttribute('data-open') === null) button.setAttribute('data-open', 'true');
          } else if (button.hasAttribute('data-open')) {
            button.removeAttribute('data-open');
          }
        }

        for (const [turn, expanded] of states) {
          const rows = Array.from(doc.querySelectorAll('[data-chat-turn="' + escapeAttr(turn) + '"]'));
          for (const row of rows) {
            if (!row || typeof row.getAttribute !== 'function') continue;
            if (row.hasAttribute(FOLD_ATTR)) continue;
            const group = row.hasAttribute('data-step-process');
            const member = row.getAttribute('data-turn-process-member') === 'true';
            if (!group && !member) continue;
            // Members nested inside a process group stay untouched; the group
            // root is what we hide, so expanding the turn reveals its contents.
            if (!group && typeof row.closest === 'function' && row.closest('[data-step-process-content]') !== null) continue;
            setRowHidden(row, !expanded);
          }
        }

        // Restore rows whose turn disappeared (session switch) or expanded.
        const folded = Array.from(doc.querySelectorAll('[' + FOLDED_ATTR + '="true"]'));
        for (const row of folded) {
          if (!row || typeof row.getAttribute !== 'function') continue;
          const turn = row.getAttribute('data-chat-turn');
          if (turn !== null && states.get(String(turn)) === false) continue;
          setRowHidden(row, false);
        }
      }

      function onClick(event) {
        if (disposed) return;
        const target = event && event.target;
        if (!target || typeof target.closest !== 'function') return;
        const button = target.closest('button[data-turn-process]');
        if (!button || button.getAttribute(FOLD_ATTR) !== 'stopped') return;
        const expanded = button.getAttribute(EXPANDED_ATTR) === 'true';
        if (expanded) button.removeAttribute(EXPANDED_ATTR);
        else button.setAttribute(EXPANDED_ATTR, 'true');
        try { sync(); } catch (error) { warn(error); }
      }

      doc.addEventListener('click', onClick, true);
      if (MutationObserverCtor) {
        try {
          observer = new MutationObserverCtor(schedule);
          const target = doc.documentElement || doc.body || doc;
          observer.observe(target, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['disabled', 'aria-expanded', 'data-turn-process', 'data-open', 'data-chat-turn', 'data-turn-process-member', 'data-step-process', 'hidden'],
          });
        } catch (error) {
          observer = null;
          warn(error);
        }
      }
      schedule();

      return function dispose() {
        if (disposed) return;
        disposed = true;
        try { doc.removeEventListener('click', onClick, true); } catch (error) { warn(error); }
        try { if (observer) observer.disconnect(); } catch (error) { warn(error); }
        if (doc[FOLD_OWNER_KEY] !== owner) return;
        try { delete doc[FOLD_OWNER_KEY]; } catch { try { doc[FOLD_OWNER_KEY] = undefined; } catch {} }
        try {
          const buttons = Array.from(doc.querySelectorAll('[' + FOLD_ATTR + '="stopped"]'));
          for (const button of buttons) {
            button.removeAttribute(FOLD_ATTR);
            button.removeAttribute(EXPANDED_ATTR);
            // Hand the header back to DSH in its original forced-open state.
            button.setAttribute('disabled', '');
            try { button.disabled = true; } catch {}
            button.setAttribute('aria-expanded', 'true');
            button.setAttribute('data-open', 'true');
          }
          const rows = Array.from(doc.querySelectorAll('[' + FOLDED_ATTR + '="true"]'));
          for (const row of rows) {
            row.removeAttribute(FOLDED_ATTR);
            if (row.hasAttribute('hidden')) row.removeAttribute('hidden');
          }
        } catch (error) {
          warn(error);
        }
      };
    }

    exports.name = 'dsh-voiceover';
    exports.inject = [];
    exports.apply = function apply(ctx) {
      try {
        if (ctx && typeof ctx.effect === 'function') {
          ctx.effect(() => {
            const disposeStyle = installStyle(document);
            const disposeFold = installStoppedFold(document);
            return function dispose() {
              disposeFold();
              disposeStyle();
            };
          }, 'dsh-voiceover: compact process narration and stopped-turn folding');
        } else {
          installStyle(document);
          installStoppedFold(document);
        }
      } catch (error) {
        warn(error);
      }
    };

    return module.exports;
  },
});
