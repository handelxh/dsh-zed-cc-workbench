# Zed / Claude Code session workbench

A DSH bundle that adds a **session workbench** page to the left sidebar: one list for every local DSH session plus Claude Code sessions (CLI / VS Code / Zed ACP).

- Panel: `all-sessions` (sidebar entry + main page). Display name: **Zed / Claude Code 会话工作台**.
- **Cross-workspace overview**: grouped by working directory, collapsible groups, "recently opened", running/stopped status.
- **Zed rename sync**: the Host mirrors Zed's `sidebar_threads` table (`title_override` first) so a thread renamed in Zed shows the same name here.
- **Chinese-friendly search**: in-browser substring search over a compact Host-built digest (user text, assistant text, tool-call name + arguments; no tool output). No DSH search index required.
- **Archive / unarchive** behind a confirmation dialog (`ctx.uiWorkspace.archiveSession`, with `stopActivity` for running sessions). No delete action.
- **Claude Code sessions**: lists `~/.claude/projects` sessions with their surface (CLI / VS Code / Zed), and resumes one in an embedded terminal (xterm) inside the page: `claude --resume <id>`.
- Reads: `useSessions` catalog, `workspaces` archive model, `workspaceFiles` Remote for the Host projections, `webTerminals` for the embedded terminal.

Data written by the Host lives under `<DSH_HOME>/storages/` (`zed-thread-titles.json`, `all-sessions-messages.json`, `claude-sessions.json`, `claude-messages.json`). Conversation text is stored there in plain text for search; no session file is modified.

There is intentionally no delete action: DSH's session persistence seam has no delete interface.

See `docs/DETAIL.md` and `docs/INSTALL.zh.md` for usage, installation and limitations.
