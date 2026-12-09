/**
 * Workspace session folders — browser half.
 *
 * Adds one submenu to a workspace's context menu and "..." menu:
 *
 *   Workspace directory mode  ▸  Whole workspace
 *                                Separate folder per session
 *
 * The chosen mode is stored by the Host half per workspace; this file reads it,
 * marks the active entry, and asks the Host to change it.
 *
 * The module declares NO plugin-level `inject`: it applies immediately and waits
 * for the menu service through `ctx.inject`, so a service that arrives later can
 * never leave this plugin stuck in a pending state.
 *
 * @module client.js
 */

window.__ModuleLoader__.load({
  id: 'dsh-workspace-sessions',
  factory() {
    /** Route the Host half serves on the shared authenticated API channel. */
    const ROUTE = '/api/workspace-sessions/mode'

    /** Copy namespace registered with the shell's `locale` service. */
    const NS = 'workspace-sessions'

    const zh = {
      menu: '工作区目录模式',
      flat: '工作区整体模式',
      perSession: '会话独立目录模式',
      doneFlat: '{title}：改为工作区整体模式',
      donePerSession: '{title}：改为会话独立目录模式',
      failed: '工作区目录模式切换失败',
    }
    const en = {
      menu: 'Workspace directory mode',
      flat: 'Whole workspace',
      perSession: 'Separate folder per session',
      doneFlat: '{title}: whole workspace mode',
      donePerSession: '{title}: separate folder per session',
      failed: 'Could not change the workspace directory mode',
    }

    /** Read one route response, surfacing the Host's own error text. */
    async function call(method, body) {
      const response = await fetch(ROUTE, {
        method,
        credentials: 'same-origin',
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const parsed = await response.json().catch(() => undefined)
      if (parsed === undefined) throw new Error(`unexpected response (${response.status})`)
      if (parsed.ok !== true) throw new Error(parsed.error ?? `request failed (${response.status})`)
      return parsed
    }

    /**
     * Compare two workspace paths the way the Host does.
     * @param left - first path.
     * @param right - second path.
     * @returns whether both name the same directory.
     */
    function samePath(left, right) {
      const normalize = value => String(value ?? '')
        .replace(/\\/g, '/')
        .replace(/\/+$/, '')
        .toLowerCase()
      return normalize(left) === normalize(right)
    }

    /** Fill `{name}` placeholders when the locale service is absent. */
    function fill(dict, key, vars) {
      const template = dict[key] ?? key
      return template.replace(/\{(\w+)\}/g, (_match, name) => String(vars?.[name] ?? ''))
    }

    return {
      // Deliberately empty: a pending service must not keep this plugin inactive.
      inject: [],
      apply(ctx) {
        const locale = ctx.get('locale')
        if (locale !== undefined) ctx.effect(() => locale.register(NS, { zh, en }), 'workspace-sessions: locales')
        const t = locale === undefined ? (key, vars) => fill(en, key, vars) : locale.bind(NS)

        // The menu is registered once its service exists, whenever that happens.
        ctx.inject(['contextMenus'], (scope) => {
          const menus = scope.contextMenus
          if (menus === undefined) return
          /** Report one completed change through the shell's own notice. */
          const notify = (message, ok) => menus.notify(message, ok)

          scope.effect(() => menus.register({
            id: 'workspace-sessions',
            target: 'workspace',
            order: 620,
            resolve: async (target) => {
              let entry
              try {
                const result = await call('GET')
                entry = (result.workspaces ?? []).find(candidate => samePath(candidate.path, target.path))
              } catch {
                return []
              }
              if (entry === undefined) return []

              const choose = async (enabled) => {
                try {
                  await call('POST', { path: entry.path, enabled })
                  notify(t(enabled ? 'donePerSession' : 'doneFlat', { title: entry.title }), true)
                } catch (error) {
                  notify(`${t('failed')}: ${String(error?.message ?? error)}`, false)
                }
              }

              // Two mutually exclusive modes, so a disabled entry marks the
              // active one instead of a separate check line: the menu shows
              // which mode is in force and one click switches to the other.
              return [{
                id: 'mode',
                label: t('menu'),
                separatorBefore: true,
                children: [
                  {
                    id: 'flat',
                    label: t('flat'),
                    disabled: !entry.enabled,
                    run: async () => { await choose(false) },
                  },
                  {
                    id: 'per-session',
                    label: t('perSession'),
                    disabled: entry.enabled,
                    run: async () => { await choose(true) },
                  },
                ],
              }]
            },
          }), 'workspace-sessions: workspace menu')
        })
      },
    }
  },
})
