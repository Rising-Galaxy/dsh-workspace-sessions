/**
 * Workspace sessions — one folder per conversation inside a shared workspace,
 * plus an auto-maintained index of the reusable tooling kept beside it.
 *
 * Every workspace decides on its own whether it uses per-session folders: the
 * browser half adds a switch to the workspace menu, and this Host half owns the
 * durable decision, the folder layout, and both indexes. Nothing is asked of
 * the model: the folder is created, the session is moved into it, its name and
 * time are recorded, and the shared area is indexed so a later session reuses an
 * existing script instead of writing a new one.
 *
 * Only Node.js builtins are imported, so this bundle resolves in any profile
 * without declaring dependencies on the Harness packages.
 *
 * @module index.js
 */

import { mkdir, open, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { WorkspaceModeStore, workspaceKey } from './lib/settings.js'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'workspace-sessions'

/** Services that must exist before this plugin contributes anything. */
export const inject = ['workingDirectory', 'systemPrompt']

/** Session-id → folder map inside the sessions directory. */
const MANIFEST_NAME = '.manifest.json'

/** Manifest format version; a mismatch rebuilds rather than failing. */
const MANIFEST_VERSION = 1

/** Prompt-context placement: immediately after the working-directory line (order 100). */
const CONTEXT_ORDER = 105

/** Delay before an index rewrite absorbs a burst of writes. */
const INDEX_DEBOUNCE_MS = 2000

/** Files larger than this are indexed by name only, without a first-line summary. */
const SUMMARY_MAX_BYTES = 8 * 1024 * 1024

/** Extensions treated as reusable tooling by the shared-area index. */
const DEFAULT_SHARED_EXTENSIONS = [
  '.py', '.ps1', '.sh', '.bash', '.bat', '.cmd',
  '.js', '.mjs', '.cjs', '.ts', '.sql',
  '.rb', '.go', '.rs', '.lua', '.php', '.r', '.jl', '.ipynb',
  '.md', '.txt', '.json', '.yml', '.yaml', '.toml', '.css', '.html',
]

/**
 * Validate the row configuration without a schemastery schema, so a typo
 * degrades to a default instead of failing activation.
 * @param config - raw row configuration.
 * @returns normalized settings used by every handler.
 */
export function resolveSettings(config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  const stringList = (value, fallback) => {
    if (!Array.isArray(value)) return fallback
    const list = value.filter(entry => typeof entry === 'string' && entry.length > 0)
    return list.length > 0 ? list : fallback
  }
  const fileName = (value, fallback) => typeof value === 'string' && value.length > 0 ? value : fallback
  return {
    /** Absolute workspace paths that always receive session folders. */
    paths: stringList(raw.paths, []).map(path => resolve(path)),
    /** Directory leaf names or workspace titles identifying DSH's default workspace. */
    defaultWorkspaceNames: stringList(raw.defaultWorkspaceNames, ['default-workspace']),
    /** Initial decision for workspaces with no recorded choice. */
    defaultEnabled: raw.defaultEnabled === undefined ? null : raw.defaultEnabled === true,
    /** Route sessions of every registered workspace unless the workspace turns it off. */
    applyToAnyWorkspace: raw.applyToAnyWorkspace !== false,
    sessionsDirectory: fileName(raw.sessionsDirectory, 'sessions'),
    sessionMetadataFile: fileName(raw.sessionMetadataFile, 'SESSION.md'),
    sessionsIndexFile: fileName(raw.sessionsIndexFile, 'INDEX.md'),
    sharedIndexFile: fileName(raw.sharedIndexFile, 'SHARED_TOOLS.md'),
    sharedIndexMaxEntries: Number.isInteger(raw.sharedIndexMaxEntries) && raw.sharedIndexMaxEntries > 0
      ? raw.sharedIndexMaxEntries
      : 60,
    sharedIndexExtensions: stringList(raw.sharedIndexExtensions, DEFAULT_SHARED_EXTENSIONS)
      .map(extension => (extension.startsWith('.') ? extension : `.${extension}`).toLowerCase()),
    /** Write the sessions directory, session files, and both indexes. */
    writeIndexes: raw.writeIndexes !== false,
    /** Return a resumed session to the folder it recorded. */
    relocateOnResume: raw.relocateOnResume !== false,
    /** Adopt sessions that were already live when this row loaded. */
    relocateLiveSessions: raw.relocateLiveSessions === true,
    /** Contribute the routing prompt context. */
    promptContext: raw.promptContext !== false,
    /** Lead every folder name with the local creation time. */
    timestampPrefix: raw.timestampPrefix !== false,
    /** Put the session title in the folder name so a file manager shows it. */
    folderTitle: raw.folderTitle !== false,
    /** Rename the folder when the session is retitled. */
    renameOnTitleChange: raw.renameOnTitleChange !== false,
    /** Maximum characters of the title kept in the folder name. */
    folderTitleMaxLength: Number.isInteger(raw.folderTitleMaxLength) && raw.folderTitleMaxLength > 4
      ? Math.min(raw.folderTitleMaxLength, 80)
      : 40,
    /** Log every internal decision; off by default. */
    debug: raw.debug === true,
  }
}

/** Format a local timestamp as `YYYYMMDD-HHmmss`. */
function compactStamp(time) {
  const date = new Date(time)
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/** Format a local timestamp as ISO 8601 with its own UTC offset. */
function localIso(time) {
  const date = new Date(time)
  const pad = value => String(Math.abs(value)).padStart(2, '0')
  const offset = -date.getTimezoneOffset()
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    + `${offset >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
}

/**
 * Whether two absolute paths name the same directory on this platform.
 * @param left - first path.
 * @param right - second path.
 * @returns true when both resolve to the same directory spelling.
 */
export function samePath(left, right) {
  const a = resolve(left)
  const b = resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** Reduce a session id to a short, readable, filename-safe suffix. */
function shortSessionSuffix(sessionId) {
  const cleaned = String(sessionId)
    .toLowerCase()
    .replace(/^session[-_]+/, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    // A uuid keeps its last two grouped segments; a named session keeps its name.
    .slice(-2)
    .join('-')
  return cleaned.slice(-24) || 'session'
}

/** Characters Windows and POSIX forbid in one path segment. */
const ILLEGAL_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g

/** Windows device names a directory may not use, with or without an extension. */
const RESERVED_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
])

/**
 * Turn a session title into one safe directory segment, keeping as much of the
 * reader's own words as possible so the title stays recognizable in a file
 * manager. Non-Latin titles are preserved verbatim; a title made only of
 * illegal characters falls back to an empty string.
 * @param title - session title as the title service folded it.
 * @param maxLength - maximum characters kept.
 * @returns a single directory segment, or an empty string when nothing usable remains.
 */
function folderNameFromTitle(title, maxLength) {
  const collapsed = String(title ?? '')
    .replace(ILLEGAL_NAME_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  // Drop leading/trailing dots and spaces: Explorer trims them and a trailing
  // dot cannot be created at all.
  const trimmed = collapsed.replace(/^[.\s]+|[.\s]+$/g, '')
  if (trimmed.length === 0) return ''
  const clipped = [...trimmed].slice(0, maxLength).join('').trim()
  const final = clipped.replace(/[.\s]+$/, '')
  if (final.length === 0) return ''
  return RESERVED_NAMES.has(final.toLowerCase().split('.')[0]) ? `${final}_` : final
}

/** Absolute path of the durable per-workspace mode file. */
function modeStorePath() {
  const home = process.env.DSH_HOME?.trim()
  const base = home === undefined || home.length === 0 ? join(homedir(), '.dsh') : home
  return join(base, 'workspace-sessions', 'workspaces.json')
}

/** Answer one browser request with JSON. */
function json(value, status = 200) {
  return new Response(`${JSON.stringify(value)}\n`, {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/** Render a byte count for a table cell. */
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

/** Keep a value inside one Markdown table cell. */
function escapeCell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim()
}

/** Read the first meaningful text line of a file, bounded so indexing stays cheap. */
async function summaryOf(path, bytes) {
  if (bytes > SUMMARY_MAX_BYTES) return ''
  let handle
  try {
    handle = await open(path, 'r')
    const buffer = Buffer.alloc(2048)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const text = buffer.subarray(0, bytesRead).toString('utf8')
    const line = text.split(/\r?\n/).find(candidate => candidate.trim().length > 0) ?? ''
    return line.trim().replace(/^['"#/*\-\s]+/, '').slice(0, 120)
  } catch {
    return ''
  } finally {
    if (handle !== undefined) await handle.close().catch(() => {})
  }
}

/** Whether a directory currently exists. */
async function directoryExists(path) {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/**
 * Install the plugin.
 * @param ctx - Host context carrying `workingDirectory` and `systemPrompt`.
 * @param config - row configuration; see {@link resolveSettings}.
 */
export function apply(ctx, config = {}) {
  const settings = resolveSettings(config)
  /** sessionId → { root, folder, title, createdAt, lastSeenAt } */
  const records = new Map()
  /** Workspace roots whose shared index waits for the debounce. */
  const dirtyRoots = new Set()
  /** root → last indexed file signature, so an unchanged refresh writes nothing. */
  const signatures = new Map()
  let flushTimer

  const warn = (message) => {
    try {
      ctx.logger?.warn?.(`workspace-sessions: ${message}`)
    } catch {
      // A missing logger must never break session creation.
    }
  }
  const detail = (message) => {
    if (settings.debug) warn(message)
  }

  /**
   * Serialize the top-level operations so two sessions never write one index
   * concurrently. Inner helpers stay plain; only entry points take the lock.
   */
  let tail = Promise.resolve()
  const withLock = (task) => {
    const run = tail.then(task, task)
    tail = run.then(() => {}, () => {})
    return run
  }

  const sessionsDirectoryOf = root => join(root, settings.sessionsDirectory)
  const folderPathOf = (root, folder) => join(sessionsDirectoryOf(root), folder)

  /** Session title as currently folded, when the title service is composed. */
  const titleOf = (session) => {
    try {
      const snapshot = ctx.get('sessionTitle')?.get?.(session)
      return typeof snapshot?.title === 'string' ? snapshot.title : ''
    } catch {
      return ''
    }
  }

  /** Effective working directory of one session, or undefined when unavailable. */
  const cwdOf = (session) => {
    try {
      return ctx.workingDirectory.get(session)
    } catch {
      return undefined
    }
  }

  /** Whether a workspace leaf name or title marks it as the default workspace. */
  const isDefaultWorkspace = (path, title) => {
    const names = settings.defaultWorkspaceNames.map(entry => entry.toLowerCase())
    const leaf = basename(path).toLowerCase()
    return names.includes(leaf) || (typeof title === 'string' && names.includes(title.toLowerCase()))
  }

  /**
   * Durable per-workspace decisions. A workspace with no record falls back to
   * the deployment default: an explicit `defaultEnabled`, otherwise the shipped
   * behaviour of "default workspace on, everything else off" — matched by
   * directory leaf name or by the workspace's own title.
   */
  const modeStore = new WorkspaceModeStore(modeStorePath(), (path) => {
    if (settings.defaultEnabled !== null) return settings.defaultEnabled
    if (settings.paths.some(candidate => samePath(candidate, path))) return true
    const titled = listWorkspaces().find(workspace =>
      typeof workspace?.path === 'string' && samePath(workspace.path, path))
    return isDefaultWorkspace(path, titled?.title)
  })

  /** Whether one workspace uses per-session folders right now. */
  const enabledFor = async (root) => modeStore.isEnabled(root)

  /** Whether a new session should be routed by the workspace it starts in. */
  const rootsEnabled = async () => {
    const enabled = []
    for (const root of candidateRoots()) {
      if (await enabledFor(root)) enabled.push(root)
    }
    return enabled
  }

  /** Every directory this deployment routes into per-session folders. */
  const candidateRoots = () => {
    const roots = new Set(settings.paths)
    let workspaces = []
    try {
      workspaces = ctx.get('workspaceRegistry')?.list?.() ?? []
    } catch (error) {
      detail(`workspace registry list failed: ${String(error)}`)
    }
    for (const workspace of workspaces) {
      const path = typeof workspace?.path === 'string' ? workspace.path : undefined
      if (path === undefined) continue
      if (!settings.applyToAnyWorkspace && !isDefaultWorkspace(path, workspace?.title)) continue
      roots.add(resolve(path))
    }
    // The working-directory fallback covers compositions without the registry.
    if (roots.size === 0) {
      const fallback = ctx.workingDirectory?.defaultDirectory
      if (typeof fallback === 'string' && isDefaultWorkspace(fallback, undefined)) roots.add(resolve(fallback))
    }
    return [...roots]
  }

  /** Read one workspace manifest; absence and corruption both start empty. */
  const readManifest = async (root) => {
    const path = join(sessionsDirectoryOf(root), MANIFEST_NAME)
    try {
      const parsed = JSON.parse(await readFile(path, 'utf8'))
      if (parsed?.version === MANIFEST_VERSION && parsed.sessions !== null && typeof parsed.sessions === 'object') {
        return { version: MANIFEST_VERSION, sessions: { ...parsed.sessions } }
      }
      detail(`manifest ${path} has an unexpected shape; rebuilding`)
    } catch (error) {
      if (error?.code !== 'ENOENT') detail(`manifest ${path} is unreadable (${String(error)}); rebuilding`)
    }
    return { version: MANIFEST_VERSION, sessions: {} }
  }

  /** Persist one workspace manifest. */
  const writeManifest = async (root, manifest) => {
    if (!settings.writeIndexes) return
    const directory = sessionsDirectoryOf(root)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  }

  /** Rewrite one session's own metadata file. */
  const writeSessionFile = async (root, record) => {
    if (!settings.writeIndexes) return
    const folderPath = folderPathOf(root, record.folder)
    await mkdir(folderPath, { recursive: true })
    const title = record.title.length > 0 ? record.title : '(untitled session)'
    const lines = [
      `# ${title}`,
      '',
      'Written automatically by the workspace-sessions plugin. Continue the conversation to change it.',
      '',
      `- Session: \`${record.sessionId}\``,
      `- Created: ${localIso(record.createdAt)}`,
      `- Last seen: ${localIso(record.lastSeenAt)}`,
      `- Folder: \`${record.folder}\``,
      `- Working directory: \`${folderPath}\``,
      `- Shared area: \`${root}\``,
      `- Shared index: \`${join(root, settings.sharedIndexFile)}\``,
      '',
      'Files needed only for this conversation stay in this folder.',
      `Files worth reusing belong at the shared-area root \`${root}\`, where every session finds them.`,
      '',
    ]
    await writeFile(join(folderPath, settings.sessionMetadataFile), lines.join('\n'), 'utf8')
  }

  /** Rewrite the workspace's list of session folders, newest first. */
  const writeSessionsIndex = async (root, manifest) => {
    if (!settings.writeIndexes) return
    const entries = Object.values(manifest.sessions)
      .filter(entry => entry !== null && typeof entry === 'object')
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    const lines = [
      '# Session folders',
      '',
      'One folder per conversation that ran in this workspace; the workspace-sessions plugin keeps this list current.',
      '',
      `- Sessions directory: \`${sessionsDirectoryOf(root)}\``,
      `- Shared tools and scripts: \`${join(root, settings.sharedIndexFile)}\``,
      '',
    ]
    if (entries.length === 0) {
      lines.push('No session folder exists yet.', '')
    } else {
      lines.push('| Folder | Title | Session | Created |', '| --- | --- | --- | --- |')
      for (const entry of entries) {
        const title = typeof entry.title === 'string' && entry.title.length > 0 ? entry.title : '(untitled session)'
        const sessionId = typeof entry.sessionId === 'string' ? entry.sessionId : ''
        lines.push(`| [${entry.folder}](${entry.folder}/${settings.sessionMetadataFile})`
          + ` | ${escapeCell(title)} | \`${sessionId}\` | ${localIso(entry.createdAt ?? 0)} |`)
      }
      lines.push('')
    }
    const directory = sessionsDirectoryOf(root)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, settings.sessionsIndexFile), lines.join('\n'), 'utf8')
  }

  /** Rewrite the shared-area index of reusable files at the workspace root. */
  const writeSharedIndex = async (root) => {
    if (!settings.writeIndexes) return
    const indexName = settings.sharedIndexFile
    let entries = []
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch (error) {
      detail(`cannot list ${root}: ${String(error)}`)
      return
    }
    const candidates = []
    const signatureParts = []
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue
      if (entry.name.toLowerCase() === indexName.toLowerCase()) continue
      const extension = entry.name.slice(entry.name.lastIndexOf('.')).toLowerCase()
      if (!settings.sharedIndexExtensions.includes(extension)) continue
      const path = join(root, entry.name)
      let info
      try {
        info = await stat(path)
      } catch {
        continue
      }
      signatureParts.push(`${entry.name}:${info.size}:${info.mtimeMs}`)
      candidates.push({ name: entry.name, bytes: info.size, modifiedAt: info.mtimeMs, path })
    }
    // Skip an unchanged rewrite so a repeated refresh stays cheap and quiet.
    const signature = signatureParts.sort().join('|')
    if (signatures.get(root) === signature) return
    candidates.sort((a, b) => b.modifiedAt - a.modifiedAt)
    const shown = candidates.slice(0, settings.sharedIndexMaxEntries)
    const lines = [
      '# Shared tools and scripts',
      '',
      `Every session of this workspace shares it, while each conversation keeps its own files in \`${sessionsDirectoryOf(root)}\`.`,
      `The files below sit at the workspace root \`${root}\`, so any session can read, run, and extend them.`,
      'Reuse or extend one of these before writing a new script or helper, and copy a conversation-only artifact',
      'into this directory when it becomes worth reusing.',
      '',
      `- Sessions: \`${sessionsDirectoryOf(root)}\` (see \`${settings.sessionsIndexFile}\` there)`,
      `- Indexed: ${shown.length} of ${candidates.length} reusable file${candidates.length === 1 ? '' : 's'}`,
      '',
    ]
    if (shown.length === 0) {
      lines.push('No reusable file at the workspace root yet. Putting one there adds it to this index automatically.', '')
    } else {
      lines.push('| File | Size | Updated | First line |', '| --- | --- | --- | --- |')
      for (const candidate of shown) {
        const summary = await summaryOf(candidate.path, candidate.bytes)
        lines.push(`| \`${candidate.name}\` | ${formatBytes(candidate.bytes)}`
          + ` | ${compactStamp(candidate.modifiedAt)} | ${escapeCell(summary)} |`)
      }
      lines.push('')
    }
    await writeFile(join(root, indexName), lines.join('\n'), 'utf8')
    signatures.set(root, signature)
  }

  /** Persist one session record together with every derived file. */
  const persist = async (root, record) => {
    const manifest = await readManifest(root)
    manifest.sessions[record.sessionId] = {
      sessionId: record.sessionId,
      folder: record.folder,
      title: record.title,
      createdAt: record.createdAt,
      lastSeenAt: record.lastSeenAt,
    }
    await mkdir(folderPathOf(root, record.folder), { recursive: true })
    await writeManifest(root, manifest)
    await writeSessionFile(root, record)
    await writeSessionsIndex(root, manifest)
  }

  /** Move one agent's working directory into its own folder. */
  const moveInto = async (agent, folderPath, signal) => {
    const current = cwdOf(agent.session)
    if (current !== undefined && samePath(current, folderPath)) return
    try {
      await ctx.workingDirectory.set(agent, folderPath, signal)
    } catch (error) {
      warn(`could not move session ${String(agent.session?.id)} into ${folderPath}: ${String(error)}`)
    }
  }

  /** Choose a fresh folder name for one session, honoring the naming settings. */
  const uniqueFolder = async (root, manifest, createdAt, sessionId, title) => {
    const taken = new Set(Object.values(manifest.sessions)
      .filter(entry => entry !== null && typeof entry === 'object')
      .map(entry => String(entry.folder)))
    const titlePart = settings.folderTitle ? folderNameFromTitle(title, settings.folderTitleMaxLength) : ''
    const parts = [
      settings.timestampPrefix ? compactStamp(createdAt) : '',
      // An untitled session still needs a readable stem, so it uses the id suffix.
      titlePart || shortSessionSuffix(sessionId),
    ].filter(part => part.length > 0)
    const base = parts.join('-')
    let candidate = base
    let index = 2
    while (taken.has(candidate) || await directoryExists(folderPathOf(root, candidate))) {
      candidate = `${base}-${index}`
      index += 1
    }
    return candidate
  }

  /** Whether a folder name already carries the wanted title stem. */
  const folderMatchesTitle = (folder, createdAt, sessionId, title) => {
    const titlePart = settings.folderTitle ? folderNameFromTitle(title, settings.folderTitleMaxLength) : ''
    if (titlePart.length === 0) return true
    const stem = folder.replace(/-\d+$/, '')
    return stem === [settings.timestampPrefix ? compactStamp(createdAt) : '', titlePart].filter(Boolean).join('-')
  }

  /**
   * Rename a session's folder so the title is visible in a file manager, then
   * move that session's working directory to the renamed folder. Every other
   * session keeps its own folder untouched.
   * @param root - workspace root owning the session.
   * @param record - current record with its folder and title.
   * @param agent - the live agent, when it is still alive.
   * @returns the record with its final folder name.
   */
  const renameFolderForTitle = async (root, record, agent) => {
    if (!settings.folderTitle || !settings.renameOnTitleChange) return record
    if (record.title.length === 0) return record
    if (folderMatchesTitle(record.folder, record.createdAt, record.sessionId, record.title)) return record
    const manifest = await readManifest(root)
    const next = await uniqueFolder(root, manifest, record.createdAt, record.sessionId, record.title)
    if (next === record.folder) return record
    const from = folderPathOf(root, record.folder)
    const to = folderPathOf(root, next)
    try {
      await rename(from, to)
    } catch (error) {
      // A busy directory (an open handle on Windows) keeps its old name and
      // retries on the next title change instead of losing track of the folder.
      detail(`rename ${from} -> ${to} failed: ${String(error)}`)
      return record
    }
    const updated = { ...record, folder: next }
    records.set(record.sessionId, { root, ...updated })
    if (agent !== undefined) await moveInto(agent, to, undefined)
    await persist(root, updated)
    return updated
  }

  /** Record or refresh the session folder of one live agent, then move it there. */
  const bindSession = async (agent, options) => {
    const session = agent?.session
    if (session === undefined) return
    // Delegated children inherit their parent's placement; they never claim a folder.
    if (session.header?.origin === 'subagent') return
    const roots = candidateRoots()
    if (roots.length === 0) return
    const sessionId = String(session.id)

    // A recorded folder wins: resume, clear, and compaction keep the same one.
    for (const root of roots) {
      const manifest = await readManifest(root)
      const existing = manifest.sessions[sessionId]
      if (existing === undefined || typeof existing.folder !== 'string') continue
      const record = {
        sessionId,
        folder: existing.folder,
        title: titleOf(session) || (typeof existing.title === 'string' ? existing.title : ''),
        createdAt: typeof existing.createdAt === 'number' ? existing.createdAt : Date.now(),
        lastSeenAt: Date.now(),
      }
      // A resume may arrive after the title settled, so bring the folder name
      // in line before the session moves back into it.
      const renamed = await renameFolderForTitle(root, record, agent)
      records.set(sessionId, { root, agent, ...renamed })
      await persist(root, renamed)
      await writeSharedIndex(root)
      if (settings.relocateOnResume) await moveInto(agent, folderPathOf(root, renamed.folder), options.signal)
      return
    }

    const cwd = cwdOf(session)
    if (cwd === undefined) return
    const root = roots.find(candidate => samePath(cwd, candidate))
    // A session working in a real project directory is left alone.
    if (root === undefined) return
    // A workspace the user turned off is left alone as well.
    if (!(await enabledFor(root))) return
    // Adoption of already-live sessions is opt-in, so a row loaded mid-flight stays quiet.
    if (options.adopt === true && !settings.relocateLiveSessions) return

    const manifest = await readManifest(root)
    const createdAt = Date.now()
    const title = titleOf(session)
    const folder = await uniqueFolder(root, manifest, createdAt, sessionId, title)
    const record = { sessionId, folder, title, createdAt, lastSeenAt: createdAt }
    records.set(sessionId, { root, agent, ...record })
    await persist(root, record)
    await writeSharedIndex(root)
    await moveInto(agent, folderPathOf(root, folder), options.signal)
  }

  /** Coalesce shared-index rewrites for one workspace root. */
  const scheduleSharedIndex = (root) => {
    if (!settings.writeIndexes) return
    dirtyRoots.add(root)
    if (flushTimer !== undefined) return
    flushTimer = setTimeout(() => {
      flushTimer = undefined
      const pending = [...dirtyRoots]
      dirtyRoots.clear()
      for (const target of pending) {
        void withLock(() => writeSharedIndex(target)).catch(error => {
          detail(`shared index refresh for ${target} failed: ${String(error)}`)
        })
      }
    }, INDEX_DEBOUNCE_MS)
    flushTimer.unref?.()
  }

  // `agent/created` is serial and awaited, so the folder exists and the session
  // has already moved into it before its first model step. A failure is logged
  // and swallowed: setup must never fail agent creation.
  ctx.on('agent/created', ({ agent, signal }) => withLock(() => bindSession(agent, { signal }))
    .then(() => undefined, (error) => {
      warn(`session folder setup failed: ${String(error)}`)
      return undefined
    }))

  ctx.on('agent/disposed', ({ agent }) => {
    const sessionId = agent?.session === undefined ? undefined : String(agent.session.id)
    if (sessionId !== undefined) records.delete(sessionId)
  })

  // Titles arrive after the first prompt, so the recorded name follows along.
  // A turn boundary also re-checks the shared index, because a shell command can
  // add or remove a reusable file without raising any filesystem event.
  ctx.on('session/event', (session, event) => {
    const sessionId = String(session.id)
    const entry = records.get(sessionId)
    if (event.type === 'turn/end') {
      if (entry !== undefined) scheduleSharedIndex(entry.root)
      return
    }
    if (event.type !== 'session/title' || entry === undefined) return
    const title = typeof event.data?.title === 'string' ? event.data.title : ''
    if (title.length === 0 || title === entry.title) return
    entry.title = title
    const record = {
      sessionId,
      folder: entry.folder,
      title,
      createdAt: entry.createdAt,
      lastSeenAt: entry.lastSeenAt,
    }
    // The folder carries the title so a file manager shows it; a rename also
    // moves this session's working directory onto the renamed folder. The
    // remembered agent is the one that owns the directory; the registry lookup
    // is only a fallback, because a title fold can outlive that lookup.
    void withLock(async () => {
      const agent = entry.agent ?? ctx.get('agents')?.get?.(session.id)
      const renamed = await renameFolderForTitle(entry.root, record, agent)
      records.set(sessionId, { root: entry.root, agent, ...renamed })
      await persist(entry.root, renamed)
    }).catch(error => {
      detail(`session metadata update for ${sessionId} failed: ${String(error)}`)
    })
  })

  // A file written at the workspace root reshapes the shared index.
  ctx.on('fs/observed', (target) => {
    const displayPath = target?.displayPath
    if (typeof displayPath !== 'string' || displayPath.length === 0) return
    const absolute = resolve(displayPath)
    for (const root of candidateRoots()) {
      if (samePath(dirname(absolute), root)) {
        scheduleSharedIndex(root)
        return
      }
    }
  })

  if (settings.promptContext) {
    ctx.systemPrompt.context({
      name: 'workspace-sessions:routing',
      order: CONTEXT_ORDER,
      interpolate: false,
      text: (context) => {
        const agent = context?.agent
        if (agent === undefined) return ''
        const entry = records.get(String(agent.session.id))
        if (entry === undefined) return ''
        const folderPath = folderPathOf(entry.root, entry.folder)
        return [
          'Workspace layout (maintained automatically; nothing is required to keep it):',
          `- This session's own folder is ${JSON.stringify(folderPath)}, and it is the working directory; keep conversation-specific files there.`,
          `- ${JSON.stringify(entry.root)} is the shared area: scripts, tools, and other reusable files kept there are available to every session of this workspace.`,
          `- Read ${JSON.stringify(join(entry.root, settings.sharedIndexFile))} before writing a script or helper, and reuse or extend a listed file instead of writing a duplicate.`,
          `- Save anything reusable beyond this conversation at the workspace root ${JSON.stringify(entry.root)}; the shared index picks it up automatically.`,
        ].join('\n')
      },
    })
  }

  // Prepare the layout and both indexes for every workspace that already uses
  // per-session folders, before the first session arrives.
  void withLock(async () => {
    for (const root of await rootsEnabled()) {
      try {
        await mkdir(sessionsDirectoryOf(root), { recursive: true })
        await writeSharedIndex(root)
        await writeSessionsIndex(root, await readManifest(root))
      } catch (error) {
        detail(`preparing ${root} failed: ${String(error)}`)
      }
    }
  }).catch(error => {
    warn(`initial preparation failed: ${String(error)}`)
  })

  if (settings.relocateLiveSessions) {
    for (const agent of ctx.get('agents')?.list?.() ?? []) {
      void withLock(() => bindSession(agent, { adopt: true })).catch(error => {
        warn(`adopting live session ${String(agent?.session?.id)} failed: ${String(error)}`)
      })
    }
  }

  // The browser half asks for the current decisions and changes one workspace.
  // `ctx.inject` defers this until the Connection carrier exists — at profile
  // activation time it may not be mounted yet, and a one-shot lookup would
  // silently leave the browser switch without a route.
  //
  // An exact Fetch route is matched against the request pathname itself, so the
  // path must carry the `/api` prefix: a bare `/workspace-sessions/mode` would
  // never be reached, and every browser request would fall through to the
  // generic channel and come back unauthorized.
  const routePath = '/api/workspace-sessions/mode'
  ctx.inject(['connection', 'webServer'], (scope) => {
    const register = scope.connection?.fetch?.register
    if (register === undefined) {
      warn('connection.fetch is unavailable; the browser switch has no route')
      return
    }
    detail(`registering ${routePath}`)
    scope.effect(() => register({
      path: routePath,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        detail(`serving ${request.method} ${routePath}`)
        try {
          if (request.method === 'GET') {
            return json({ ok: true, workspaces: await describeWorkspaces() })
          }
          const body = await request.json().catch(() => undefined)
          const path = typeof body?.path === 'string' ? body.path : undefined
          if (path === undefined || path.length === 0) {
            return json({ ok: false, error: 'path is required' }, 400)
          }
          if (typeof body?.enabled !== 'boolean') {
            return json({ ok: false, error: 'enabled must be a boolean' }, 400)
          }
          const root = resolveWorkspacePath(path)
          if (root === undefined) {
            return json({ ok: false, error: `unknown workspace: ${path}` }, 404)
          }
          await modeStore.set(root, body.enabled)
          await withLock(async () => {
            if (body.enabled) {
              await mkdir(sessionsDirectoryOf(root), { recursive: true })
              await writeSharedIndex(root)
              await writeSessionsIndex(root, await readManifest(root))
            }
          })
          return json({ ok: true, workspaces: await describeWorkspaces() })
        } catch (error) {
          return json({ ok: false, error: String(error?.message ?? error) }, 500)
        }
      },
    }), 'workspace-sessions: mode route')
  })

  /**
   * Current per-workspace decisions for the browser menu.
   * @returns one entry per known workspace, ordered as the sidebar shows them.
   */
  async function describeWorkspaces() {
    const entries = []
    const seen = new Set()
    for (const workspace of listWorkspaces()) {
      const path = typeof workspace?.path === 'string' ? workspace.path : undefined
      if (path === undefined) continue
      const root = resolve(path)
      const key = workspaceKey(root)
      if (seen.has(key)) continue
      seen.add(key)
      entries.push({
        path: root,
        workspaceId: typeof workspace?.id === 'string' ? workspace.id : undefined,
        title: typeof workspace?.title === 'string' ? workspace.title : basename(root),
        enabled: await enabledFor(root),
      })
    }
    for (const root of settings.paths) {
      const key = workspaceKey(root)
      if (seen.has(key)) continue
      seen.add(key)
      entries.push({ path: root, title: basename(root), enabled: await enabledFor(root) })
    }
    return entries
  }

  /** Resolve a browser-supplied path to a known workspace directory. */
  function resolveWorkspacePath(path) {
    let candidate
    try {
      candidate = resolve(path)
    } catch {
      return undefined
    }
    for (const workspace of listWorkspaces()) {
      if (typeof workspace?.path === 'string' && samePath(workspace.path, candidate)) return resolve(workspace.path)
    }
    if (settings.paths.some(root => samePath(root, candidate))) return candidate
    // An unregistered directory is rejected so a crafted request cannot write
    // indexes outside the workspaces this deployment actually shows.
    return undefined
  }

  /** Workspaces the sidebar lists, tolerating a missing registry. */
  function listWorkspaces() {
    try {
      return ctx.get('workspaceRegistry')?.list?.() ?? []
    } catch (error) {
      detail(`workspace registry list failed: ${String(error)}`)
      return []
    }
  }

  ctx.effect(() => () => {
    if (flushTimer !== undefined) clearTimeout(flushTimer)
    flushTimer = undefined
    dirtyRoots.clear()
    signatures.clear()
    records.clear()
  }, 'workspace-sessions lifecycle')
}
