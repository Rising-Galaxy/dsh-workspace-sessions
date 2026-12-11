# 插件收录申请 · 提交材料（按真实表单整理）

提交地址：https://github.com/polang233/dsh-plugin-index/issues/new?template=plugin-add.yml

表单只有 4 个字段，下面是**逐字段可直接复制**的内容。

---

## 字段 1 · 插件地址 / Plugin link（必填）

```
dsh-workspace-sessions
```

> 表单示例写的是「npm 包名或仓库地址」。填 npm 包名即可，因为它指向的正是这个包。
> 若维护者更希望填仓库地址，改用：
> ```
> https://github.com/Rising-Galaxy/dsh-workspace-sessions
> ```

---

## 字段 2 · 简短说明 / Summary（必填）

```
工作区会话目录：为工作区中的每个会话自动建立独立子文件夹，文件夹名即会话标题，可直接在系统资源管理器里按标题检索；工作区根目录的可复用脚本与工具自动汇总为索引（SHARED_TOOLS.md），后续会话先读索引再动手，避免重复造轮子。每个工作区在右键菜单与“⋯”菜单中提供「工作区目录模式」二级菜单，可在「工作区整体模式」与「会话独立目录模式」之间切换，生效项带勾。目录创建、会话移入、标题改名与索引刷新全部由插件自动完成，不需要模型遵守任何规则，因此不会因模型幻觉而漏建目录；完全在本机运行，不发送任何网络请求，也从不删除或移动用户或模型创建的文件。
```

英文版（如需表单用英文，替换上段）：

```
Workspace session folders: gives every conversation in a workspace its own folder named after the session title, so it can be found by name in the system file manager. Reusable scripts and tools at the workspace root are collected into an index (SHARED_TOOLS.md) that later sessions read before writing anything, so nothing is rebuilt twice. Each workspace gets a "Workspace directory mode" submenu in both its context menu and "..." menu, switching between "Whole workspace" and "Separate folder per session", with the active mode checked. Folder creation, the session move, title renames and index refreshes are all automatic and never depend on the model following a rule, so a hallucinating model cannot skip them. Everything runs locally, makes no network request, and never deletes or moves a file the user or the model created.
```

---

## 字段 3 · 插件实际效果 / Plugin screenshots（可选）

维护者明确要求：**要真实使用截图，不要 Logo、装饰边框或广告图**。

建议提交 2 张（需要你本人操作，我没有浏览器控制能力）：

1. 在侧栏某个工作区上右键 → 展开「工作区目录模式」子菜单，截整屏
   说明：`工作区行右键菜单中的「工作区目录模式」子菜单，当前生效项带勾`
2. 打开 `sessions/` 目录，展示以标题命名的文件夹
   说明：`每个会话一个文件夹，目录名即会话标题`

可用的图床：直接把图片拖进 issue 输入框（GitHub 会自动生成链接）。

> 我准备的 `docs/preview.svg` 是**示意图**，按维护者规则不属于“真实截图”，建议不要作为主图提交。

---

## 字段 4 · 补充信息 / Additional details（可选）

```
Logo: https://raw.githubusercontent.com/Rising-Galaxy/dsh-workspace-sessions/main/icon.svg
许可证: MIT（作者 Rising-Galaxy）
兼容: engines.dsh >=0.2.2-rc.1 <0.3.0；engines.node >=20.11.0
测试环境: DSH 0.2.2-rc.5（Desktop，desktop profile）、Electron 44.7.0、Node 24.21.0、Windows 11 专业版 build 10.0.26100、AMD64
仓库 topic 已设置: dsh-plugin, dsh, deepseek-harness, workspace, session-folders
建议分类: development（或 interface，按维护者判断）
与已有插件的区别: 目录名即会话标题（可在资源管理器直接检索）；按工作区独立切换模式而非全局；附带共享工具索引以减少重复劳动；全部由插件完成，不依赖模型遵守规则。
```

---

## 提交前自检

- [x] npm 包已公开发布：`dsh-workspace-sessions@1.1.1`
- [x] 仓库公开、含 `LICENSE`（MIT）、有 `LICENSE` 文件
- [x] `package.json` 声明 `dsh.bundle.patch`（`cordis.patch.yml` 在发布包内）
- [x] 仓库 topic 含 `dsh-plugin`
- [x] 兼容范围写在 `engines.dsh` / `engines.node`
- [ ] 真实界面截图（需你截取并附上）

---

## 不要做的事

- 不要提交 Logo 当作“实际效果”截图
- 不要在截图里露出 API Key、账号邮箱等个人信息
- 下架请用另一个模板（Remove a plugin），不要用本表单
