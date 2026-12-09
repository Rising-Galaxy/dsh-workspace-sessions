/**
 * Load the browser half in Node with a stubbed module loader and Cordis context,
 * then assert the menu structure, the check-mark state, and the lazy locale use.
 * Run with: node scripts/client-check.mjs
 */
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

const registrations = []
const iconRegistrations = []
const notices = []
let loadedId
let factory

// The browser module table provides React; the stub returns what the module uses.
const React = {
  createElement: (type, props, ...children) => ({ type, props, children }),
}

globalThis.window = {
  __ModuleLoader__: {
    load(definition) {
      loadedId = definition.id
      factory = definition.factory
    },
  },
}
globalThis.document = { title: '', head: { appendChild() {} }, createElement: () => ({}) }
// Node 22 exposes `navigator` as a getter-only global; define it instead.
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

// Execute the bundle exactly as the kernel does: it calls load() at module scope.
new Function('window', source)(globalThis.window)

if (loadedId !== 'dsh-workspace-sessions') throw new Error(`unexpected module id: ${String(loadedId)}`)
if (typeof factory !== 'function') throw new Error('the module did not export a factory')

/** Minimal Cordis-like context for one client plugin. */
function makeContext({ withMenus = false, withLocale = false } = {}) {
  const deferred = []
  const registered = new Map()
  const services = {}

  const localeStub = {
    register(namespace, dictionaries) {
      if (namespace !== 'workspace-sessions') throw new Error(`unexpected namespace ${namespace}`)
      if (dictionaries.zh === undefined || dictionaries.en === undefined) {
        throw new Error('both dictionaries are required')
      }
      return () => {}
    },
    bind() {
      return (key, vars) => {
        const dict = {
          menu: '工作区目录模式',
          flat: '工作区整体模式',
          perSession: '会话独立目录模式',
          doneFlat: `已切换为工作区整体模式：${vars?.title ?? ''}`,
          donePerSession: `已切换为会话独立目录模式：${vars?.title ?? ''}`,
          failed: '工作区目录模式切换失败',
        }
        return dict[key] ?? key
      }
    },
  }
  const menusStub = {
    register(contribution) {
      registrations.push(contribution)
      return () => {}
    },
    notify(message, ok) {
      notices.push({ message, ok })
    },
  }

  const ctx = {
    slots: {
      // The shipped pattern: the callback is a generator that yields registrations.
      inject(key, callback) {
        for (const value of callback()) {
          if (value !== undefined) iconRegistrations.push({ key, value })
        }
        return () => {}
      },
      register(definition, component) {
        return { definition, component }
      },
    },
    get(name) {
      return registered.get(name) ?? (name === 'contextMenus' && withMenus ? menusStub : undefined)
    },
    // Cordis runs the callback once the injected services exist. The stub runs
    // it immediately when they are available, and otherwise records the deferral
    // so the check can prove activation is not gated on them.
    inject(names, callback) {
      const available = names.every(name => ctx.get(name) !== undefined)
      if (!available) {
        deferred.push(names)
        return () => {}
      }
      const scope = { ...ctx, effect: ctx.effect }
      for (const name of names) scope[name] = ctx.get(name)
      callback(scope)
      return () => {}
    },
    effect(execute, label) {
      execute()
      return () => {}
    },
  }
  if (withLocale) {
    registered.set('locale', localeStub)
    ctx.locale = localeStub
  }
  if (withMenus) {
    registered.set('contextMenus', menusStub)
    ctx.contextMenus = menusStub
  }
  return { ctx, deferred }
}

const moduleFace = factory(name => {
  if (name === 'react') return React
  throw new Error(`unexpected runtime import: ${name}`)
})

// Activation must not depend on any service: the shell provides only `slots`
// when this module applies, so a non-empty inject list would stall the plugin.
if (!Array.isArray(moduleFace.inject)) throw new Error('the plugin must declare inject')
if (moduleFace.inject.length !== 0) throw new Error('the plugin must not gate activation on a service')
if (typeof moduleFace.apply !== 'function') throw new Error('the plugin must export apply')

// --- activation in the real order: no menus, no locale -----------------------
const early = makeContext()
moduleFace.apply(early.ctx)
if (early.deferred.length !== 2) {
  throw new Error(`both services must be deferred, got ${JSON.stringify(early.deferred)}`)
}
if (registrations.length !== 0) throw new Error('no menu may be registered before its service exists')
// The check travels as a self-contained image, so no icon component (and no
// icon-slot registration) is needed: the host renders `icon.src` directly.
if (iconRegistrations.length !== 0) throw new Error('the check must not depend on the icon slot')

// --- the deferred path registers the menu and the copy ----------------------
const late = makeContext({ withMenus: true, withLocale: true })
moduleFace.apply(late.ctx)
if (late.deferred.length !== 0) throw new Error('nothing should be deferred when both services exist')
if (registrations.length !== 1) throw new Error(`expected one menu contribution, got ${registrations.length}`)

const contribution = registrations[0]
if (contribution.target !== 'workspace') throw new Error(`unexpected target: ${String(contribution.target)}`)
if (contribution.id !== 'workspace-sessions') throw new Error(`unexpected id: ${String(contribution.id)}`)

/** Serve the Host route for one workspace state. */
const serve = (enabled) => {
  globalThis.fetch = async (url, init) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(init.body)
      return new Response(JSON.stringify({
        ok: true,
        workspaces: [{ path: body.path, title: '默认工作区', enabled: body.enabled }],
      }), { status: 200 })
    }
    return new Response(JSON.stringify({
      ok: true,
      workspaces: [{ path: 'D:\\ws', title: '默认工作区', enabled }],
    }), { status: 200 })
  }
}

/** Resolve the submenu for one workspace state. */
const resolveWith = async (enabled) => {
  serve(enabled)
  const actions = await contribution.resolve({ workspaceId: 'w1', path: 'D:\\ws', displayTitle: '默认工作区' })
  if (!Array.isArray(actions) || actions.length !== 1) throw new Error(`expected one submenu, got ${JSON.stringify(actions)}`)
  const submenu = actions[0]
  if (submenu.label !== '工作区目录模式') throw new Error(`unexpected submenu label: ${String(submenu.label)}`)
  if (!Array.isArray(submenu.children) || submenu.children.length !== 2) {
    throw new Error(`expected two modes, got ${JSON.stringify(submenu.children)}`)
  }
  return submenu.children
}

// Per-session mode: the check sits on that entry and only that entry.
const perSessionActive = await resolveWith(true)
if (String(perSessionActive[0].label).includes('✓')) {
  throw new Error(`the inactive mode must not carry a check: ${perSessionActive[0].label}`)
}
if (!String(perSessionActive[1].label).includes('✓')) {
  throw new Error(`the active mode must carry a check: ${perSessionActive[1].label}`)
}

// Whole-workspace mode: the check moves to the other entry, and only there.
const flatActive = await resolveWith(false)
if (!String(flatActive[0].label).includes('✓')) {
  throw new Error(`the check must move to the active mode: ${flatActive[0].label}`)
}
if (String(flatActive[1].label).includes('✓')) {
  throw new Error(`the inactive mode must not carry a check: ${flatActive[1].label}`)
}

// The state rides the label text: an icon that has no renderer draws nothing at
// all, which made an icon-only marker silently disappear.
for (const children of [perSessionActive, flatActive]) {
  for (const entry of children) {
    if (entry.icon !== undefined) throw new Error('the marker must not depend on the icon slot')
  }
  const marked = children.filter(entry => String(entry.label).includes('✓'))
  if (marked.length !== 1) throw new Error(`exactly one mode must be marked, got ${marked.length}`)
}

// Both rows keep the same *prefix* width, so the two options stay aligned
// whichever one is active. Compare the prefixes, not the whole labels: the mode
// names differ in length by design.
const activeLabel = String(flatActive[0].label)
const idleLabel = String(flatActive[1].label)
const activePrefix = [...activeLabel].slice(0, 2).join('')
const idlePrefix = [...idleLabel].slice(0, 2).join('')
if (activePrefix !== '✓ ') throw new Error(`unexpected active prefix: ${JSON.stringify(activePrefix)}`)
if (idlePrefix !== '\u2007\u2007') throw new Error(`unexpected idle prefix: ${JSON.stringify(idlePrefix)}`)
if ([...activePrefix].length !== [...idlePrefix].length) {
  throw new Error('both rows must use a prefix of the same width')
}

// Both entries stay clickable, so the menu never looks disabled.
for (const entry of flatActive) {
  if (entry.disabled === true) throw new Error('a mode entry must stay selectable')
}

// Choosing a mode writes it and reports success with the localized sentence.
await flatActive[0].run()
if (notices.length !== 1) throw new Error(`expected one notice, got ${notices.length}`)
if (notices[0].ok !== true) throw new Error(`the switch must report success: ${JSON.stringify(notices[0])}`)
if (!String(notices[0].message).includes('工作区整体模式')) {
  throw new Error(`unexpected notice: ${String(notices[0].message)}`)
}

// An unknown workspace yields no submenu, so no empty row appears.
const unknown = await contribution.resolve({ workspaceId: 'w2', path: 'D:\\elsewhere', displayTitle: 'x' })
if (unknown.length !== 0) throw new Error('an unknown workspace must yield no action')

console.log('client-check: passed')
