# dsh-workspace-sessions

Every conversation in a workspace gets its own folder, named after the session
title, and the workspace root keeps the reusable tooling that all of them share.
**Each workspace has its own switch**, in both its context menu and its `...`
menu.

The plugin does this by itself, so no rule has to survive in the model's context
and no turn is spent setting it up.

## What it writes

For one enabled workspace at `W`:

```text
W/SHARED_TOOLS.md                  index of reusable files at W's root
W/sessions/
  INDEX.md                         every session folder, newest first
  .manifest.json                   session id → folder map (plugin bookkeeping)
  20261208-113045-Review HR data/  folder name = local time + session title
    SESSION.md                     title, timestamps, folder, shared-area paths
```

The folder name carries the session title, so a file manager, Everything, or any
folder search finds the conversation by the words in its title. When the title
service settles a new title, the folder is renamed and that session's working
directory moves with it.

## Per-workspace switch

Right-click a workspace row in the sidebar, or open its `...` menu: the switch
reads **Session folders: on** or **Session folders: off** and flips that
workspace only.

- The decision is stored per workspace in `<DSH home>/workspace-sessions/workspaces.json`.
- A workspace with no recorded decision follows the deployment default: the
  default workspace is on, every other workspace is off until you turn it on.
  `defaultEnabled` overrides that for a deployment that wants the opposite.
- Turning it on immediately prepares that workspace's `sessions/` directory and
  both indexes; sessions created from then on get their own folder.
- Turning it off leaves the workspace alone from then on: existing folders and
  indexes stay, and new sessions keep the workspace root as their directory.

## Behaviour

- Runs on `agent/created`, so a folder exists before the first model step.
- Moves the Session into its folder with `ctx.workingDirectory.set()`. File
  tools, `glob`, `grep`, and shell tools resolve relative paths against it.
- Renames the folder when the title changes, inside the same write lock as the
  metadata update. A folder held open by another program keeps its old name and
  retries on the next change.
- Reuses the recorded folder when a Session is resumed, cleared, or compacted,
  renaming it first when the title has moved on.
- Skips subagent Sessions, which inherit their parent's placement.
- Leaves a Session alone when its working directory is a real project directory,
  or when its workspace is switched off.
- Rewrites `SHARED_TOOLS.md` about two seconds after a file is written at the
  workspace root, and re-checks at each turn boundary so shell writes and
  deletions are indexed too.
- Adds one short prompt context naming the session folder, the shared area, and
  the shared index, which is how the model learns to reuse instead of rewriting.

## Configuration

Override the inserted row in the profile's `cordis.patch.yml`:

```yaml
- id: workspace-sessions
  name: dsh-workspace-sessions
  config:
    sessionsDirectory: sessions
    folderTitleMaxLength: 40
```

| Key | Default | Meaning |
| --- | --- | --- |
| `paths` | `[]` | Extra absolute workspace paths that count as workspaces even without a registry entry. |
| `defaultWorkspaceNames` | `[default-workspace]` | Leaf names or titles treated as the default workspace. |
| `defaultEnabled` | unset | Initial decision for a workspace with no record; unset keeps "default workspace on, others off". |
| `applyToAnyWorkspace` | `true` | Consider every registered workspace for a switch; `false` only the default one. |
| `sessionsDirectory` | `sessions` | Leaf name of the per-session directory. |
| `sessionMetadataFile` | `SESSION.md` | Per-session metadata file name. |
| `sessionsIndexFile` | `INDEX.md` | Session list file name inside the sessions directory. |
| `sharedIndexFile` | `SHARED_TOOLS.md` | Shared-area index file name at the workspace root. |
| `sharedIndexMaxEntries` | `60` | Maximum indexed files (newest first). |
| `sharedIndexExtensions` | common script, data, and document extensions | Extensions treated as reusable. |
| `timestampPrefix` | `true` | Lead every folder name with the local creation time. |
| `folderTitle` | `true` | Put the session title in the folder name. |
| `renameOnTitleChange` | `true` | Rename the folder and move the session when the title changes. |
| `folderTitleMaxLength` | `40` | Characters of the title kept in the folder name (at most 80). |
| `writeIndexes` | `true` | Write folders, metadata, and both indexes. |
| `relocateOnResume` | `true` | Move a resumed session back into its recorded folder. |
| `relocateLiveSessions` | `false` | Also adopt sessions already live when the row loads. |
| `promptContext` | `true` | Contribute the routing prompt context. |
| `debug` | `false` | Log internal decisions. |

## Privacy and data

- Everything stays on this machine. The plugin makes no network request.
- The only files it writes are inside the workspaces you enabled, plus one
  decision file under the DSH home directory.
- It never deletes or moves a file you or the model created.

## Limits

- The shared index reports files at the workspace root only; a nested directory
  is reported as the files inside it when those are themselves indexed.
- Sandboxed shell processes on Windows keep the grants they started with; a
  session move affects file tools and newly started processes.
- A folder held open by another program keeps its old name until the next title
  change retries the rename.
- The switch changes one workspace at a time; there is no global override beyond
  `defaultEnabled`.
