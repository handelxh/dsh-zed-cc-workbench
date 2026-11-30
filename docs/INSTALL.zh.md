# 安装说明（给同事）

本插件是一个 DSH bundle（Host + 浏览器两半），安装到 **DSH profile** 后会在左侧栏出现「会话工作台」页面。

## 包内容

- `index.js` / `client.js`：Host 半侧与页面
- `cordis.patch.yml`：bundle 插入行
- `locale/*.json`、`icon.svg`、`docs/`
- 需要 DSH 0.2.x（Host 使用 `node:sqlite`，不可用时仅影响 Zed 标题同步）

## 安装步骤（Windows，DSH 桌面版）

1. 把 `dsh-zed-cc-workbench-2.0.0.tgz` 放到本机任意目录，例如 `D:\dsh-plugins\`。
2. 在命令行执行（`dsh` 不可用时用 DeepSeek Harness 自带 CLI，见文末）：

   ```powershell
   dsh plugin --profile desktop add "D:\dsh-plugins\dsh-zed-cc-workbench-2.0.0.tgz"
   ```

   这会把包装进 `%USERPROFILE%\.dsh\profiles\desktop\node_modules`。

3. 启用 bundle：编辑 `%USERPROFILE%\.dsh\profiles\desktop\package.json`，在 `dsh.profile.bundles` 数组末尾加一行：

   ```json
   "dsh-zed-cc-workbench"
   ```

   （也可以在 DSH 的「设置 → 插件」里找到「Zed / Claude Code 会话工作台」并启用。）

4. 完全退出并重启 DSH。左侧栏出现「会话工作台」。

> 如果 `dsh` 命令不在 PATH：用
> `"C:\Users\<你>\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe" --expose-internals "C:\Users\<你>\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js" plugin --profile desktop add "<tgz 路径>"`
> 并设置环境变量 `ELECTRON_RUN_AS_NODE=1`。

## 会读取什么（隐私）

- `<你的用户目录>\.dsh\sessions`：DSH 会话日志（只读，用于生成标题/搜索摘要）
- `<你的用户目录>\.dsh\storages\*.json`：插件自己生成的投影/搜索摘要（明文，含对话文本）
- `%LOCALAPPDATA%\Zed\db\0-stable\db.sqlite`：只读，仅用于同步 Zed 线程标题（Zed 未安装则跳过）
- `%USERPROFILE%\.claude\projects`：只读，用于列出/搜索 Claude Code 会话（未安装 Claude Code 则跳过）

插件**不会修改**会话内容；归档走 DSH 自带 API（可恢复）。删除会把会话存储（或 Claude Code 转录）移动到 `~/.dsh/storages/deleted-sessions/<时间戳>/<会话id>/`，把它移回原位置即可恢复；运行中的会话和当前正在查看的会话不允许删除，外部正在运行的 Claude Code 进程无法可靠探测（删除仍按移动处理，数据可从回收站恢复），DSH 侧边栏可能要到重启后才不再显示它。

## 卸载

```powershell
dsh plugin --profile desktop remove "dsh-zed-cc-workbench"
```

并从 `package.json` 的 `dsh.profile.bundles` 删除该行，重启 DSH。

## 说明

- 页面通过 `workspaceFiles.stat/readBytes` 探测 `~/.dsh`，不依赖固定用户名路径；如果所有会话的工作目录都不在用户目录下，首页会提示「无法定位 DSH 数据目录」，此时标题同步/正文搜索/CC 会话不可用，但 DSH 会话列表本身仍可用。
- 「正文搜索」用的是插件自己生成的 8–14 MB 本地摘要（不入 DSH 的搜索索引），首次搜索会读一次该文件。
- 「Claude Code 会话」区点击行会在「会话工作台」页面右侧内嵌终端里自动执行 `claude --resume <id>`（页面内嵌 xterm，需要 DSH 启用终端）；右侧按钮只复制命令。终端不可用时自动退回复制。
