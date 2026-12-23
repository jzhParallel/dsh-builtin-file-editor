window.__ModuleLoader__.load({
  id: __BUNDLE_NAME__,
  factory(require) {
    const React = require('react');
    const { createElement: h, useEffect, useRef, useState } = React;
    const ns = __BUNDLE_NAME__;
    const kind = `${ns}:editor`;
    const dicts = __EDITOR_LOCALES__;
    const route = __EDITOR_ROUTE__.slice(1);
    const maxFile = 4 * 1024 * 1024;
    const knownBinary = /\.(?:pdf|docx?|xlsx?|pptx?|odt|ods|png|jpe?g|gif|webp|avif|ico|bmp|tiff?|mp[34]|webm|mov|wav|zip|rar|7z|gz|woff2?|ttf|exe|dll|bin)$/i;
    const isMarkdown = (path) => typeof path === 'string' && /\.(?:md|markdown)$/i.test(path);
    const baseName = (path) => path?.split(/[\\/]/).at(-1);
    const button = {
      border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 6,
      background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)',
      minHeight: 28, padding: '3px 9px', font: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap',
    };
    const faint = 'var(--dsw-alias-label-secondary)';
    const errorColor = 'var(--dsw-alias-state-error-primary)';
    const successColor = 'var(--dsw-alias-state-success-primary)';
    const accent = 'var(--dsw-alias-brand-primary)';
    const wrap = { overflowWrap: 'anywhere' };

    function Pencil() {
      return h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'm4 16-1 5 5-1L20 8a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L4 16Zm10-10 4 4' }));
    }

    async function request(payload, signal) {
      try {
        const response = await fetch(route, {
          method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', signal,
          headers: { 'Content-Type': 'application/json', 'X-DSH-File-Editor': '1' }, body: JSON.stringify(payload),
        });
        const body = await response.json();
        if (response.ok && body?.ok === true && typeof body.version === 'string') return body;
        return { code: Object.hasOwn(dicts.en, body?.code) ? body.code : 'failed' };
      } catch {
        return { code: 'failed' };
      }
    }

    function openEditor(sidebar, sessionId, path) {
      if (sidebar.mounted.getSnapshot() !== sessionId) throw new Error('Editor session is no longer open');
      // The workspace tree and preview can spell the same Windows path with different separators.
      const normalized = /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path.replaceAll('\\', '/') : path;
      sidebar.openContent(kind, { path: normalized }, { key: normalized, destination: 'sidebar' });
    }

    function PreviewAction({ absolutePath, sessionId, t, sidebar }) {
      const [failed, setFailed] = useState(false);
      if (typeof absolutePath !== 'string' || knownBinary.test(absolutePath)) return null;
      const markdown = isMarkdown(absolutePath);
      const label = t(markdown ? 'editMarkdown' : 'edit');
      const open = () => {
        try {
          openEditor(sidebar, sessionId, absolutePath);
          setFailed(false);
        } catch {
          setFailed(true);
        }
      };
      return h('span', { style: { position: 'relative', display: 'inline-flex', alignItems: 'center' } },
        h('button', { type: 'button', title: label, 'aria-label': label, onClick: open,
          style: { ...button, display: 'inline-flex', alignItems: 'center', gap: 4, borderColor: 'transparent', background: 'transparent', minHeight: 26, padding: '2px 5px' } }, h(Pencil), markdown ? t('editSource') : label),
        failed && h('span', { role: 'alert', style: { position: 'absolute', zIndex: 1, top: '100%', right: 0, width: 180, color: errorColor, background: 'var(--dsw-alias-bg-overlay)', padding: 7, ...wrap } }, t('openFailed')));
    }

    function Title({ useTabInfo, t }) {
      const { tab } = useTabInfo();
      const filename = baseName(tab.navigation.params?.path);
      return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 } },
        h(Pencil), h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, filename ? `${t('title')} · ${filename}` : t('title')));
    }

    function Editor({ useTabInfo, sessionId, t }) {
      const { tab } = useTabInfo();
      const path = tab.navigation.params?.path;
      if (typeof path !== 'string') return h('p', { role: 'alert', style: { padding: 12 } }, t('invalid'));
      return h(Body, { key: `${sessionId}\0${path}`, sessionId, path, t, lifetime: tab.signal });
    }

    function Body({ sessionId, path, t, lifetime }) {
      const [draft, setDraft] = useState('');
      const [source, setSource] = useState(null);
      const [busy, setBusy] = useState(null);
      const [notice, setNotice] = useState(null);
      const [confirm, setConfirm] = useState(false);
      const [conflict, setConflict] = useState(false);
      const [readOnly, setReadOnly] = useState(false);
      const mounted = useRef(null);
      const running = useRef(null);
      const dirty = source !== null && source.text !== draft;
      const saveDisabled = !dirty || busy !== null || confirm || conflict || readOnly;

      async function run(action, payload) {
        if (running.current || !mounted.current || lifetime.aborted) return;
        const operation = new AbortController();
        running.current = operation;
        const signal = AbortSignal.any([mounted.current.signal, lifetime, operation.signal]);
        setBusy(action);
        setNotice(null);
        const result = await request({ action, sessionId, path, ...payload }, signal);
        if (signal.aborted) return;
        running.current = null;
        setBusy(null);
        if (result.code || (action === 'read' && typeof result.text !== 'string')) {
          const code = result.code ?? 'failed';
          if (action === 'save' && code === 'conflict') setConflict(true);
          if (action === 'save' && code === 'readonly') setReadOnly(true);
          setNotice(code);
          return;
        }
        if (action === 'read') {
          setDraft(result.text);
          setSource(result);
          setReadOnly(!result.writable);
          setConflict(false);
        } else {
          setSource((previous) => ({ ...previous, text: payload.text, version: result.version, mixed: false }));
          setNotice('saved');
        }
      }

      useEffect(() => {
        const controller = new AbortController();
        mounted.current = controller;
        void run('read');
        return () => {
          controller.abort();
          running.current?.abort();
          running.current = null;
          mounted.current = null;
        };
      }, [lifetime, sessionId, path]);

      const save = () => {
        if (saveDisabled || running.current) return;
        if (draft.length > maxFile || new TextEncoder().encode(draft).length > maxFile) { setNotice('size'); return; }
        if (source.json) { try { JSON.parse(draft); } catch { setNotice('json'); return; } }
        void run('save', { text: draft, version: source.version });
      };
      const reload = () => {
        if (dirty) setConfirm(true);
        else void run('read');
      };

      return h('section', { 'aria-label': t('title'), 'aria-busy': busy !== null,
        style: { boxSizing: 'border-box', height: '100%', minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', background: 'var(--dsw-alias-bg-base)', color: 'var(--dsw-alias-label-primary)', fontSize: 13 } },
        h('header', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minHeight: 38, padding: '5px 10px', borderBottom: '1px solid var(--dsw-alias-border-l1)' } },
          h('span', { title: path, dir: 'auto', style: { flex: '1 1 110px', minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: faint } }, baseName(path)),
          h('button', { type: 'button', disabled: busy !== null || confirm, style: { ...button, cursor: busy || confirm ? 'default' : 'pointer' }, onClick: reload }, t('reload')),
          h('button', { type: 'button', disabled: saveDisabled, style: { ...button, borderColor: saveDisabled ? 'var(--dsw-alias-border-l1)' : accent, color: saveDisabled ? faint : accent, cursor: saveDisabled ? 'default' : 'pointer' }, onClick: save }, t('save'))),
        h('div', { style: { margin: '8px 10px 5px', fontSize: 12, color: faint, ...wrap } },
          h('div', { role: 'status' }, busy ? t(busy === 'read' ? 'loading' : 'saving') : (dirty ? t('dirty') : t('clean'))),
          busy && h('progress', { 'aria-label': t(busy === 'read' ? 'loading' : 'saving'), style: { display: 'block', width: '100%', height: 5, accentColor: accent } }),
          readOnly && !busy && notice !== 'readonly' && h('div', { role: 'status' }, t('readonly')),
          source?.mixed && h('div', null, t('mixed')),
          notice && h('div', { role: notice === 'saved' ? 'status' : 'alert', style: { marginTop: 4, color: notice === 'saved' ? successColor : errorColor } }, t(notice)),
          confirm && h('div', { role: 'group', 'aria-label': t('discardPrompt'), style: { marginTop: 7, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 } },
            h('span', null, t('discardPrompt')),
            h('button', { type: 'button', style: button, onClick: () => { setConfirm(false); void run('read'); } }, t('discard')),
            h('button', { type: 'button', style: button, onClick: () => setConfirm(false) }, t('cancel')))),
        source && h('textarea', {
          'aria-label': t(isMarkdown(path) ? 'markdownSource' : 'text'), value: draft, spellCheck: false, autoComplete: 'off', autoCapitalize: 'off', wrap: 'off',
          readOnly: busy !== null || readOnly || confirm, maxLength: maxFile,
          onChange: (event) => {
            setDraft(event.target.value);
            if (notice !== 'conflict' && notice !== 'readonly') setNotice(null);
          },
          style: { flex: '1 1 auto', minWidth: 0, minHeight: 0, margin: '2px 10px 10px', padding: 10, resize: 'none', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 7, font: '13px/1.55 ui-monospace, Consolas, monospace', tabSize: 2 },
        }));
    }

    function register(ctx, name, options, component) {
      return ctx.slots.inject(name, () => ctx.slots.register({ name, locale: ns, ...options }, component));
    }

    return {
      inject: ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(ns, dicts));
        const t = ctx.locale.bind(ns);
        ctx.inject(['contextMenus'], (child) => {
          child.effect(() => child.contextMenus.register({
            id: kind, target: 'file', order: 30,
            resolve: ({ path, sessionId }) => {
              if (!isMarkdown(path) || !/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(path) || ctx.sidebarRight.mounted.getSnapshot() !== sessionId) return [];
              return [{ id: kind, label: t('editMarkdown'), failureLabel: t('openFailed'),
                run: () => openEditor(ctx.sidebarRight, sessionId, path) }];
            },
          }));
        });
        ctx.effect(() => {
          const disposeType = ctx.sidebarRightTabs.register({ id: kind, kind, keepMounted: true, title: () => t('title') });
          const disposeBody = register(ctx, 'sidebar.right.pane.tab', { key: kind }, Editor);
          const disposeTitle = register(ctx, 'sidebar.right.pane.tab.title', { key: kind }, Title);
          const disposeAction = register(ctx, 'sidebar.right.tab.document.actions', {
            id: kind, order: -10, inject: () => ({ sidebar: ctx.sidebarRight }),
          }, PreviewAction);
          return () => {
            disposeAction();
            for (const tab of ctx.sidebarRight.openTabs.getSnapshot()) {
              if (tab.kind === kind) ctx.sidebarRight.closeIn(tab.sessionId, tab.tabId);
            }
            disposeTitle();
            disposeBody();
            disposeType();
          };
        });
      },
    };
  },
});
