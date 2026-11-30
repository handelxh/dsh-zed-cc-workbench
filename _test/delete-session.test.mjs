// Red/green tests for the session-delete helpers in the Host half.
// Run: node --test _test/delete-session.test.mjs  (Node 24 for zstd helpers)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mod = await import('../index.js');
const {
  isSafeSessionId,
  findDshSessionDir,
  findClaudeSessionFile,
  moveToTrash,
} = mod;

function tempRoot(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-del-${label}-`));
}

function coded(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

test('isSafeSessionId accepts real DSH and Claude Code ids', () => {
  assert.equal(isSafeSessionId('session-12afaa2f-6a76-4cfe-a44f-38e9f99ed742'), true);
  assert.equal(isSafeSessionId('12afaa2f-6a76-4cfe-a44f-38e9f99ed742'), true);
  assert.equal(isSafeSessionId('abcDEF123'), true);
});

test('isSafeSessionId rejects traversal and separator input', () => {
  for (const bad of ['', ' ', '..', '../evil', 'a/b', 'a\\b', '.hidden', 'x'.repeat(200), 'a b']) {
    assert.equal(isSafeSessionId(bad), false, `should reject ${JSON.stringify(bad)}`);
  }
});

test('findDshSessionDir locates the bucket directory for a session id', () => {
  const root = tempRoot('dsh');
  const bucket = path.join(root, '--C-Users-me-proj--');
  const sessionDir = path.join(bucket, 'session-abc123');
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(path.join(sessionDir, 'session.v4.jsonl.zstd'), 'x');

  assert.equal(findDshSessionDir('session-abc123', root), sessionDir);
  assert.equal(findDshSessionDir('session-missing', root), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('findClaudeSessionFile locates the transcript by uuid filename', () => {
  const root = tempRoot('cc');
  const proj = path.join(root, 'C--Users-me-proj');
  fs.mkdirSync(proj, { recursive: true });
  const id = '12afaa2f-6a76-4cfe-a44f-38e9f99ed742';
  const file = path.join(proj, `${id}.jsonl`);
  fs.writeFileSync(file, '{}\n');

  assert.equal(findClaudeSessionFile(id, root), file);
  assert.equal(findClaudeSessionFile('00000000-0000-4000-8000-000000000000', root), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('moveToTrash puts a session directory under deleted-sessions/<timestamp>/<id>', () => {
  const dshHome = tempRoot('home');
  const sessions = path.join(dshHome, 'sessions', '--bucket--');
  const source = path.join(sessions, 'session-abc123');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'session.v4.jsonl.zstd'), 'payload');

  const result = moveToTrash(source, dshHome, 'session-abc123');
  assert.equal(fs.existsSync(source), false, 'source must be gone');
  assert.equal(fs.existsSync(result.trashedTo), true, 'trash copy must exist');
  assert.equal(path.dirname(path.dirname(result.trashedTo)), path.join(dshHome, 'storages', 'deleted-sessions'));
  assert.match(path.basename(path.dirname(result.trashedTo)), /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(path.basename(result.trashedTo), 'session-abc123');
  assert.equal(fs.readFileSync(path.join(result.trashedTo, 'session.v4.jsonl.zstd'), 'utf8'), 'payload');
  fs.rmSync(dshHome, { recursive: true, force: true });
});

test('moveToTrash keeps the .jsonl extension for a Claude Code transcript', () => {
  const dshHome = tempRoot('home2');
  const source = path.join(dshHome, 'cc-cache', '12afaa2f-6a76-4cfe-a44f-38e9f99ed742.jsonl');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, '{}\n');

  const result = moveToTrash(source, dshHome, '12afaa2f-6a76-4cfe-a44f-38e9f99ed742');
  assert.equal(fs.existsSync(source), false);
  assert.equal(fs.existsSync(result.trashedTo), true);
  assert.equal(path.extname(result.trashedTo), '.jsonl');
  assert.equal(path.dirname(path.dirname(result.trashedTo)), path.join(dshHome, 'storages', 'deleted-sessions'));
  fs.rmSync(dshHome, { recursive: true, force: true });
});

test('moveToTrash fails loudly when the source does not exist', () => {
  const dshHome = tempRoot('home3');
  assert.throws(() => moveToTrash(path.join(dshHome, 'nope'), dshHome, 'nope'), /ENOENT|not found/i);
  fs.rmSync(dshHome, { recursive: true, force: true });
});

test('moveToTrash surfaces a busy rename without touching the source', () => {
  const dshHome = tempRoot('home4');
  const source = path.join(dshHome, 'session-busy');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'session.v4.jsonl.zstd'), 'x');
  const io = { ...fs, renameSync() { throw coded('EBUSY'); } };
  assert.throws(() => moveToTrash(source, dshHome, 'session-busy', io), (error) => error.code === 'EBUSY');
  assert.equal(fs.existsSync(path.join(source, 'session.v4.jsonl.zstd')), true, 'source must survive a busy rename');
  fs.rmSync(dshHome, { recursive: true, force: true });
});

test('moveToTrash keeps the complete trash copy when the EXDEV source removal fails', () => {
  const dshHome = tempRoot('home5');
  const source = path.join(dshHome, 'session-exdev');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'session.v4.jsonl.zstd'), 'x');
  const io = {
    ...fs,
    renameSync() { throw coded('EXDEV'); },
    cpSync(from, to) { fs.mkdirSync(to, { recursive: true }); fs.writeFileSync(path.join(to, 'session.v4.jsonl.zstd'), 'x'); },
    rmSync(target) { throw coded('EACCES'); },
  };
  assert.throws(() => moveToTrash(source, dshHome, 'session-exdev', io), (error) => error.code === 'EPARTIAL');
  assert.equal(fs.existsSync(path.join(source, 'session.v4.jsonl.zstd')), true, 'source must survive');
  const container = path.join(dshHome, 'storages', 'deleted-sessions');
  const findCopy = (dir) => fs.readdirSync(dir, { withFileTypes: true }).some((stampDir) => {
    if (!stampDir.isDirectory()) return false;
    const stampPath = path.join(dir, stampDir.name);
    return fs.readdirSync(stampPath, { withFileTypes: true }).some((entry) => {
      if (!entry.isDirectory()) return false;
      return fs.readdirSync(path.join(stampPath, entry.name)).includes('session.v4.jsonl.zstd');
    });
  });
  assert.equal(findCopy(container), true, 'the complete trash copy must be kept for recovery');
  fs.rmSync(dshHome, { recursive: true, force: true });
});

test('moveToTrash keeps the trash copy even when the source removal is partial', () => {
  const dshHome = tempRoot('home5b');
  const source = path.join(dshHome, 'session-partial');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'a.zstd'), 'a');
  fs.writeFileSync(path.join(source, 'b.zstd'), 'b');
  const io = {
    ...fs,
    renameSync() { throw coded('EXDEV'); },
    cpSync(from, to) {
      fs.mkdirSync(to, { recursive: true });
      for (const name of fs.readdirSync(from)) fs.copyFileSync(path.join(from, name), path.join(to, name));
    },
    rmSync(target) {
      if (target !== source) { fs.rmSync(target, { recursive: true, force: true }); return; }
      fs.rmSync(path.join(source, 'a.zstd'), { force: true });
      throw coded('EACCES');
    },
  };
  assert.throws(() => moveToTrash(source, dshHome, 'session-partial', io), (error) => error.code === 'EPARTIAL');
  const container = path.join(dshHome, 'storages', 'deleted-sessions');
  const copies = fs.readdirSync(container, { withFileTypes: true })
    .filter((stampDir) => stampDir.isDirectory())
    .flatMap((stampDir) => {
      const stampPath = path.join(container, stampDir.name);
      return fs.readdirSync(stampPath, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .flatMap((entry) => fs.readdirSync(path.join(stampPath, entry.name)));
    });
  assert.ok(copies.includes('a.zstd') && copies.includes('b.zstd'), 'trash copy must stay complete');
  fs.rmSync(dshHome, { recursive: true, force: true });
});

test('moveToTrash marks an unwritable recycle folder so the route can answer 500', () => {
  const dshHome = tempRoot('home6');
  const source = path.join(dshHome, 'session-ro');
  fs.mkdirSync(source, { recursive: true });
  const io = { ...fs, mkdirSync() { throw coded('EACCES'); } };
  assert.throws(() => moveToTrash(source, dshHome, 'session-ro', io), (error) => error.code === 'ETRASH');
  assert.equal(fs.existsSync(source), true);
  fs.rmSync(dshHome, { recursive: true, force: true });
});
