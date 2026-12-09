/**
 * Workspace session folders — browser half.
 *
 * Adds one submenu to a workspace's context menu and "..." menu:
 *
 *   Workspace directory mode  ▸  ✓ Whole workspace
 *                                ✓ Separate folder per session
 *
 * The active mode carries a check mark, so the menu shows the current state
 * instead of asking the reader to remember it. The choice is stored per
 * workspace by the Host half; this file reads it and asks the Host to change it.
 *
 * IMPORTANT: at activation time the shell has not yet provided `contextMenus` or
 * `locale` — only `slots` exists. The plugin therefore declares no inject gate
 * and acquires both services through `ctx.inject`, which is also why every
 * translation is resolved lazily at menu-open time rather than at apply time.
 *
 * @module client.js
 */

window.__ModuleLoader__.load({
  id: 'dsh-workspace-sessions',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Route the Host half serves on the shared authenticated API channel. */
    const ROUTE = '/api/workspace-sessions/mode'

    /** Copy namespace registered with the shell's `locale` service. */
    const NS = 'workspace-sessions'

    /** Check-mark icon key, rendered by the occupant registered below. */
    const CHECK_ICON = 'workspace-sessions.check'

    const zh = {
      menu: '工作区目录模式',
      flat: '工作区整体模式',
      perSession: '会话独立目录模式',
      flatHint: '所有会话共用工作区根目录',
      perSessionHint: '每个会话使用独立子文件夹',
      doneFlat: '已切换为工作区整体模式：{title}',
      donePerSession: '已切换为会话独立目录模式：{title}',
      failed: '工作区目录模式切换失败',
    }
    const en = {
      menu: 'Workspace directory mode',
      flat: 'Whole workspace',
      perSession: 'Separate folder per session',
      flatHint: 'Every session shares the workspace root',
      perSessionHint: 'Each session gets its own subfolder',
      doneFlat: 'Switched to whole workspace mode: {title}',
      donePerSession: 'Switched to a folder per session: {title}',
      failed: 'Could not change the workspace directory mode',
    }

    /** Pick the dictionary matching the page language. */
    const preferred = () => {
      try {
        return String(navigator.language ?? '').toLowerCase().startsWith('zh') ? zh : en
      } catch {
        return zh
      }
    }

    /** Resolve one key, preferring the shell's locale service when present. */
    const translate = (ctx, key, vars) => {
      try {
        const locale = ctx.get('locale')
        if (locale !== undefined) return locale.bind(NS)(key, vars)
      } catch {
        // A missing or late locale service must not break the menu.
      }
      const dict = preferred()
      const template = dict[key] ?? en[key] ?? key
      return template.replace(/\{(\w+)\}/g, (_match, name) => String(vars?.[name] ?? ''))
    }

    /** One GET or POST against the Host route, surfacing its own error text. */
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

    /** Compare two workspace paths the way the Host does. */
    const samePath = (left, right) => {
      const normalize = value => String(value ?? '')
        .replace(/\\/g, '/')
        .replace(/\/+$/, '')
        .toLowerCase()
      return normalize(left) === normalize(right)
    }

    /**
     * A rounded green check, drawn as a filled circle with a white tick.
     *
     * The menu renders icons in its own fixed icon column, so this glyph cannot
     * shift when the label length changes, and every row aligns on the same
     * baseline. The padding keeps it optically centred in that 16px cell instead
     * of touching the row text.
     */
    function CheckIcon() {
      return h('svg', {
        viewBox: '0 0 16 16',
        width: 16,
        height: 16,
        'aria-hidden': true,
        focusable: false,
        style: { display: 'block', flex: '0 0 auto' },
      },
      // Soft disc: a light halo keeps the green readable in both themes.
      h('circle', { cx: 8, cy: 8, r: 7.25, fill: '#22c55e', fillOpacity: 0.16 }),
      h('circle', { cx: 8, cy: 8, r: 5.75, fill: '#22c55e' }),
      h('path', {
        d: 'M5.3 8.15L7.15 10L10.75 6.4',
        fill: 'none',
        stroke: '#ffffff',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
    }

    return {
      // Empty on purpose: a not-yet-provided service must never stall activation.
      inject: [],
      apply(ctx) {
        // The check glyph lives in the menu's own keyed icon slot. `slots` is the
        // one service already available at activation time. A generator body is
        // the shipped pattern: each `yield` registers one occupant.
        try {
          ctx.slots.inject('contextMenu.icon', function* () {
            yield ctx.slots.register({ name: 'contextMenu.icon', key: CHECK_ICON }, CheckIcon)
          })
        } catch {
          // Without the icon slot the modes still work; only the check is lost.
        }

        // Localized copy is registered whenever the locale service shows up.
        ctx.inject(['locale'], (scope) => {
          scope.effect(() => scope.locale.register(NS, { zh, en }), 'workspace-sessions: locales')
        })

        // The menu is registered whenever its service shows up.
        ctx.inject(['contextMenus'], (scope) => {
          const menus = scope.contextMenus
          if (menus === undefined) return

          scope.effect(() => menus.register({
            id: 'workspace-sessions',
            target: 'workspace',
            order: 620,
            resolve: async (target) => {
              const t = (key, vars) => translate(ctx, key, vars)
              const path = typeof target?.path === 'string' ? target.path : undefined
              if (path === undefined) return []

              // A failed read still offers both modes, just without a check:
              // hiding the menu entirely would look like the feature vanished.
              // A successful read that does not list this workspace is different:
              // the menu simply does not belong to it.
              let enabled
              let title = typeof target?.displayTitle === 'string' ? target.displayTitle : ''
              try {
                const result = await call('GET')
                const entry = (result.workspaces ?? []).find(candidate => samePath(candidate.path, path))
                if (entry === undefined) return []
                enabled = entry.enabled === true
                if (typeof entry.title === 'string' && entry.title.length > 0) title = entry.title
              } catch {
                enabled = undefined
              }

              const choose = async next => {
                try {
                  await call('POST', { path, enabled: next })
                  menus.notify(t(next ? 'donePerSession' : 'doneFlat', { title }), true)
                } catch (error) {
                  menus.notify(`${t('failed')}: ${String(error?.message ?? error)}`, false)
                }
              }

              // Exactly one mode is in force. The active entry carries the green
              // check in the menu's own icon column: that column has a fixed
              // width, so the glyph never shifts with the label text and both
              // rows stay aligned on the same edge.
              return [{
                id: 'mode',
                label: t('menu'),
                separatorBefore: true,
                children: [
                  {
                    id: 'flat',
                    label: t('flat'),
                    ...(enabled === false ? { icon: { key: CHECK_ICON } } : {}),
                    run: async () => { await choose(false) },
                  },
                  {
                    id: 'per-session',
                    label: t('perSession'),
                    ...(enabled === true ? { icon: { key: CHECK_ICON } } : {}),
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
