/**
 * Host half of the All sessions bundle.
 *
 * The browser page cannot read Zed's SQLite database, so this row keeps a small
 * projection of Zed's own thread metadata on disk:
 *
 *   <DSH_HOME>/storages/zed-thread-titles.json
 *
 * For every Zed sidebar thread that originated from an external agent it stores
 * the effective title (Zed's rename override when present, otherwise the stored
 * title). The client half reads that file through `workspaceFiles.readBytes`
 * and shows the same name the user sees in Zed.
 *
 * The projection is refreshed on an interval while the DSH app is running; it
 * is best-effort and never throws into the profile tree.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';

const POLL_MS = 5000;
const DIGEST_POLL_MS = 15000;
const CLAUDE_POLL_MS = 10000;
const DIGEST_TEXT_LIMIT = 6000;
const TOOL_ARGS_LIMIT = 1200;
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

function projectionPath() {
  return path.join(dshHome(), 'storages', 'zed-thread-titles.json');
}

export function digestPath() {
  return path.join(dshHome(), 'storages', 'all-sessions-messages.json');
}

function sessionsRoot() {
  return path.join(dshHome(), 'sessions');
}

export function claudeMetaPath() {
  return path.join(dshHome(), 'storages', 'claude-sessions.json');
}

export function claudeMessagesPath() {
  return path.join(dshHome(), 'storages', 'claude-messages.json');
}

function claudeProjectsRoot() {
  return path.join(os.homedir(), '.claude', 'projects');
}

/** Locate the Claude Code CLI; cmd.exe sessions do not always have the npm shim on PATH. */
export function resolveClaudeCommand() {
  const candidates = [];
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    candidates.push(path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'));
    candidates.push(path.join(appData, 'npm', 'claude.cmd'));
    candidates.push(path.join(appData, 'npm', 'claude.exe'));
  } else {
    candidates.push(path.join(os.homedir(), '.local', 'bin', 'claude'));
    candidates.push('/usr/local/bin/claude');
    candidates.push('/opt/homebrew/bin/claude');
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {}
  }
  const names = process.platform === 'win32' ? ['claude.cmd', 'claude.exe', 'claude'] : ['claude'];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch {}
    }
  }
  return 'claude';
}

function zedThreadsDbPath() {
  const candidates = [];
  if (process.platform === 'darwin') {
    candidates.push(path.join(os.homedir(), 'Library', 'Application Support', 'Zed', 'db', '0-stable', 'db.sqlite'));
  } else if (process.platform === 'linux') {
    const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
    candidates.push(path.join(dataHome, 'zed', 'db', '0-stable', 'db.sqlite'));
    candidates.push(path.join(dataHome, 'Zed', 'db', '0-stable', 'db.sqlite'));
  } else {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(path.join(localAppData, 'Zed', 'db', '0-stable', 'db.sqlite'));
  }
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

const THREAD_SQL = 'select session_id, agent_id, title, title_override, archived, updated_at from sidebar_threads where session_id is not null';

async function queryThreads(source) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    return db.prepare(THREAD_SQL).all();
  } finally {
    try { db.close(); } catch {}
  }
}

async function readZedThreads() {
  const source = zedThreadsDbPath();
  if (!fs.existsSync(source)) return [];
  try {
    return await queryThreads(source);
  } catch {
    // WAL mode may refuse read-only opens while Zed holds the write lock; copy
    // the database triple into a scratch directory and read that snapshot.
    let scratch;
    try {
      scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-zed-threads-'));
      for (const suffix of ['', '-wal', '-shm']) {
        const from = source + suffix;
        if (fs.existsSync(from)) fs.copyFileSync(from, path.join(scratch, 'db.sqlite' + suffix));
      }
      return await queryThreads(path.join(scratch, 'db.sqlite'));
    } catch {
      return [];
    } finally {
      if (scratch) {
        try { fs.rmSync(scratch, { recursive: true, force: true }); } catch {}
      }
    }
  }
}

/** Build the wire projection from raw `sidebar_threads` rows. */
export function buildProjection(rows, now = new Date()) {
  const threads = {};
  for (const row of rows) {
    const sessionId = row.session_id === null || row.session_id === undefined ? '' : String(row.session_id).trim();
    if (sessionId.length === 0) continue;
    const storedTitle = typeof row.title === 'string' ? row.title.trim() : '';
    const override = typeof row.title_override === 'string' ? row.title_override.trim() : '';
    threads[sessionId] = {
      title: override.length > 0 ? override : storedTitle,
      storedTitle,
      override: override.length > 0 ? override : null,
      archived: row.archived === 1 || row.archived === true || row.archived === '1',
      agentId: row.agent_id === null || row.agent_id === undefined ? null : String(row.agent_id),
      updatedAt: row.updated_at === null || row.updated_at === undefined ? null : String(row.updated_at),
    };
  }
  return {
    version: 1,
    updatedAt: now.toISOString(),
    source: zedThreadsDbPath(),
    threads,
  };
}

/** One refresh of the on-disk projection; safe to call from a test harness. */
export async function syncZedThreads(now = new Date()) {
  const rows = await readZedThreads();
  const projection = buildProjection(rows, now);
  const target = projectionPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const serialized = JSON.stringify(projection);
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, serialized, 'utf8');
  fs.renameSync(temporary, target);
  return projection;
}

function textParts(content) {
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const part of content) {
    if (part && part.type === 'text' && typeof part.text === 'string' && part.text.trim()) parts.push(part.text);
  }
  return parts.join('\n');
}

function decodeZstdFrames(file) {
  const raw = fs.readFileSync(file);
  let text = '';
  let offset = 0;
  while (offset < raw.length) {
    const next = raw.indexOf(ZSTD_MAGIC, offset + 1);
    const end = next === -1 ? raw.length : next;
    try {
      text += zlib.zstdDecompressSync(raw.subarray(offset, end)).toString('utf8');
    } catch {}
    offset = end;
  }
  return text;
}

function pickSessionLogs(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((name) => /^session.*\.jsonl\.zstd$/.test(name));
  } catch {
    return [];
  }
  // A session can keep both a legacy log and a v4 log (e.g. after migration);
  // the message history may only be complete in one of them, so read them all
  // and merge by time+text later.
  return names.map((name) => path.join(dir, name));
}

function listSessionLogs() {
  const root = sessionsRoot();
  const out = [];
  let buckets = [];
  try {
    buckets = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const bucket of buckets) {
    if (!bucket.isDirectory()) continue;
    const bucketDir = path.join(root, bucket.name);
    let entries = [];
    try {
      entries = fs.readdirSync(bucketDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      // Session directories are usually named `session-<uuid>`, but ACP/Zed
      // sessions use the bare session id, so accept any directory with a log.
      const files = pickSessionLogs(path.join(bucketDir, entry.name));
      if (files.length > 0) out.push({ sessionId: entry.name, files });
    }
  }
  return out;
}

/**
 * Extract the searchable conversation text of one session:
 *   u — user messages, a — assistant text, c — tool call name + arguments.
 * Tool results (command output, file contents, search results) are excluded.
 */
export function extractSessionMessages(sessionId, text) {
  const messages = [];
  const seen = new Set();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const data = event && event.data;
    if (!data) continue;
    let kind = '';
    let body = '';
    if (event.type === 'user/message') {
      kind = 'u';
      body = textParts(data.content);
    } else if (event.type === 'assistant/message') {
      kind = 'a';
      body = textParts((data.message || {}).content);
    } else if (event.type === 'tool/call') {
      kind = 'c';
      const name = typeof data.name === 'string' ? data.name : '';
      let args = '';
      if (typeof data.arguments === 'string') args = data.arguments;
      else if (data.arguments !== undefined) {
        try { args = JSON.stringify(data.arguments); } catch { args = ''; }
      }
      body = `${name} ${args}`.trim();
    }
    if (!kind || !body) continue;
    body = body.trim();
    const limit = kind === 'c' ? TOOL_ARGS_LIMIT : DIGEST_TEXT_LIMIT;
    if (body.length > limit) body = `${body.slice(0, limit)}…`;
    const key = `${kind}:${event.seq}:${body.slice(0, 120)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    messages.push({ s: sessionId, k: kind, t: Number(event.time) || 0, x: body });
  }
  return messages;
}

const digestCache = new Map();
let digestFingerprint = '';

/** Rebuild the client-side search digest from changed session logs. */
export async function syncMessageDigest(ctx = {}) {
  const logs = listSessionLogs();
  if (logs.length === 0) return false;
  let changed = false;
  const seen = new Set();
  for (const { sessionId, files } of logs) {
    seen.add(sessionId);
    const stats = [];
    for (const file of files) {
      try {
        const stat = fs.statSync(file);
        stats.push({ file, mtimeMs: stat.mtimeMs, size: stat.size });
      } catch {}
    }
    if (stats.length === 0) continue;
    const cached = digestCache.get(sessionId);
    const same = cached
      && cached.files.length === stats.length
      && stats.every((entry) => cached.files.some((old) => old.file === entry.file && old.mtimeMs === entry.mtimeMs && old.size === entry.size));
    if (same) continue;
    try {
      const messages = [];
      const seenMessages = new Set();
      for (const { file } of stats) {
        const text = decodeZstdFrames(file);
        for (const message of extractSessionMessages(sessionId, text)) {
          const key = `${message.k}:${message.t}:${message.x.slice(0, 200)}`;
          if (seenMessages.has(key)) continue;
          seenMessages.add(key);
          messages.push(message);
        }
      }
      digestCache.set(sessionId, { files: stats, messages });
      changed = true;
    } catch (error) {
      ctx.logger?.warn?.(`all-sessions: digest skipped ${sessionId}: ${String(error)}`);
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  for (const id of [...digestCache.keys()]) {
    if (!seen.has(id)) {
      digestCache.delete(id);
      changed = true;
    }
  }
  if (!changed) return false;
  const messages = [];
  for (const entry of digestCache.values()) messages.push(...entry.messages);
  messages.sort((a, b) => a.t - b.t);
  const serialized = JSON.stringify({ version: 1, generatedAt: new Date().toISOString(), messages });
  const fingerprint = createHash('sha1').update(serialized).digest('hex');
  if (fingerprint === digestFingerprint && fs.existsSync(digestPath())) return false;
  const target = digestPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, serialized, 'utf8');
  fs.renameSync(temporary, target);
  digestFingerprint = fingerprint;
  return true;
}

function writeAtomic(target, serialized) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, serialized, 'utf8');
  fs.renameSync(temporary, target);
}

function listClaudeSessionFiles() {
  const root = claudeProjectsRoot();
  const out = [];
  let buckets = [];
  try {
    buckets = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i.test(entry.name)) continue;
      out.push(full);
    }
  };
  walk(root);
  return out;
}

/** Extract one Claude Code transcript: metadata plus searchable messages. */
export function extractClaudeSession(sessionId, text) {
  const meta = { id: sessionId, cwd: '', aiTitle: '', firstUser: '', surface: 'cc', updatedAt: 0 };
  const messages = [];
  const seen = new Set();
  const entrypoints = new Map();

  const push = (kind, body, time) => {
    const trimmed = String(body || '').trim();
    if (!trimmed) return;
    const limit = kind === 'c' ? TOOL_ARGS_LIMIT : DIGEST_TEXT_LIMIT;
    const value = trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed;
    const key = `${kind}:${time}:${value.slice(0, 120)}`;
    if (seen.has(key)) return;
    seen.add(key);
    messages.push({ s: sessionId, k: kind, t: Number(time) || 0, x: value });
  };

  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof event.cwd === 'string' && event.cwd && !meta.cwd) meta.cwd = event.cwd;
    if (typeof event.entrypoint === 'string' && event.entrypoint) entrypoints.set(event.entrypoint, (entrypoints.get(event.entrypoint) || 0) + 1);
    if (event.type === 'ai-title' && typeof event.aiTitle === 'string' && event.aiTitle.trim()) meta.aiTitle = event.aiTitle.trim();
    let time = 0;
    if (event.timestamp) {
      const ms = Date.parse(event.timestamp);
      if (Number.isFinite(ms)) {
        time = ms;
        if (ms > meta.updatedAt) meta.updatedAt = ms;
      }
    }
    if (event.type === 'user') {
      const body = textParts(event.message && event.message.content).trim();
      if (body) {
        if (!meta.firstUser) meta.firstUser = body.slice(0, 200);
        push('u', body, time);
      }
    } else if (event.type === 'assistant') {
      const content = event.message && event.message.content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (!part) continue;
        if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) push('a', part.text, time);
        else if (part.type === 'tool_use') {
          let args = '';
          try {
            args = JSON.stringify(part.input);
          } catch {
            args = '';
          }
          push('c', `${part.name || ''} ${args}`.trim(), time);
        }
      }
    }
  }

  let surface = 'cc';
  let best = 0;
  for (const [entrypoint, count] of entrypoints) {
    if (count <= best) continue;
    best = count;
    surface = entrypoint === 'sdk-cli'
      ? 'cli'
      : entrypoint === 'claude-vscode'
        ? 'vscode'
        : entrypoint === 'sdk-ts'
          ? 'zed'
          : 'cc';
  }
  meta.surface = surface;
  return { meta, messages };
}

const claudeCache = new Map();
let claudeFingerprint = '';

/** Rebuild the Claude Code session list + message digest from changed transcripts. */
export async function syncClaudeSessions(ctx = {}) {
  const files = listClaudeSessionFiles();
  if (files.length === 0) return false;
  let changed = false;
  const seen = new Set();
  for (const file of files) {
    const sessionId = path.basename(file, '.jsonl');
    seen.add(sessionId);
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    const cached = claudeCache.get(sessionId);
    if (cached && cached.file === file && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) continue;
    try {
      const extracted = extractClaudeSession(sessionId, fs.readFileSync(file, 'utf8'));
      claudeCache.set(sessionId, { file, mtimeMs: stat.mtimeMs, size: stat.size, meta: extracted.meta, messages: extracted.messages });
      changed = true;
    } catch (error) {
      ctx.logger?.warn?.(`all-sessions: claude session skipped ${sessionId}: ${String(error)}`);
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  for (const id of [...claudeCache.keys()]) {
    if (!seen.has(id)) {
      claudeCache.delete(id);
      changed = true;
    }
  }

  // Zed renames live in Zed's DB; they win over Claude's own ai-title.
  const zedTitles = new Map();
  try {
    for (const row of await readZedThreads()) {
      if (!row || row.agent_id !== 'claude-acp') continue;
      const id = row.session_id === null || row.session_id === undefined ? '' : String(row.session_id).trim();
      if (!id) continue;
      const override = typeof row.title_override === 'string' ? row.title_override.trim() : '';
      const title = override || (typeof row.title === 'string' ? row.title.trim() : '');
      if (title) zedTitles.set(id, title);
    }
  } catch {}

  if (!changed && fs.existsSync(claudeMetaPath()) && fs.existsSync(claudeMessagesPath())) return false;

  const sessions = [];
  const messages = [];
  for (const [id, entry] of claudeCache) {
    const zedTitle = zedTitles.get(id);
    const title = zedTitle || entry.meta.aiTitle || entry.meta.firstUser || '';
    sessions.push({
      id,
      cwd: entry.meta.cwd,
      title,
      surface: zedTitle ? 'zed' : entry.meta.surface,
      updatedAt: entry.meta.updatedAt || 0,
      messageCount: entry.messages.length,
    });
    messages.push(...entry.messages);
  }
  sessions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  messages.sort((a, b) => (a.t || 0) - (b.t || 0));
  const metaJson = JSON.stringify({ version: 1, generatedAt: new Date().toISOString(), cli: resolveClaudeCommand(), sessions });
  const messageJson = JSON.stringify({ version: 1, generatedAt: new Date().toISOString(), messages });
  const fingerprint = createHash('sha1').update(metaJson).update('\u0000').update(messageJson).digest('hex');
  if (fingerprint === claudeFingerprint) return false;
  writeAtomic(claudeMetaPath(), metaJson);
  writeAtomic(claudeMessagesPath(), messageJson);
  claudeFingerprint = fingerprint;
  return true;
}

const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;

/**
 * Session ids are a single path segment. Reject anything that could escape the
 * bucket directory or name a file outside the session stores.
 */
export function isSafeSessionId(id) {
  if (typeof id !== 'string') return false;
  if (id.includes('..') || id.includes('/') || id.includes('\\')) return false;
  return SAFE_SESSION_ID.test(id);
}

/** Locate `<DSH_HOME>/sessions/<bucket>/<id>/` for a session id. */
export function findDshSessionDir(sessionId, root = sessionsRoot()) {
  let buckets;
  try {
    buckets = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const bucket of buckets) {
    if (!bucket.isDirectory()) continue;
    const candidate = path.join(root, bucket.name, sessionId);
    try {
      if (fs.statSync(candidate).isDirectory()) return candidate;
    } catch {}
  }
  return null;
}

/** Locate the Claude Code transcript `<id>.jsonl` under ~/.claude/projects. */
export function findClaudeSessionFile(sessionId, root = claudeProjectsRoot()) {
  const target = `${sessionId}.jsonl`;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name === target) return full;
    }
  }
  return null;
}

export function trashRoot(home = dshHome()) {
  return path.join(home, 'storages', 'deleted-sessions');
}

/**
 * Move a session directory or transcript into the local trash so the user can
 * still recover it by hand. Layout: deleted-sessions/<timestamp>/<session-id>.
 * Never deletes the payload outright; a failed move leaves the source in place.
 */
export function moveToTrash(sourcePath, home = dshHome(), label = path.basename(sourcePath), io = fs) {
  if (!io.existsSync(sourcePath)) {
    const error = new Error(`session storage not found: ${sourcePath}`);
    error.code = 'ENOENT';
    throw error;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const container = path.join(trashRoot(home), stamp);
  try {
    io.mkdirSync(container, { recursive: true });
  } catch (error) {
    // An unwritable recycle folder must surface as a server failure, not as a
    // "session busy" answer; the source is still untouched at this point.
    error.code = 'ETRASH';
    throw error;
  }
  let entryName = label;
  try {
    if (io.statSync(sourcePath).isFile() && path.extname(sourcePath)) entryName += path.extname(sourcePath);
  } catch {}
  let target = path.join(container, entryName);
  for (let attempt = 1; io.existsSync(target); attempt += 1) target = path.join(container, `${entryName}-${attempt}`);
  try {
    io.renameSync(sourcePath, target);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    io.cpSync(sourcePath, target, { recursive: true });
    try {
      io.rmSync(sourcePath, { recursive: true, force: true });
    } catch (removeError) {
      // A partial source removal cannot be rolled back. Keep the complete trash
      // copy (the only full recovery path) and report the failure with its path
      // instead of deleting the copy and losing data twice.
      const error = new Error('session source removal failed after copy');
      error.code = 'EPARTIAL';
      error.trashedTo = target;
      error.cause = removeError;
      throw error;
    }
  }
  return { trashedTo: target };
}

const WEB_SERVER_KEYS = ['webServer', 'httpServer'];
const DELETE_ROUTE = '/plugins/dsh-zed-cc-workbench/delete';
const DELETE_BODY_LIMIT = 16 * 1024;

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    const fail = (code) => {
      const error = new Error(code === 413 ? 'request body is too large' : 'invalid request body');
      error.status = code;
      reject(error);
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > DELETE_BODY_LIMIT) {
        fail(413);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.once('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        const value = text === '' ? {} : JSON.parse(text);
        if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('body');
        resolve(value);
      } catch {
        fail(400);
      }
    });
    req.once('error', () => fail(400));
    req.once('aborted', () => fail(400));
  });
}

/**
 * Remove a resident Session from the Host store. `Session` itself has no
 * detach method: the store keeps entries in a private map and each entry owns
 * the detach capability, so the entry is reached through that map. A Session
 * that is not resident (cold, file-backed) returns 'not-resident'.
 */
function detachResidentSession(ctx, sessionId) {
  let sessions;
  try {
    sessions = ctx.get('sessions');
  } catch {
    return 'no-service';
  }
  if (!sessions) return 'no-service';
  try {
    const store = sessions.store;
    const entry = store && typeof store.get === 'function' ? store.get(sessionId) : undefined;
    if (entry && typeof entry.detach === 'function') {
      entry.detach();
      return 'detached';
    }
  } catch (error) {
    ctx.logger?.warn?.(`all-sessions: detach failed for ${sessionId}: ${String(error)}`);
    return 'failed';
  }
  return 'not-resident';
}

function runningAgent(ctx, sessionId) {
  let agents;
  try {
    agents = ctx.get('agents');
  } catch {
    agents = undefined;
  }
  // Fail closed: without the agent registry this Host cannot prove the session
  // is stopped, and deleting a live session would lose an in-flight turn.
  if (!agents || typeof agents.get !== 'function') return { unavailable: true };
  let agent;
  try {
    agent = agents.get(sessionId);
  } catch {
    return { unavailable: true };
  }
  if (!agent || !agent.status) return {};
  if (agent.status === 'idle' || agent.status === 'stopped') return {};
  return { blocked: true, status: String(agent.status) };
}

/** Busy-file markers a session directory can hold on Windows. */
function isBusy(error) {
  return Boolean(error) && ['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(error.code);
}

/**
 * Register the delete route on the Host web server. Registration is retried
 * whenever a candidate web-server service appears, mirroring how sibling
 * plugins attach their own routes.
 */
export function installDeleteRoute(ctx, deps = {}) {
  const move = typeof deps.moveToTrash === 'function' ? deps.moveToTrash : moveToTrash;
  const syncDsh = typeof deps.syncMessageDigest === 'function' ? deps.syncMessageDigest : syncMessageDigest;
  const syncCc = typeof deps.syncClaudeSessions === 'function' ? deps.syncClaudeSessions : syncClaudeSessions;
  const locateDsh = typeof deps.findDshSessionDir === 'function' ? deps.findDshSessionDir : findDshSessionDir;
  const locateCc = typeof deps.findClaudeSessionFile === 'function' ? deps.findClaudeSessionFile : findClaudeSessionFile;
  let installed = false;
  let disposeRoute;
  const install = () => {
    if (installed) return;
    let raw;
    try {
      raw = ctx.get(WEB_SERVER_KEYS[0]) ?? ctx.get(WEB_SERVER_KEYS[1]);
    } catch {
      return;
    }
    if (!raw || typeof raw.register !== 'function') return;
    installed = true;
    const route = {
      kind: 'exact',
      method: 'POST',
      path: DELETE_ROUTE,
      handler: async (req, res) => {
        let connection;
        try {
          connection = ctx.get('connection');
        } catch {
          connection = undefined;
        }
        const rejection = connection === undefined ? 503 : connection.requestRejection(req);
        if (rejection !== undefined) {
          sendJson(res, rejection, {
            error: rejection === 503 ? 'authentication unavailable' : rejection === 401 ? 'unauthorized' : 'forbidden',
          });
          return;
        }

        let body;
        try {
          body = await readJsonBody(req);
        } catch (error) {
          sendJson(res, error.status || 400, { error: error.message });
          return;
        }

        const kind = body.kind === 'cc' ? 'cc' : body.kind === 'dsh' ? 'dsh' : '';
        const id = typeof body.id === 'string' ? body.id : '';
        if (!kind) {
          sendJson(res, 400, { error: 'kind must be "dsh" or "cc"' });
          return;
        }
        if (!isSafeSessionId(id)) {
          sendJson(res, 400, { error: 'invalid session id' });
          return;
        }
        const agentState = runningAgent(ctx, id);
        if (agentState.unavailable) {
          sendJson(res, 503, { error: 'agent state unavailable', code: 'unavailable' });
          return;
        }
        if (agentState.blocked) {
          sendJson(res, 409, { error: 'session is busy', code: 'running', status: agentState.status });
          return;
        }

        const source = kind === 'dsh' ? locateDsh(id) : locateCc(id);
        if (source === null) {
          sendJson(res, 404, { error: 'session storage not found', code: 'missing' });
          return;
        }

        let moved;
        try {
          moved = move(source, dshHome(), id);
        } catch (error) {
          if (error && error.code === 'EPARTIAL') {
            ctx.logger?.warn?.(`all-sessions: partial move kept a trash copy for ${id}: ${String(error)}`);
            sendJson(res, 500, { error: 'session source removal failed', code: 'partial', trashedTo: error.trashedTo });
            return;
          }
          if (isBusy(error)) {
            sendJson(res, 409, { error: 'session storage is in use', code: 'busy' });
            return;
          }
          if (error && error.code === 'ENOENT') {
            sendJson(res, 404, { error: 'session storage not found', code: 'missing' });
            return;
          }
          ctx.logger?.warn?.(`all-sessions: delete failed for ${id}: ${String(error)}`);
          sendJson(res, 500, { error: 'delete failed', code: 'failed' });
          return;
        }

        // Drop the row from the live session catalog. A resident (stopped but
        // still held) Session keeps the Host list returning it after every
        // baseline pull, so detach it first; detach also emits session/disposed,
        // which the controller forwards as api-session/removed. The explicit
        // emit below covers a Session that was never resident.
        if (kind === 'dsh') {
          detachResidentSession(ctx, id);
          try {
            ctx.emit?.('api-session/removed', id);
          } catch (error) {
            ctx.logger?.warn?.(`all-sessions: could not emit session removal for ${id}: ${String(error)}`);
          }
        }

        // Drop the session from the search digests; failure here must not undo
        // a successful move.
        try {
          if (kind === 'dsh') await syncDsh(ctx);
          else await syncCc(ctx);
        } catch (error) {
          ctx.logger?.warn?.(`all-sessions: digest rebuild after delete failed: ${String(error)}`);
        }

        sendJson(res, 200, { ok: true, kind, id, trashedTo: moved.trashedTo });
      },
    };
    const register = () => {
      let called = false;
      try {
        const dispose = raw.register(route);
        const cleanup = () => {
          if (called) return;
          called = true;
          try { dispose?.(); } catch {}
        };
        disposeRoute = cleanup;
        return cleanup;
      } catch (error) {
        // A duplicate registration must not abort plugin activation: report it
        // and leave the single existing route in place.
        ctx.logger?.warn?.(`all-sessions: delete route registration failed: ${String(error)}`);
        const noop = () => {};
        disposeRoute = noop;
        return noop;
      }
    };
    if (typeof ctx.effect === 'function') ctx.effect(register, 'all-sessions: delete route');
    else disposeRoute = register();
  };
  install.dispose = () => {
    installed = false;
    try { disposeRoute?.(); } catch {}
    disposeRoute = undefined;
  };
  install();
  return install;
}

export function apply(ctx) {
  let stopped = false;
  let lastPayload = '';

  const tick = async () => {
    if (stopped) return;
    try {
      const rows = await readZedThreads();
      if (rows.length === 0 && !fs.existsSync(zedThreadsDbPath())) return;
      const projection = buildProjection(rows);
      // Detect changes on the thread map alone: the timestamp would otherwise
      // rewrite the file every poll.
      const fingerprint = JSON.stringify(projection.threads);
      if (fingerprint === lastPayload) return;
      const target = projectionPath();
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const temporary = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(projection), 'utf8');
      fs.renameSync(temporary, target);
      lastPayload = fingerprint;
    } catch (error) {
      ctx.logger?.warn?.(`all-sessions: Zed title sync skipped: ${String(error)}`);
    }
  };

  void tick();
  const timer = setInterval(() => { void tick(); }, POLL_MS);
  timer.unref?.();

  const digestTick = async () => {
    if (stopped) return;
    try {
      await syncMessageDigest(ctx);
    } catch (error) {
      ctx.logger?.warn?.(`all-sessions: message digest skipped: ${String(error)}`);
    }
  };
  const digestStart = setTimeout(() => { void digestTick(); }, 1500);
  digestStart.unref?.();
  const digestTimer = setInterval(() => { void digestTick(); }, DIGEST_POLL_MS);
  digestTimer.unref?.();

  const claudeTick = async () => {
    if (stopped) return;
    try {
      await syncClaudeSessions(ctx);
    } catch (error) {
      ctx.logger?.warn?.(`all-sessions: claude digest skipped: ${String(error)}`);
    }
  };
  const claudeStart = setTimeout(() => { void claudeTick(); }, 2500);
  claudeStart.unref?.();
  const claudeTimer = setInterval(() => { void claudeTick(); }, CLAUDE_POLL_MS);
  claudeTimer.unref?.();

  const install = installDeleteRoute(ctx);
  try {
    ctx.on?.('internal/service', (name) => {
      if (WEB_SERVER_KEYS.includes(name)) install();
    });
  } catch {}

  ctx.effect(() => () => {
    stopped = true;
    clearInterval(timer);
    clearTimeout(digestStart);
    clearInterval(digestTimer);
    clearTimeout(claudeStart);
    clearInterval(claudeTimer);
  }, 'all-sessions: zed thread title sync');
}
