/**
 * Workspace session folders — browser half.
 *
 * Adds one switch to the workspace row's context menu and "..." menu, so each
 * workspace decides on its own whether its sessions get their own folder. The
 * decision lives in the Host half; this file reads it, shows it, and asks the
 * Host to change it.
 *
 * Loaded through `window.__ModuleLoader__`, so React and the shell services come
 * from the browser module table and nothing is installed twice.
 *
 * @module client.js
 */

window.__ModuleLoader__.load({
  id: 'dsh-workspace-sessions',
  factory(require) {
    /** Route the Host half serves on the shared authenticated API channel. */
    const ROUTE = '/api/workspace-sessions/mode'

    /** Copy namespace registered with the shell's `locale` service. */
    const NS = 'workspace-sessions'

    const zh = {
      menu: '会话目录',
      on: '会话目录：已启用',
      off: '会话目录：已关闭',
      enabled: '已启用会话目录：{title}',
      disabled: '已关闭会话目录：{title}',
      failed: '会话目录切换失败',
    }
    const en = {
      menu: 'Session folders',
      on: 'Session folders: on',
      off: 'Session folders: off',
      enabled: 'Session folders on: {title}',
      disabled: 'Session folders off: {title}',
      failed: 'Could not change session folders',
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

    /** Fill `{name}` placeholders without the locale service. */
    function fill(dict, key, vars) {
      const template = dict[key] ?? key
      return template.replace(/\{(\w+)\}/g, (_match, name) => String(vars?.[name] ?? ''))
    }

    return {
      inject: ['contextMenus'],
      apply(ctx) {
        const locale = ctx.get('locale')
        if (locale !== undefined) ctx.effect(() => locale.register(NS, { zh, en }), 'workspace-sessions: locales')
        const t = locale === undefined ? (key, vars) => fill(en, key, vars) : locale.bind(NS)

        /** Report one completed switch through the shell's own notice. */
        const notify = (message, ok) => ctx.contextMenus.notify(message, ok)

        // A `workspace` contribution needs no renderer: the owner dispatches the
        // key itself, so the same provider serves the right-click menu and the
        // "..." menu, both of which open the same captured workspace target.
        ctx.effect(() => ctx.contextMenus.register({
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
            return [{
              id: 'toggle',
              label: entry.enabled ? t('on') : t('off'),
              separatorBefore: true,
              run: async () => {
                const next = !entry.enabled
                try {
                  await call('POST', { path: entry.path, enabled: next })
                  notify(t(next ? 'enabled' : 'disabled', { title: entry.title }), true)
                } catch (error) {
                  notify(`${t('failed')}: ${String(error?.message ?? error)}`, false)
                }
              },
            }]
          },
        }), 'workspace-sessions: workspace menu')
      },
    }
  },
})
