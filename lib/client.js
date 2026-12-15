// Web client entry: rebuilt/loaded by DSH from the package's ./client export.
window.__ModuleLoader__.load({
  id: 'dsh-voiceover',
  factory() {
    const module = { exports: {} };
    const exports = module.exports;
    const STYLE_ID = 'dsh-voiceover-process-style';
    let serial = 0;

    // DSH already decides which assistant messages are process members and
    // which one is the final answer. We only make the former read like
    // compact commentary instead of another full reply.
    const CSS = `
/* dsh-voiceover 0.4.0 — compact narration in the execution chain.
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

    exports.name = 'dsh-voiceover';
    exports.inject = [];
    exports.apply = function apply(ctx) {
      try {
        if (ctx && typeof ctx.effect === 'function') {
          ctx.effect(() => installStyle(document), 'dsh-voiceover: compact process narration');
        } else {
          installStyle(document);
        }
      } catch (error) {
        warn(error);
      }
    };

    return module.exports;
  },
});
