# dsh-workspace-sessions

工作区里的每个对话都有自己的子文件夹，**文件夹名就是会话标题**，工作区根目录则保留所有会话共用的工具与脚本。**每个工作区有独立开关**，右键菜单与“⋯”菜单里都能切换。

插件在会话创建时自动完成这一切，因此不需要在模型的上下文里留一条“记得建目录”的规则，也不消耗任何一轮对话去布置。

## 写入内容

以启用了该模式的工作区 `W` 为例：

```text
W/SHARED_TOOLS.md                 工作区根目录可复用文件的索引
W/sessions/
  INDEX.md                        所有会话目录，最新的在前
  .manifest.json                  会话 id → 目录 的映射（插件自用）
  20261208-113045-核查人事数据/    目录名 = 本地创建时间 + 会话标题
    SESSION.md                    会话名称、时间、目录、共享区域路径
```

目录名直接带标题，因此在资源管理器、Everything 或任意文件搜索里按标题就能定位会话。标题由标题服务生成后会重命名该目录，并把该会话的工作目录一起迁到新名字上；标题里的 `: / \ ? * < > |` 等非法字符会被替换为空格，Windows 保留名（`con`、`nul` 等）自动加下划线。

## 每个工作区的开关

在侧栏右键某个工作区，或点它的“⋯”菜单：菜单项显示**会话目录：已启用**或**会话目录：已关闭**，只切换这一个工作区。

- 决定按工作区保存在 `<DSH 主目录>/workspace-sessions/workspaces.json`。
- 没有记录的工作区走部署默认值：默认工作区开启，其他工作区在你打开之前保持关闭；`defaultEnabled` 可以整体反转这个默认。
- 打开后立即准备该工作区的 `sessions/` 目录与两个索引，此后新建的会话都会得到自己的目录。
- 关闭后就不再干预：已有目录与索引保留，新会话继续用工作区根目录作为工作目录。

## 行为

- 在 `agent/created` 上运行，因此第一个模型步骤之前目录就已经存在。
- 通过 `ctx.workingDirectory.set()` 把会话移入自己的目录；文件工具、`glob`、`grep` 与 shell 工具的相对路径会自动基于它解析。
- 标题变化时重命名目录（与元数据更新在同一写锁内完成）；目录被其他程序占用导致改名失败时保留旧名，下次标题变化再试。
- 会话恢复、清空、压缩后沿用已记录的目录；恢复时若标题已变，先把目录改成当前标题再移回。
- 跳过子智能体会话（它们继承父会话的位置）。
- 工作目录是真实项目目录、或所属工作区已关闭时，不做任何处理。
- 工作区根目录出现写入后约两秒重写 `SHARED_TOOLS.md`，并在每个回合结束时复核，因此 shell 的写入与删除也会进入索引。
- 追加一小段运行时提示，说明会话目录、共享区域与共享索引，模型据此复用而不是重写。

## 配置

在 profile 的 `cordis.patch.yml` 里覆盖插入的条目：

```yaml
- id: workspace-sessions
  name: dsh-workspace-sessions
  config:
    sessionsDirectory: sessions
    folderTitleMaxLength: 40
```

| 键 | 默认值 | 含义 |
| --- | --- | --- |
| `paths` | `[]` | 额外视为工作区的绝对路径（没有注册记录时也生效）。 |
| `defaultWorkspaceNames` | `[default-workspace]` | 视为默认工作区的目录名或标题。 |
| `defaultEnabled` | 未设置 | 无记录工作区的初始决定；未设置时保持“默认工作区开、其余关”。 |
| `applyToAnyWorkspace` | `true` | 是否为每个已注册工作区提供开关；`false` 时只处理默认工作区。 |
| `sessionsDirectory` | `sessions` | 会话目录的目录名。 |
| `sessionMetadataFile` | `SESSION.md` | 每个会话的元数据文件名。 |
| `sessionsIndexFile` | `INDEX.md` | 会话目录列表文件名。 |
| `sharedIndexFile` | `SHARED_TOOLS.md` | 共享区域索引文件名。 |
| `sharedIndexMaxEntries` | `60` | 索引条目上限（最新优先）。 |
| `sharedIndexExtensions` | 常见脚本、数据、文档扩展名 | 视为可复用的扩展名。 |
| `timestampPrefix` | `true` | 目录名是否以本地创建时间开头。 |
| `folderTitle` | `true` | 目录名是否包含会话标题。 |
| `renameOnTitleChange` | `true` | 标题变化时是否重命名目录并迁移工作目录。 |
| `folderTitleMaxLength` | `40` | 目录名保留标题的最大字符数（上限 80）。 |
| `writeIndexes` | `true` | 是否写目录、元数据与两个索引。 |
| `relocateOnResume` | `true` | 恢复的会话是否移回已记录目录。 |
| `relocateLiveSessions` | `false` | 是否接管插件加载时已在运行的会话。 |
| `promptContext` | `true` | 是否追加运行时提示。 |
| `debug` | `false` | 输出内部决策日志。 |

## 隐私与数据

- 所有内容都在本机，插件不发起任何网络请求。
- 只在已启用的工作区内写文件，另外在 DSH 主目录下保存一个决定文件。
- 从不删除或移动你或模型创建的文件。

## 限制

- 共享索引只列出工作区根目录下的文件；子目录按其中的文件本身参与索引。
- Windows 上已启动的沙箱进程保留启动时的授权；会话目录变更对文件工具与新启动进程生效。
- 目录被资源管理器或外部程序打开占用时改名会失败并保留旧名，下次标题变化时重试。
- 开关一次只切换一个工作区；除 `defaultEnabled` 外没有全局覆盖。
