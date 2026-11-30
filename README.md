# Zed / Claude Code session workbench

![icon](docs/icon-180.png)

A DeepSeek Harness (DSH) bundle that adds a **session workbench** page to the left sidebar: one list for every local DSH session plus Claude Code sessions (CLI / VS Code / Zed ACP).

- **Cross-workspace overview**: grouped by working directory, collapsible groups, "recently opened", running/stopped status.
- **Zed rename sync**: the Host mirrors Zed's `sidebar_threads` table (rename override first), so a thread renamed in Zed shows the same name here.
- **Chinese-friendly search**: in-browser substring search over a compact Host-built digest (user text, assistant text, tool-call name + arguments). No DSH search index required, so legacy session logs cannot block it.
- **Archive / unarchive** behind a confirmation dialog (`ctx.uiWorkspace.archiveSession`).
- **Delete sessions** (DSH and Claude Code) with **two confirmation dialogs**: the storage moves to `~/.dsh/storages/deleted-sessions/` so it can be recovered by hand; running sessions are refused.
- **Claude Code sessions**: lists `~/.claude/projects` sessions with their surface (CLI / VS Code / Zed) and resumes one in an embedded terminal (xterm) inside the page: `claude --resume <id>`.

## Install

From npm (once published):

```powershell
dsh plugin --profile desktop add dsh-zed-cc-workbench
```

From this repository:

```powershell
git clone https://github.com/handelxh/dsh-zed-cc-workbench
dsh plugin --profile desktop add "link:$(Resolve-Path .\dsh-zed-cc-workbench)"
```

Then add `"dsh-zed-cc-workbench"` to `dsh.profile.bundles` in `%USERPROFILE%\.dsh\profiles\desktop\package.json` (or enable it in Settings → Plugins) and restart DSH.

See [docs/INSTALL.zh.md](docs/INSTALL.zh.md) for a Chinese walkthrough.

## How it works

- Host half (`index.js`): mirrors Zed titles, builds a search digest from DSH session logs, scans `~/.claude/projects` for Claude Code sessions, and serves `POST /plugins/dsh-zed-cc-workbench/delete` behind the DSH connection fence.
- Client half (`client.js`): renders the page, reads Host projections through `workspaceFiles`, polls the session catalog, and mounts the embedded terminal through `webTerminals`.

Data written by the Host lives under `<DSH_HOME>/storages/`:

| File | Contents |
| --- | --- |
| `zed-thread-titles.json` | Zed thread titles / rename overrides |
| `all-sessions-messages.json` | DSH message digest (user, assistant, tool-call name + arguments) |
| `claude-sessions.json` | Claude Code session index + resolved CLI path |
| `claude-messages.json` | Claude Code message digest |

Conversation text is stored there in plain text to make search fast; no session file is modified. The plugin reads `~/.claude/projects`, Zed's SQLite database (read-only), and DSH session logs.

## Limitations

- DSH hides its own right sidebar while a global page is shown, so the terminal is embedded in this page instead of the right sidebar.
- Windows-first paths: Claude CLI resolution and Zed database locations are handled per platform, but only Windows was verified in depth.
- Depends on internal DSH client services (`sidebar.panellist`, `main` slot, `webTerminals`, `workspaceFiles`); a DSH release may require updates.
- No hard delete: DSH's session persistence seam has no delete interface, so deleting moves the session storage (or Claude Code transcript) into a recycle folder instead of erasing it. DSH may keep showing the entry until it restarts.

## License

MIT. The embedded xterm.js 5.3.0 build is MIT; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
