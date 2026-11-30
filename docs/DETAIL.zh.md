# 会话工作台 —— 使用与限制

在左侧栏新增一个全局「会话工作台」页：按工作目录分组列出 Host 能查到的所有会话，每组内按最近更新时间倒序，点击一行即打开该会话。

## 使用

1. 在左侧栏打开「会话工作台」。
2. 搜索框会立即按标题、工作目录、会话 ID 匹配；同时通过 Host 的正文索引搜索消息内容（250ms 防抖，命中行显示摘要片段）。如果正文索引未启用或失败，页面保留元数据匹配并显示提示，而不是静默失败。
3. 点击一行打开该会话的对话。
4. 每行显示「运行中 / 已停止」以及「归档 / 取消归档」按钮；两者都会先弹确认框再执行。归档正在运行的会话会先停止它（`stopActivity`）。
5. 标题旁带 **Zed** 标签的行表示标题来自 Zed 线程投影。页面读取 `<DSH_HOME>/storages/zed-thread-titles.json`，该文件由 Host 半侧（或 Zed 连接期间的 ACP 代理）从 Zed 的 `sidebar_threads` 表生成，优先使用 Zed 的 `title_override`（在 Zed 里改过的名字），否则用存储标题。

## 数据来源

- 会话目录：Client 端 `useSessions`（与侧栏同源）。
- 归档状态：Client 端 `workspaces` 模型的 `archivedSessionIds`。
- Zed 标题：通过 `workspaceFiles.readBytes` 读取上述 JSON 投影；该投影是尽力而为，没有 Zed 数据时自动回退到 DSH 标题。
- 打开会话：`ctx.uiWorkspace.openSession(id)`。

## 限制

- 只列出当前 Host 会话目录里的会话；其他机器或其他 Host 的会话不会出现。
- 按侧栏规则隐藏子代理来源的会话。
- 已归档会话仍会显示（带标记），方便取消归档。
- 正文搜索依赖 Host 启用内容索引（`session-query-sqlite` 的 `openAt: first-search` 或 `startup`）；索引关闭时页面会提示只能按元数据匹配。
- 删除会话需要两次确认，然后把会话存储（或 Claude Code 转录）移动到 `~/.dsh/storages/deleted-sessions/<时间戳>/<会话id>/`；把它移回原处即可恢复。Host 还会发出“会话已移除”事件，让 DSH 侧边栏立即去掉该行；若 Host 拒绝该事件，重启 DSH 即可。运行中的会话、当前正在查看的会话、页面内开着终端的会话不允许删除。外部正在运行的 Claude Code 进程无法可靠探测，删除仍按移动处理（数据在回收站可恢复），文件被占用时按 busy 拒绝。
- Zed 标题按投影轮询周期刷新（5 秒），且只在 Host 半侧或已连接的 ACP 代理持续更新投影时保持新鲜。
