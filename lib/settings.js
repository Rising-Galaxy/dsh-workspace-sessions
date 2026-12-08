/**
 * Per-workspace session-folder mode storage.
 *
 * The registry keeps one durable boolean per canonical Workspace path. A path
 * with no record follows the deployment default, so an untouched installation
 * behaves exactly as the shipped default did: the default workspace is on and
 * every other workspace is off until the user turns it on.
 *
 * Storage is a JSON file next to the DSH home directory rather than the session
 * log, because this is deployment configuration: it outlives every session and
 * must be readable before any session exists.
 *
 * @module settings.js
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

/** Storage format version; a mismatch starts over instead of failing. */
const STORE_VERSION = 1

/** Normalize one workspace path for keying; Windows compares case-insensitively. */
export function workspaceKey(path) {
  const absolute = resolve(String(path))
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

/**
 * Read the enabled-by-path store.
 * @param file - absolute JSON file path.
 * @returns `{ version, workspaces }`; a missing or broken file reads as empty.
 */
export async function readStore(file) {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    if (parsed?.version === STORE_VERSION && parsed.workspaces !== null && typeof parsed.workspaces === 'object') {
      const workspaces = {}
      for (const [key, value] of Object.entries(parsed.workspaces)) {
        if (typeof value === 'boolean') workspaces[key] = value
      }
      return { version: STORE_VERSION, workspaces }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      // Fall through to an empty store: a corrupt file must not break startup.
    }
  }
  return { version: STORE_VERSION, workspaces: {} }
}

/**
 * Write the store atomically so a crash cannot leave a half-written file.
 * @param file - absolute JSON file path.
 * @param store - the store to persist.
 */
export async function writeStore(file, store) {
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
  await rename(temporary, file)
}

/**
 * One deployment-level mode registry over {@link readStore}/{@link writeStore}.
 */
export class WorkspaceModeStore {
  #file
  #defaults
  #writes = Promise.resolve()
  #cache

  /**
   * @param file - absolute JSON file path.
   * @param defaults - per-path fallback decisions when no record exists.
   */
  constructor(file, defaults) {
    this.#file = file
    this.#defaults = defaults
  }

  /** Read the cached store, loading it on first use. */
  async #load() {
    this.#cache ??= await readStore(this.#file)
    return this.#cache
  }

  /**
   * Whether one workspace uses per-session folders.
   * @param path - absolute workspace path.
   * @returns a recorded decision, else the deployment default for that path.
   */
  async isEnabled(path) {
    const store = await this.#load()
    const recorded = store.workspaces[workspaceKey(path)]
    if (typeof recorded === 'boolean') return recorded
    return this.#defaults(path)
  }

  /**
   * Record one explicit decision. Writes serialize, and a failed write leaves
   * the previous durable value untouched.
   * @param path - absolute workspace path.
   * @param enabled - the new decision.
   * @returns the stored decision.
   */
  async set(path, enabled) {
    const key = workspaceKey(path)
    const apply = async () => {
      const store = await this.#load()
      store.workspaces[key] = enabled === true
      await writeStore(this.#file, store)
      return enabled === true
    }
    const run = this.#writes.then(apply, apply)
    this.#writes = run.then(() => {}, () => {})
    return run
  }

  /**
   * Every explicit decision, for the browser's initial snapshot.
   * @returns a `path-key → boolean` map.
   */
  async snapshot() {
    const store = await this.#load()
    return { ...store.workspaces }
  }
}
