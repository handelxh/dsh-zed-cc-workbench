# Session workbench — usage and limitations

Adds a global **Session workbench** page to the left sidebar. It lists every Session the Host knows about, grouped by working directory, newest first inside each group, and opens one when selected.

## Usage

1. Open **Session workbench** in the sidebar.
2. The search box matches title, working directory, and Session ID immediately, and also searches message text through the Host content index (250 ms debounce, with snippets). If content search is disabled or fails, the page keeps metadata matches and prints a hint instead of failing silently.
3. Click a row to open that Session's conversation.
4. Each row shows `Running` / `Stopped` and an **Archive** / **Unarchive** button; both open a confirmation dialog before anything is executed. Archiving a running Session stops it first (`stopActivity`).
5. A **Zed** tag marks Sessions whose displayed title comes from the Zed thread projection. The page reads `<DSH_HOME>/storages/zed-thread-titles.json`, which the Host half (or the ACP proxy while a Zed thread is connected) writes from Zed's `sidebar_threads` table, preferring Zed's `title_override` over the stored title.

## Data sources

- Client Session catalog: `useSessions` (the same source as the sidebar).
- Archive state: the Client `workspaces` model (`archivedSessionIds`).
- Zed titles: `workspaceFiles.readBytes` reads the JSON projection; the projection is best-effort and absent when no Zed data is available.
- Opening: `ctx.uiWorkspace.openSession(id)`.

## Limitations

- Lists only Sessions visible to the current Host catalog; Sessions from other machines or other Hosts do not appear.
- Subagent-origin Sessions follow the sidebar rule and are hidden.
- Archived Sessions still appear in the list (marked) so they can be unarchived.
- Message-text search depends on the Host enabling its content index (`session-query-sqlite` `openAt: first-search` or `startup`). When the index is off, the page shows the metadata-only hint.
- Deleting a session asks for confirmation twice, then moves its storage (or the Claude Code transcript) to `~/.dsh/storages/deleted-sessions/<timestamp>/<session-id>/`; restore it by moving it back. The Host also emits the session-removal event so the sidebar drops the row without a restart; if the Host refuses that event, restart DSH. Running sessions, the session currently shown, and sessions with a terminal open in the page cannot be deleted. A Claude Code process running outside DSH cannot be detected reliably; the transcript is still moved and stays recoverable from the recycle folder, and a locked file is refused as busy.
- Zed titles refresh at the projection poll interval (5 s) and only while the Host half or a connected ACP proxy keeps the projection fresh.
