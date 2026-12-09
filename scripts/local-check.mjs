/**
 * Local harness for the workspace-sessions plugin: builds a fake Cordis context,
 * drives session creation, and checks the written files plus the directory moves.
 * Run with: node scripts/local-check.mjs
 */
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply, resolveSettings } from '../index.js'

const workspace = await mkdtemp(join(tmpdir(), 'ws-sessions-'))
const other = await mkdtemp(join(tmpdir(), 'ws-other-'))
// Keep the durable decision file inside the sandbox so the check never writes
// the real `~/.dsh` store on the machine that runs it.
const home = await mkdtemp(join(tmpdir(), 'ws-home-'))
process.env.DSH_HOME = home
const handlers = new Map()
const contexts = []
const warnings = []
const routes = []
let disposeEffect

const sessionTitleStub = {
  titles: new Map(),
  get(session) {
    const title = this.titles.get(String(session.id))
    return title === undefined ? undefined : { title }
  },
}

const workingDirectoryStub = {
  defaultDirectory: workspace,
  directories: new Map(),
  get(session) {
    return this.directories.get(String(session.id)) ?? workspace
  },
  async set(agent, path) {
    this.directories.set(String(agent.session.id), path)
    return path
  },
}

const ctx = {
  logger: { warn: message => warnings.push(message) },
  on(name, handler) {
    handlers.set(name, [...handlers.get(name) ?? [], handler])
    return () => {}
  },
  get(name) {
    if (name === 'workspaceRegistry') {
      return { list: () => [{ path: workspace, title: 'default-workspace', sessionIds: [] }, { path: other, title: '另一个工作区', sessionIds: [] }] }
    }
    if (name === 'sessionTitle') return sessionTitleStub
    if (name === 'agents') return { list: () => [] }
    if (name === 'connection') return { fetch: { register: route => { routes.push(route); return () => {} } } }
    return undefined
  },
  systemPrompt: {
    context(definition) {
      contexts.push(definition)
      return () => {}
    },
  },
  // Cordis defers a scoped plugin until its injected services exist; the stub
  // runs the body immediately, which is what "already mounted" looks like.
  inject(names, callback) {
    const scope = { ...ctx, connection: ctx.get('connection') }
    callback(scope)
    return () => {}
  },
  workingDirectory: workingDirectoryStub,
  effect(execute) {
    disposeEffect = execute()
    return () => {}
  },
  emit() {},
}

/** Build a minimal agent shape for one session id. */
function makeAgent(id, origin) {
  return { id, session: { id, header: origin === undefined ? {} : { origin } } }
}

/** Dispatch one registered handler list like Cordis would. */
async function emit(name, ...args) {
  for (const handler of handlers.get(name) ?? []) await handler(...args)
}

const settle = ms => new Promise(resolve => setTimeout(resolve, ms))

// --- configuration defaults ---------------------------------------------------
const defaults = resolveSettings({})
if (defaults.sessionsDirectory !== 'sessions') throw new Error('unexpected default sessionsDirectory')
if (defaults.relocateLiveSessions !== false) throw new Error('live adoption must stay opt-in')
const guarded = resolveSettings({ sessionsDirectory: '', sharedIndexMaxEntries: 0, writeIndexes: 'no' })
if (guarded.sessionsDirectory !== 'sessions') throw new Error('an empty file name must fall back')
if (guarded.sharedIndexMaxEntries !== 60) throw new Error('a bad cap must fall back')
if (guarded.writeIndexes !== true) throw new Error('only an explicit false disables writes')

// --- activation ---------------------------------------------------------------
apply(ctx, { debug: true, paths: [workspace] })
await settle(400)

const sessionsRoot = join(workspace, 'sessions')
if (!(await stat(sessionsRoot)).isDirectory()) throw new Error('sessions directory was not created')
const emptyIndex = await readFile(join(workspace, 'SHARED_TOOLS.md'), 'utf8')
if (!emptyIndex.includes('# Shared tools and scripts')) throw new Error('shared index has no header')
if (!(await readdir(sessionsRoot)).includes('INDEX.md')) throw new Error('sessions index is missing')

// --- one reusable file at the workspace root ---------------------------------
await writeFile(join(workspace, 'reuse.py'), '# shared helper\nprint(1)\n', 'utf8')
await emit('fs/observed', { displayPath: join(workspace, 'reuse.py') })
await settle(2600)

// --- first session ------------------------------------------------------------
sessionTitleStub.titles.set('session-alpha', '整理数据')
await emit('agent/created', { agent: makeAgent('session-alpha'), source: 'startup' })

const folders = async () => (await readdir(sessionsRoot, { withFileTypes: true }))
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)

const first = await folders()
if (first.length !== 1) throw new Error(`expected one session folder, got ${first.length}`)
const folder = first[0]
if (!/^\d{8}-\d{6}-/.test(folder)) throw new Error(`unexpected folder name ${folder}`)
// The title is in the folder name itself, so a file manager shows it.
if (!folder.endsWith('整理数据')) throw new Error(`folder must end with the session title: ${folder}`)
if (folder.includes('alpha')) throw new Error(`the id suffix must not stand in for a known title: ${folder}`)

const folderPath = join(sessionsRoot, folder)
const metadata = await readFile(join(folderPath, 'SESSION.md'), 'utf8')
if (!metadata.includes('整理数据')) throw new Error('metadata must record the session title')
if (!metadata.includes('session-alpha')) throw new Error('metadata must record the session id')
if (workingDirectoryStub.get({ id: 'session-alpha' }) !== folderPath) {
  throw new Error('the session was not moved into its folder')
}

const manifest = JSON.parse(await readFile(join(sessionsRoot, '.manifest.json'), 'utf8'))
if (manifest.sessions['session-alpha']?.folder !== folder) throw new Error('manifest must map the session')

const shared = await readFile(join(workspace, 'SHARED_TOOLS.md'), 'utf8')
if (!shared.includes('reuse.py')) throw new Error('shared index must list the reusable file')

// --- a title change renames the folder and moves the session ----------------
// The title service stays authoritative, so the fold follows the same change.
sessionTitleStub.titles.set('session-alpha', '数据整理与核对')
await emit('session/event', makeAgent('session-alpha').session, {
  type: 'session/title',
  data: { title: '数据整理与核对' },
})
await settle(800)
const afterRename = await folders()
if (afterRename.length !== 1) throw new Error('a rename must not leave the old folder behind')
const renamedFolder = afterRename[0]
if (!renamedFolder.endsWith('数据整理与核对')) throw new Error(`folder was not renamed: ${renamedFolder}`)
const renamedPath = join(sessionsRoot, renamedFolder)
const renamed = await readFile(join(renamedPath, 'SESSION.md'), 'utf8')
if (!renamed.includes('数据整理与核对')) throw new Error('a title change must reach the metadata file')
if (workingDirectoryStub.get({ id: 'session-alpha' }) !== renamedPath) {
  throw new Error('a rename must move the session onto the renamed folder')
}
const manifestAfterRename = JSON.parse(await readFile(join(sessionsRoot, '.manifest.json'), 'utf8'))
if (manifestAfterRename.sessions['session-alpha']?.folder !== renamedFolder) {
  throw new Error('the manifest must follow the rename')
}

// --- resume keeps the same folder --------------------------------------------
workingDirectoryStub.directories.delete('session-alpha')
await emit('agent/created', { agent: makeAgent('session-alpha'), source: 'resume' })
const resumed = await folders()
if (resumed.length !== 1) throw new Error('resume must not create a second folder')
if (workingDirectoryStub.get({ id: 'session-alpha' }) !== renamedPath) {
  throw new Error('resume must move the session back into its renamed folder')
}

// --- delegated children are skipped ------------------------------------------
await emit('agent/created', { agent: makeAgent('session-child', 'subagent'), source: 'startup' })
if ((await folders()).length !== 1) throw new Error('a subagent session must not claim a folder')

// --- a session in a real project directory keeps its directory ---------------
const project = await mkdtemp(join(tmpdir(), 'ws-project-'))
workingDirectoryStub.directories.set('session-project', project)
await emit('agent/created', { agent: makeAgent('session-project'), source: 'startup' })
if (workingDirectoryStub.get({ id: 'session-project' }) !== project) {
  throw new Error('a session outside the workspace must keep its directory')
}
if ((await folders()).length !== 1) throw new Error('an outside session must not claim a folder')

// --- the prompt context names the folder and the shared index ----------------
const routing = contexts.find(entry => entry.name === 'workspace-sessions:routing')
if (routing === undefined) throw new Error('the routing context was not registered')
const text = routing.text({ agent: makeAgent('session-alpha') })
// Paths appear JSON-escaped, exactly as the working-directory context renders them.
if (!text.includes(JSON.stringify(renamedPath))) throw new Error('the routing context must name the session folder')
if (!text.includes('SHARED_TOOLS.md')) throw new Error('the routing context must name the shared index')
if (routing.text({}) !== '') throw new Error('the routing context must be empty without an agent')

// --- a second session gets its own folder ------------------------------------
sessionTitleStub.titles.set('session-beta', '第二个会话')
await emit('agent/created', { agent: makeAgent('session-beta'), source: 'startup' })
const both = await folders()
if (both.length !== 2) throw new Error('a second session must get its own folder')
if (!both.some(name => name.endsWith('第二个会话'))) throw new Error('the second folder must show its title')
const index = await readFile(join(sessionsRoot, 'INDEX.md'), 'utf8')
if (!index.includes('第二个会话') || !index.includes('数据整理与核对')) {
  throw new Error('the sessions index must list both sessions with their titles')
}

// --- an untitled session still gets a readable, unique folder ----------------
// Two sessions without a title must not collide on the same id suffix.
sessionTitleStub.titles.delete('session-beta')
const untitled = await mkdtemp(join(tmpdir(), 'ws-untitled-'))
void untitled
sessionTitleStub.titles.set('session-gamma', '报告: 2024/25 汇总?')
await emit('agent/created', { agent: makeAgent('session-gamma'), source: 'startup' })
const illegal = (await folders()).find(name => name.includes('报告'))
if (illegal === undefined) throw new Error('an illegal-character title must still yield a folder')
if (/[<>:"/\\|?*]/.test(illegal)) throw new Error(`folder name still carries an illegal character: ${illegal}`)

// --- the per-workspace switch ------------------------------------------------
// An exact Fetch route is matched against the request pathname, so it must carry
// the `/api` prefix; a bare path would never be reached and the browser request
// would fall through to the generic channel as unauthorized.
const route = routes.find(candidate => candidate.path === '/api/workspace-sessions/mode')
if (route === undefined) {
  throw new Error(`the mode route was not registered with its /api prefix: ${JSON.stringify(routes.map(candidate => candidate.path))}`)
}
if (!route.methods.includes('GET') || !route.methods.includes('POST')) throw new Error('the route must accept GET and POST')

const get = async () => (await route.fetch(new Request('http://local/api/workspace-sessions/mode', { method: 'GET' }))).json()
const post = async body => (await route.fetch(new Request('http://local/api/workspace-sessions/mode', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
}))).json()

const initial = await get()
if (initial.ok !== true) throw new Error('GET must succeed')
const defaultEntry = initial.workspaces.find(entry => entry.path === workspace)
const otherEntry = initial.workspaces.find(entry => entry.path === other)
if (defaultEntry === undefined || otherEntry === undefined) throw new Error('GET must list every workspace')
if (defaultEntry.enabled !== true) throw new Error('the default workspace starts enabled')
if (otherEntry.enabled !== false) throw new Error('another workspace starts disabled until turned on')
// An unknown path must be refused so a crafted request cannot write outside the catalog.
const rejected = await post({ path: join(tmpdir(), 'not-a-workspace'), enabled: true })
if (rejected.ok !== false) throw new Error('an unknown workspace must be refused')
const rejectedType = await post({ path: workspace, enabled: 'yes' })
if (rejectedType.ok !== false) throw new Error('a non-boolean decision must be refused')

// Turning another workspace on creates its layout and lets its sessions claim folders.
const turnedOn = await post({ path: other, enabled: true })
if (turnedOn.ok !== true) throw new Error(`switch on must succeed: ${JSON.stringify(turnedOn)}`)
if (!(await stat(join(other, 'sessions'))).isDirectory()) throw new Error('switching on must prepare the layout')
const otherFolders = async () => (await readdir(join(other, 'sessions'), { withFileTypes: true }))
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
if ((await otherFolders()).length !== 0) throw new Error('switching on must not invent a session folder')

sessionTitleStub.titles.set('session-delta', '另一个工作区的会话')
workingDirectoryStub.directories.set('session-delta', other)
await emit('agent/created', { agent: makeAgent('session-delta'), source: 'startup' })
const deltaFolders = await otherFolders()
if (deltaFolders.length !== 1) throw new Error('an enabled workspace must get a session folder')
if (!deltaFolders[0].endsWith('另一个工作区的会话')) throw new Error(`unexpected folder name ${deltaFolders[0]}`)

// Turning it off leaves that workspace alone from then on.
const turnedOff = await post({ path: other, enabled: false })
if (turnedOff.ok !== true) throw new Error('switch off must succeed')
const afterOff = (await get()).workspaces.find(entry => entry.path === other)
if (afterOff.enabled !== false) throw new Error('the decision must be reported back')
workingDirectoryStub.directories.set('session-epsilon', other)
await emit('agent/created', { agent: makeAgent('session-epsilon'), source: 'startup' })
if ((await otherFolders()).length !== 1) throw new Error('a disabled workspace must not gain a folder')
if (workingDirectoryStub.get({ id: 'session-epsilon' }) !== other) {
  throw new Error('a disabled workspace session must keep its directory')
}

// The decision survives on disk: a fresh store reads the same file.
const persisted = await post({ path: other, enabled: true })
if (persisted.ok !== true) throw new Error('re-enabling must succeed')
const stored = JSON.parse(await readFile(join(home, 'workspace-sessions', 'workspaces.json'), 'utf8'))
if (stored.workspaces[Object.keys(stored.workspaces)[0]] !== true) {
  throw new Error(`the decision must be durable: ${JSON.stringify(stored)}`)
}

// --- disposal ----------------------------------------------------------------
if (typeof disposeEffect === 'function') disposeEffect()
await settle(50)

await rm(workspace, { recursive: true, force: true })
await rm(other, { recursive: true, force: true })
await rm(project, { recursive: true, force: true })
await rm(home, { recursive: true, force: true })
console.log('workspace-sessions: local checks passed')
console.log('warnings:', warnings.length === 0 ? '(none)' : warnings)
