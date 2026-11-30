# 交付报告：全部会话（All sessions）插件

日期：2026-11-17  
位置：`C:\Users\hande\dsh-all-sessions-plugin`（版本 1.7.1，桌面 profile 以 `link:` 方式安装）

## 0. 本次更新（v1.9.0）

- 更名：插件从「全部会话 / @local/all-sessions」改为 **Zed / Claude Code 会话工作台**，npm 包名 `dsh-session-workbench`，版本 1.9.0。
- 客户端模块 id、bundle patch 行、locale 元数据、侧栏标签与页面标题同步改名；内部布局 key（`all-sessions`）保持不变，已有面板位置/状态不受影响。
- 本机 profile 已改为 link 到 `dsh-session-workbench`（pnpm 安装完成），重启 DSH 后以新名字加载。


## 0.1 本次更新（v1.8.3）

- 修复：Zed / VS Code / CLI 里新开的 Claude Code 会话也不会自动出现。原因是 CC 会话索引（`claude-sessions.json`）只在页面加载时读一次；现在页面每 10 秒、窗口聚焦时重读该索引，索引变化时清空消息摘要缓存（下次搜索重读，包含新会话正文）。
- Host 侧 CC 扫描间隔从 60s 降到 10s（按文件 mtime 增量；未变化的文件不重新解析）。
- 实测：页面打开状态下向索引加入新会话，10 秒内出现在列表；Zed 新会话的计数随索引更新（当前 116）。

## 0.2 本次更新（v1.8.2）

- 修复：Zed 上新建的会话不能及时出现在列表。客户端会话目录（session.list）平时只在拉起时做一次 baseline，外部进程（Zed 的 ACP proxy / 另一个 dsh 进程）新建的会话不会被推送到这个 Host。现在打开「全部会话」页会立即调用一次 `ctx.sessions.refresh()`，之后每 4 秒、以及窗口重新聚焦时再拉一次，Zed 新建的会话通常几秒内出现，不需要重启。

## 0.3 本次更新（v1.8.1）

- 修复：内嵌终端点「关闭」后再次点击 CC 会话打不开。原因是 `webTerminals.view()` 按 key 缓存视图，关闭后复用同一个 key 会拿到已经 dispose 的 view；现在每次打开都用唯一 key/contentId（`all-sessions-cc-<id>-<nonce>`、`all-sessions:<id>:<nonce>`），关闭后再点会创建新的终端并重新执行 resume。
- 关闭按钮加 `aria-label="关闭终端"`，便于识别（与页面上其他「关闭」区分）。

## 0.4 本次更新（v1.8.0）

- **页面内嵌终端**：DSH 在全局页面模式下会隐藏右侧栏（`sidebar-right` 的 `visible = activePanelId === null`），所以改为在「全部会话」页面右侧内嵌一个真正的终端（打包 xterm 5.3.0，MIT）。
  - 点 CC 行 → 页面右侧出现「终端 · <会话名>」面板，自动执行 `cd /d "<cwd>" && "<claude.exe>" --resume <id>`；实测起 `claude.exe --resume …` 且能看到之前的对话与 REPL。
  - 终端是真实 PTY（`webTerminals`），可输入、可滚动；「关闭」按钮结束终端进程；xterm 不可用/终端服务缺失时自动退回复制命令。
  - client.js 体积约 352 KB（含 xterm），tarball 98.4 KB。

## 0.5 本次更新（v1.7.1）

- 修正（v1.7.1）：cmd.exe 终端里 `claude` 可能不在 PATH（npm shim 被删/未生成）→ Host 解析 CLI 绝对路径（npm 全局包 `@anthropic-ai/claude-code/bin/claude.exe` → npm shim → PATH 扫描），写进 `claude-sessions.json` 的 `cli` 字段；命令用绝对路径执行。实测 cmd 下点击后成功起 `claude.exe --resume …`。

## 0.6 点击 CC 会话直接在终端恢复（v1.7.0）

- 点击 CC 会话行：通过 DSH 客户端服务 `sidebarRight` + `webTerminals` 在右侧栏开一个终端，等它可写后自动输入 `cd /d "<cwd>" && claude --resume <id>` 并回车；已实测起 `claude.exe --resume <id>`。
- 右侧按钮「复制恢复命令」仍只复制命令；终端服务不可用（旧版 DSH / 终端 plugin 未启用 / 找不到 tab）时自动退回复制，不报错。
- 实现要点：`sidebar.openTabIn(sessionId,'terminal',{params:{}})` → 从 `openTabs` 快照找 `{sessionId,tabId,kind:'terminal'}` → `tabDomain.occurrence` 取 address/params → `webTerminals.view(...)` → `view.mount()` → 等 `state.writable` → `view.write(text+'\r')`。

## 0.7 打包分发给同事（v1.6.1）

- 跨平台/可移植性修正：
  - 客户端不再写死 `C:\Users\hande`：从会话 `cwd` 推导候选 home，用 `workspaceFiles.list(<home>/.dsh)` / `readBytes(claude-sessions.json|zed-thread-titles.json)` / `stat` 多路探测（失败每 4s 重试，最多 3 次），命中后缓存到 localStorage；找不到时页面提示「无法定位 DSH 数据目录」，DSH 会话列表仍可用。
  - Host 的 Zed 数据库路径按 `process.platform` 分支（Windows / macOS / Linux）。
  - CC 恢复命令按 cwd 形态生成：Windows 用 `cd /d`，macOS/Linux 用 `cd`。
  - 修正：`workspaceFiles.stat(<home>/.dsh)` 对目录探测不可靠，曾导致升级后 CC 区/标题同步整体消失；已改为多路探测。
- 产出 tarball：`dsh-zed-cc-workbench-2.0.0.tgz`（105.2 KB，13 个文件，sha256 `4BA4E7A6…B66522748`）；旧版包已删除，避免误发。
- 安装步骤见 `docs/INSTALL.zh.md`：`dsh plugin --profile desktop add <tgz>` → 在 `dsh.profile.bundles` 加 `@local/all-sessions`（或设置页启用）→ 重启 DSH。
- 已在临时 npm 项目中验证 tarball 可安装、文件齐全；未修改本机 desktop profile。

## 0.8 本次更新（v1.6）

**把 Claude Code 会话也接进来（CLI / VS Code 插件 / Zed ACP）**

- Host 半侧扫描 `~/.claude/projects/**/<uuid>.jsonl`（只收顶层会话，跳过 `agent-*` 子代理日志），解析出：
  - 会话 id、cwd、最后活动时间、`ai-title`（Claude 自己生成的名字）、入口类型；
  - 可搜索消息：用户文本、助手文本、工具调用名称+参数（不含工具结果）。
- 来源识别：`entrypoint` → `sdk-cli` = CLI、`claude-vscode` = VS Code、`sdk-ts` = Zed/ACP；若该 id 命中 Zed 的 `claude-acp` 线程，则用 Zed 标题（含改名）并标记为 Zed。
- 写出 `~/.dsh/storages/claude-sessions.json`（114 个会话，19 KB）与 `claude-messages.json`（1.9 万条，13 MB），每 60s 按文件 mtime 增量刷新。
- Client 页面新增「Claude Code 会话」区：按时间排序，行上带 `CC` + 来源标签（CLI / VS Code / Zed）、工作目录短名；点击行或按钮复制恢复命令 `cd /d "<cwd>" && claude --resume <id>`；默认显示最近 12 条，可「显示全部」。
- 搜索：CC 消息并入统一的内容命中（与 DSH 会话同一套片段展示）；归档筛选为「已归档」时不显示 CC 行（CC 没有归档状态）。

## 0.9 本次更新（v1.5）

**插件自带的会话正文搜索（不再依赖 DSH 的 session-query-sqlite）**

- Host 半侧扫描 `~/.dsh/sessions/**`（多帧 zstd 逐帧解压，坏帧跳过），提取：
  - `u` 用户消息、`a` 助手文本、`c` 工具调用名称 + 参数；
  - **不包含** `tool/result` 工具输出（命令 stdout、文件内容、搜索结果）。
- 写成 `~/.dsh/storages/all-sessions-messages.json`（当前 11 MB / 1.27 万条），启动后每 15s 增量刷新（只重读变化的会话日志）。
- Client 首次搜索时通过 `workspaceFiles.readBytes` 读入内存，直接子串匹配（约 2–3 ms），命中显示片段；工具调用命中带「工具：」前缀。
- 优点：中文子串可搜（DSH 原生 FTS 的 unicode61 对中文无效）；不需要开 DSH 搜索索引；旧版日志也能读，不会被 seq gap 阻塞；不改任何会话文件。
- 兼容：会话目录名不一定是 `session-*`（Zed/ACP 会话用裸 session id），扫描时按"目录里有会话日志"判断；同一会话的旧版日志与 v4 日志会合并去重（按 时间+文本），避免迁移后丢历史。
- 验证：`灰阶过渡`、`调节PAM3`、`工作仓库`、`经济学人`、`六爻` 均命中；`Get-ChildItem` 命中工具调用参数；真机搜索 `灰阶过渡` 在 `dsh_3280 PAM3` 行显示「正文匹配：…白色的灰阶过渡光滑的曲线」。

## 0.10 本次更新（v1.4）

在 v1.3 基础上继续增强工作区浏览：

1. **一键折叠 / 一键展开**：工具栏新增「全部折叠」「全部展开」，对当前（含筛选后的）所有工作组生效。
2. **默认全部折叠**：进入页面时只显示组头与「最近打开」，需要时再展开某个工作区。
3. **最近打开**：列表顶部新增「最近打开」区（最多 6 条），按最近活动排序；在本页打开过的会话会记录本地时间（`localStorage`）并优先置顶，行内带工作目录短名，方便跨工作区快速回到刚用过的会话。
4. 「最近打开」同样受搜索与「全部 / 未归档 / 已归档」筛选约束。
5. **v1.4.1 修正**：最近打开的排序改为 `max(DSH 更新时间, Zed 线程更新时间, 本页打开记录)`。Zed ACP 会话在 DSH 里的 header 时间往往停留在旧值（如 11/13），而 Zed 自己的 `sidebar_threads.updated_at` 才是真实使用时间；现在 `dsh_3280 PAM3` 这类 Zed 会话会按 Zed 时间（09:20）出现在最近打开里，行内时间也显示 Zed 时间。

## 0.11 本次更新（v1.3）

按反馈新增四项工作区浏览能力：

1. **按工作区分组**：列表按 `cwd` 分组，组头显示路径与数量，按组内会话数降序排列。
2. **工作区可折叠**：点击组头折叠/展开（`aria-expanded` + `ExpandCollapsePattern` 可访问），组头在滚动时吸顶。
3. **列表可滚动**：页面改为「顶部固定（标题/搜索/筛选）+ 列表独立滚动」布局，超出视口的内容上下滚动浏览。
4. **类型筛选**：`全部 / 未归档 / 已归档` 分段控件，实时显示各自数量（如 `全部 267 / 未归档 253 / 已归档 14`）。

真机验证（UIAutomation + 截图）：24 个工作组、267 行；折叠 `WorkBuddy\Claw` 后行数 267 → 213，展开后回到 267；切到「已归档」只剩已归档行，切回「全部」恢复；筛选与折叠均在真实页面上生效。

## 1. 交付目标

在 DSH 左侧栏提供「全部会话」页，让本机所有 DSH 会话（包括 Zed ACP 起的会话）可跨工作目录查看、搜索、打开，并满足：

1. 显示的名字与 Zed 里改过的线程名一致；
2. 每行有「归档 / 取消归档」，点击先确认再执行；另有「删除」，两次确认后把会话存储移入本地回收站（可手工恢复）；
3. 显示当前会话运行状态（运行中 / 已停止）。

## 2. 实现要点

| 部分 | 改动 |
| --- | --- |
| `client.js` | 侧栏面板 + 主页面；搜索（标题/目录/ID 即时匹配 + 250ms 防抖的 Host 正文搜索）；运行状态；确认式归档；Zed 标题投影读取；`PageErrorBoundary` 崩溃可视化 + 错误自动上报；`apply` 失败兜底页 |
| `index.js`（Host 半侧） | 每 5s 只读扫描 Zed `sidebar_threads`（`title_override` 优先），原子写入 `~/.dsh/storages/zed-thread-titles.json` |
| `dsh-acp-proxy.mjs` | Zed 连接期间同样刷新上述投影（复用 Host 半侧导出函数） |
| `~/.dsh/profiles/desktop/cordis.patch.yml` | 覆盖 `session-query-sqlite`：`path: C:\Users\hande\.dsh\storages\session-search.db`、`openAt: first-search`（开启 Host 正文索引） |

关键回归点：客户端插件访问 remote 命名空间必须声明完整服务名。

```js
inject: ['slots', 'locale', 'layout', 'uiWorkspace', 'sessions', 'workspaces', 'remote', 'remote.workspaceFiles']
```

只写 `'remote'` 会报 `cannot get property "remote.workspaceFiles" without inject`（页面黑屏/红字的直接原因）。

## 3. 验收证据

### 3.1 自动化测试（全部通过）

- `C:\Users\hande\_verify_all_sessions.mjs`：25 项 ALL PASS（语法、投影标题、inject 回归、归档/状态文案、profile patch、代理同步）
- `C:\Users\hande\_render_all_sessions.mjs`：react-test-renderer + 模拟 Cordis inject 约束
  - 页面渲染、Zed 标题经 `workspaceFiles` 生效
  - 归档按钮 → 确认框 → 确认后才调用 `archiveSession(id, { stopActivity: true })` → 对话框关闭、行变「取消归档」
  - 崩溃边界渲染错误文本（不再黑屏）

### 3.2 真机验证（Windows 桌面应用，UIAutomation 读取实际页面）

- 页面：`全部会话 · 本机所有 DSH 会话 · 267 个会话 · 24 个工作目录`
- 搜索 `PAM3` 过滤后精确命中目标行：

  ```text
  dsh_3280 PAM3  [Zed]  已停止  11/13 18:50 · 289ac838  [归档]
  ```

- 已归档会话行显示 `[已归档]` + `[取消归档]`
- 目标会话投影：`threads["289ac838-77e6-4739-a335-c3a9598a05df"].title = "dsh_3280 PAM3"`（`storedTitle` 保留原始长标题）
- 页面无红色错误；投影文件在页面挂载后被周期读取

## 4. 已知限制

**正文（全文）搜索当前不可用**，但页面按设计降级：标题 / 工作目录 / 会话 ID 搜索正常，并在正文搜索失败时显示明确提示。

原因（与插件无关，属 DSH 旧版日志兼容问题）：

- `session-query-sqlite` 在首次搜索时会对**全部持久化会话**做 reconcile；
- 本机 275 个会话日志中有 **112 个旧版 `session.jsonl.zstd`**（共 31.7 MB）存在事件序号跳号；
- v3 → v4 迁移失败会抛 `SessionFormatError: … seq gap …`，导致整个全文搜索请求返回 `session search failed`。

用户决定：**保持现状，不移动/不删除任何会话数据**。

## 5. 运维与回滚

- 客户端插件支持 HMR：修改 `client.js` 后宿主每 500ms 轮询产物并热替换，通常无需重启应用。
- desktop profile patch 备份：`~/.dsh/profiles/desktop/cordis.patch.yml.bak-search-20261116-224220`。
- 若以后要开启正文搜索，可用备用工具（当前未执行）：

  ```text
  node C:\Users\hande\dsh-quarantine-legacy-sessions.mjs            # dry-run，只报告
  node C:\Users\hande\dsh-quarantine-legacy-sessions.mjs --apply    # 隔离 112 个旧会话目录 + 生成 manifest
  node C:\Users\hande\dsh-quarantine-legacy-sessions.mjs --restore <manifest.json>
  ```

  隔离会把旧会话目录移到 `~/.dsh/sessions-quarantine/<时间戳>/`，可一键还原；副作用是这些旧会话暂时从列表消失。

- 删除会话按「移动到回收站」实现（DSH 持久化层没有删除接口）：两次确认后移动到 `~/.dsh/storages/deleted-sessions/<时间戳>/<会话id>/`，运行中/当前正在查看的会话拒绝删除。

## 6. 验收清单

- [x] Zed 改名后页面显示新名字（`dsh_3280 PAM3`）
- [x] 每行显示运行状态（运行中 / 已停止）
- [x] 行内归档 / 取消归档按钮，确认后执行
- [x] 归档状态与按钮文案同步（已归档行显示「取消归档」）
- [x] 页面崩溃时可显示错误文本并自动上报，不再纯黑
- [x] 标题 / 目录 / ID 搜索可用
- [ ] 正文全文搜索（被旧日志阻塞，按用户选择暂不处理）
- [x] 按工作区分组、组头显示路径与数量
- [x] 工作区可折叠/展开（组头吸顶）
- [x] 列表独立上下滚动（顶部标题/搜索/筛选固定）
- [x] 一键折叠 / 一键展开全部工作区
- [x] 默认全部折叠（只显示组头与最近打开）
- [x] 「最近打开」区（最近活动 + 本页打开记录，最多 6 条）
- [x] 类型筛选：全部 / 未归档 / 已归档（带实时计数）
- [x] 自动化测试与真机验证通过
