window.__ModuleLoader__.load({
  id: 'dsh-jev-auto-approve',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'jevAutoApprove';
    const CREDENTIAL_REF = 'TYPESAFE_API_KEY';

    const en = {
      summary: 'Review approval requests with TypeSafe Jev and auto-approve low-risk actions.',
      nav: 'Jev auto-approve',
      title: 'TypeSafe Jev key',
      description: 'The key is stored in the DSH credential store, not in the profile file. It is used for every approval review and for the connection test.',
      apiKey: 'API key',
      apiKeyPlaceholder: 'Paste your TypeSafe key',
      apiKeyHint: 'Saving a new key replaces the stored one immediately. The key is never shown again.',
      configured: 'Configured',
      notConfigured: 'Not configured',
      save: 'Save key',
      saving: 'Saving...',
      clear: 'Clear key',
      clearing: 'Clearing...',
      test: 'Test connection',
      testing: 'Testing...',
      saved: 'The key was saved.',
      cleared: 'The stored key was cleared.',
      keyRequired: 'Enter a TypeSafe key first.',
      saveFailed: 'The key could not be saved.',
      clearFailed: 'The key could not be cleared.',
      testOk: 'Connection OK',
      testFailed: 'Connection failed',
      stats: 'Usage',
      sinceStart: 'Since this app started',
      calls: 'Reviews',
      autoApproved: 'Auto-approved',
      asked: 'Asked a human',
      inputTokens: 'Input tokens',
      outputTokens: 'Output tokens',
      cost: 'Estimated cost',
      last: 'Last review',
      none: 'None',
      statsHint: 'Counts include every review this plugin performed after the app started. Token and cost figures come from the Jev response.',
      keyStatusUnavailable: 'Could not read the stored key status.',
      clearConfirm: 'Remove the stored TypeSafe key?',
    };

    const button = {
      height: '32px',
      padding: '0 12px',
      borderRadius: '6px',
      border: '1px solid var(--dsw-alias-border-l1)',
      background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-primary)',
      cursor: 'pointer',
      font: 'inherit',
      fontSize: '12px',
    };
    const styles = {
      page: { display: 'grid', gap: '16px' },
      card: {
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '10px',
        padding: '16px',
        background: 'var(--dsw-alias-bg-layer-1)',
        display: 'grid',
        gap: '10px',
      },
      header: { display: 'flex', alignItems: 'baseline', gap: '8px', justifyContent: 'space-between', flexWrap: 'wrap' },
      title: { fontSize: '14px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      hint: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5 },
      row: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
      input: {
        flex: '1 1 260px',
        minWidth: '220px',
        height: '32px',
        padding: '0 10px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
      },
      button,
      buttonPrimary: {
        ...button,
        background: 'var(--dsw-alias-brand-primary)',
        borderColor: 'var(--dsw-alias-brand-primary)',
        // The brand fill is near-white in the dark theme and near-black in the
        // light one; label-primary-foreground is the paired readable text color.
        color: 'var(--dsw-alias-label-primary-foreground)',
      },
      badge: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' },
      dot: (configured) => ({
        width: '8px',
        height: '8px',
        borderRadius: '50%',
        background: configured ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-idle-primary)',
      }),
      stats: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '8px' },
      stat: {
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '8px',
        padding: '10px',
        background: 'var(--dsw-alias-bg-layer-2)',
      },
      statValue: { fontSize: '18px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      statLabel: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', marginTop: '2px' },
      error: { color: 'var(--dsw-alias-state-error-primary)', fontSize: '12px', whiteSpace: 'pre-wrap' },
      notice: { color: 'var(--dsw-alias-state-success-primary)', fontSize: '12px' },
      last: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', wordBreak: 'break-word' },
    };

    /** The plugin's artwork: a Jev head with an approved-check badge, in the package icon's palette. */
    function Glyph({ size = 16 }) {
      return h(
        'svg',
        { viewBox: '0 0 64 64', width: size, height: size, 'aria-hidden': true, focusable: 'false' },
        h('rect', { x: 4, y: 4, width: 56, height: 56, rx: 14, fill: '#0f1c33' }),
        h('line', { x1: 32, y1: 18.5, x2: 32, y2: 13.5, stroke: '#6fe0ff', strokeWidth: 2.6, strokeLinecap: 'round' }),
        h('circle', { cx: 32, cy: 11.5, r: 3.1, fill: '#6fe0ff' }),
        h('rect', { x: 15, y: 18.5, width: 34, height: 27.5, rx: 9, fill: '#eef4ff' }),
        h('rect', { x: 23.5, y: 28, width: 6.2, height: 8.4, rx: 3.1, fill: '#0f1c33' }),
        h('rect', { x: 34.3, y: 28, width: 6.2, height: 8.4, rx: 3.1, fill: '#0f1c33' }),
        h('circle', { cx: 48, cy: 47, r: 9.6, fill: '#16c784', stroke: '#0f1c33', strokeWidth: 2.6 }),
        h('path', {
          d: 'M43.4 47.3l3.2 3.3 6-7',
          fill: 'none',
          stroke: '#ffffff',
          strokeWidth: 2.9,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      );
    }

    function FormPage(props) {
      const { t } = props;
      const [key, setKey] = React.useState('');
      const [credential, setCredential] = React.useState(null);
      const [stats, setStats] = React.useState(null);
      const [busy, setBusy] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [error, setError] = React.useState('');

      const loadCredential = async () => {
        try {
          const response = await props.readCredential();
          if (response !== undefined && response.ok) {
            const info = response.value?.[CREDENTIAL_REF];
            setCredential(info ?? { configured: false, writable: true });
          } else {
            setCredential({ configured: false, writable: true });
            setError(response?.error?.message ?? t('keyStatusUnavailable'));
          }
        } catch (err) {
          setCredential({ configured: false, writable: true });
          setError(err instanceof Error ? err.message : String(err));
        }
      };
      const loadStats = async () => {
        try {
          setStats(await props.loadStats());
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      };

      React.useEffect(() => {
        let alive = true;
        void (async () => {
          await loadCredential();
          if (alive) await loadStats();
        })();
        const timer = setInterval(() => {
          if (alive) void loadStats();
        }, 5000);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, []);

      const configured = credential?.configured === true;
      const save = async () => {
        if (key.trim().length === 0) {
          setNotice('');
          setError(t('keyRequired'));
          return;
        }
        setBusy('save');
        setError('');
        setNotice('');
        try {
          const response = await props.saveKey(key.trim());
          if (response !== undefined && response.ok) {
            setKey('');
            setNotice(t('saved'));
            await loadCredential();
            await loadStats();
          } else {
            setError(response?.error?.message ?? t('saveFailed'));
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy('');
        }
      };
      const clear = async () => {
        if (!window.confirm(t('clearConfirm'))) return;
        setBusy('clear');
        setError('');
        setNotice('');
        try {
          const response = await props.clearKey();
          if (response !== undefined && response.ok) {
            setNotice(t('cleared'));
            await loadCredential();
            await loadStats();
          } else {
            setError(response?.error?.message ?? t('clearFailed'));
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy('');
        }
      };
      const test = async () => {
        setBusy('test');
        setError('');
        setNotice('');
        try {
          const result = await props.testConnection();
          if (result?.ok) {
            setNotice(`${t('testOk')} - ${result.model ?? ''} ${result.latencyMs ?? ''} ms`.trim());
          } else {
            setError(`${t('testFailed')}: ${result?.error ?? 'unknown'}`);
          }
          await loadStats();
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
        setBusy('');
      };

      const values = [
        [t('calls'), stats?.reviews ?? 0],
        [t('autoApproved'), stats?.allowed ?? 0],
        [t('asked'), stats?.asked ?? 0],
        [t('inputTokens'), (stats?.inputTokens ?? 0).toLocaleString()],
        [t('outputTokens'), (stats?.outputTokens ?? 0).toLocaleString()],
        [t('cost'), `$${(stats?.costUsd ?? 0).toFixed(6)}`],
      ];
      const lastText =
        stats?.last === null || stats?.last === undefined
          ? t('none')
          : `${stats.last.outcome} - ${stats.last.tool}${stats.last.reason ? ` (${stats.last.reason})` : ''}`;

      return h(
        'div',
        { style: styles.page },
        h(
          'section',
          { style: styles.card },
          h(
            'div',
            { style: styles.header },
            h('div', { style: styles.title }, t('title')),
            h(
              'div',
              { style: styles.badge },
              h('span', { style: styles.dot(configured), 'aria-hidden': true }),
              configured ? t('configured') : t('notConfigured'),
            ),
          ),
          h('div', { style: styles.hint }, t('description')),
          h('label', { style: styles.hint, htmlFor: 'jev-auto-key' }, t('apiKey')),
          h(
            'div',
            { style: styles.row },
            h('input', {
              id: 'jev-auto-key',
              type: 'password',
              autoComplete: 'off',
              spellCheck: false,
              placeholder: t('apiKeyPlaceholder'),
              value: key,
              onChange: (event) => setKey(event.target.value),
              style: styles.input,
            }),
            h(
              'button',
              { type: 'button', style: styles.buttonPrimary, disabled: busy !== '', onClick: save },
              busy === 'save' ? t('saving') : t('save'),
            ),
            h(
              'button',
              { type: 'button', style: styles.button, disabled: busy !== '' || !configured, onClick: clear },
              busy === 'clear' ? t('clearing') : t('clear'),
            ),
            h(
              'button',
              { type: 'button', style: styles.button, disabled: busy !== '' || !configured, onClick: test },
              busy === 'test' ? t('testing') : t('test'),
            ),
          ),
          h('div', { style: styles.hint }, t('apiKeyHint')),
          notice ? h('div', { style: styles.notice }, notice) : null,
          error ? h('div', { style: styles.error }, error) : null,
        ),
        h(
          'section',
          { style: styles.card },
          h(
            'div',
            { style: styles.header },
            h('div', { style: styles.title }, t('stats')),
            h('div', { style: styles.hint }, t('sinceStart')),
          ),
          h(
            'div',
            { style: styles.stats },
            values.map(([label, value]) =>
              h(
                'div',
                { key: label, style: styles.stat },
                h('div', { style: styles.statValue }, String(value)),
                h('div', { style: styles.statLabel }, label),
              ),
            ),
          ),
          h('div', { style: styles.last }, `${t('last')}: ${lastText}`),
          h('div', { style: styles.hint }, t('statsHint')),
        ),
      );
    }

    function Page(props) {
      return props.view === 'summary' ? props.t('summary') : h(FormPage, props);
    }

    /** The Settings navigation entry and the Plugins row's configure page share this id. */
    const SETTINGS_ID = 'jev-auto-approve';

    return {
      inject: ['slots', 'locale', 'remote', 'remote.credentials'],
      apply(ctx) {
        const t = ctx.locale.bind(NS);
        ctx.effect(() => ctx.locale.register(NS, { en }), 'jev-auto-approve: dictionaries');

        /** Data and actions the page needs; every registration below hands it the same set. */
        const pageInject = () => ({
          readCredential: () => ctx.remote.credentials.describe([CREDENTIAL_REF]),
          saveKey: (value) => ctx.remote.credentials.set(CREDENTIAL_REF, value),
          clearKey: () => ctx.remote.credentials.unset(CREDENTIAL_REF),
          testConnection: async () => {
            const response = await fetch('/jev-auto/test', {
              method: 'POST',
              headers: { 'x-jev-auto': 'test' },
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return await response.json();
          },
          loadStats: async () => {
            const response = await fetch('/jev-auto/stats', {
              headers: { accept: 'application/json' },
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return await response.json();
          },
        });

        // Settings → Jev auto-approve: the key page as its own Settings entry,
        // next to the shipped sections, instead of only behind the Plugins row.
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: SETTINGS_ID,
              order: 32,
              label: () => t('nav'),
              locale: NS,
              inject: pageInject,
            },
            Page,
          ),
        );

        // The navigation glyph for that entry, drawn from the same artwork as icon.svg.
        ctx.slots.inject('settings.section.icon', () =>
          ctx.slots.register({ name: 'settings.section.icon', id: SETTINGS_ID, order: 32 }, Glyph),
        );

        // Plugins → Jev auto-approve → Configure keeps working: the same page
        // stays reachable from the row the bundle declares.
        ctx.slots.inject('plugins.row.config', () =>
          ctx.slots.register(
            {
              name: 'plugins.row.config',
              key: 'dsh-jev-auto-approve#jev-auto-approve',
              locale: NS,
              inject: pageInject,
            },
            Page,
          ),
        );
      },
    };
  },
});
