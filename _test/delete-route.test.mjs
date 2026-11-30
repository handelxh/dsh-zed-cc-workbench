// Route-level tests for POST /plugins/dsh-zed-cc-workbench/delete.
// They exercise the real handler from index.js against a fake Context, a fake
// web server and a throw-away DSH_HOME, so no live session is touched.
// Run: node --test _test/delete-route.test.mjs  (Node 24 for zstd helpers)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { EventEmitter } from 'node:events';

function makeHarness({ rejection, agents } = {}) {
  const warnings = [];
  const events = [];
  const harness = { route: null, ctx: null, warnings, events };
  harness.ctx = {
    logger: { warn(message) { warnings.push(String(message)); }, info() {} },
    emit(name, ...args) { events.push([name, ...args]); },
    get(name) {
      if (name === 'webServer' || name === 'httpServer') return { register: (route) => { harness.route = route; } };
      if (name === 'connection') return { requestRejection: () => rejection };
      if (name === 'agents') return agents || { get: () => undefined };
      return undefined;
    },
    on() { return () => {}; },
  };
  return harness;
}

function callRoute(route, payload) {
  const req = new EventEmitter();
  req.headers = { 'content-type': 'application/json' };
  req.method = 'POST';
  req.body = JSON.stringify(payload);
  const res = {
    statusCode: 0,
    payload: '',
    writeHead(code) { this.statusCode = code; },
    end(body) { this.payload = body || ''; },
  };
  return new Promise((resolve, reject) => {
    const originalEnd = res.end.bind(res);
    let finished = false;
    res.end = (body) => {
      if (finished) return;
      finished = true;
      originalEnd(body);
      let json = null;
      try { json = JSON.parse(res.payload); } catch {}
      resolve({ status: res.statusCode, body: json });
    };
    const promise = route.handler(req, res);
    setImmediate(() => {
      if (req.body) req.emit('data', Buffer.from(req.body));
      req.emit('end');
    });
    Promise.resolve(promise).catch(reject);
  });
}

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-del-home-'));
}

function withHome(home, run) {
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  return Promise.resolve()
    .then(() => run(home))
    .finally(() => {
      if (previous === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = previous;
      fs.rmSync(home, { recursive: true, force: true });
    });
}

function coded(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

// Node 22.13 has no zstd compressor; the digest test skips there instead of
// failing for an unrelated runtime reason.
const HAS_ZSTD = typeof zlib.zstdCompressSync === 'function';

/** Write a session log (zstd when the runtime can compress it). */
function writeSession(home, sessionId, text) {
  const dir = path.join(home, 'sessions', '--bucket--', sessionId);
  fs.mkdirSync(dir, { recursive: true });
  const event = { type: 'user/message', seq: 1, time: 1, data: { content: [{ type: 'text', text }] } };
  const line = `${JSON.stringify(event)}\n`;
  const frame = HAS_ZSTD ? zlib.zstdCompressSync(Buffer.from(line)) : Buffer.from(line);
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), frame);
  return dir;
}

const { installDeleteRoute } = await import('../index.js');

test('route rejects unauthenticated calls before touching the body', async () => {
  const harness = makeHarness({ rejection: 401 });
  installDeleteRoute(harness.ctx)();
  assert.equal(harness.route.kind, 'exact', 'DSH web routes must declare an exact kind');
  const result = await callRoute(harness.route, { kind: 'dsh', id: 'session-x' });
  assert.equal(result.status, 401);
});

test('route rejects traversal ids with 400', async () => {
  const harness = makeHarness({});
  installDeleteRoute(harness.ctx)();
  for (const id of ['../evil', 'a/b', '', 'x'.repeat(200)]) {
    const result = await callRoute(harness.route, { kind: 'dsh', id });
    assert.equal(result.status, 400, `id ${JSON.stringify(id)}`);
  }
});

test('route rejects unknown kinds with 400', async () => {
  const harness = makeHarness({});
  installDeleteRoute(harness.ctx)();
  const result = await callRoute(harness.route, { kind: 'other', id: 'session-x' });
  assert.equal(result.status, 400);
});

test('route validates the id before the running guard', async () => {
  const harness = makeHarness({ agents: { get: () => ({ status: 'running' }) } });
  installDeleteRoute(harness.ctx)();
  const result = await callRoute(harness.route, { kind: 'dsh', id: '../evil' });
  assert.equal(result.status, 400);
});

test('route refuses a running session with 409', async () => {
  const harness = makeHarness({ agents: { get: (id) => (id === 'session-running' ? { status: 'running' } : undefined) } });
  installDeleteRoute(harness.ctx)();
  const result = await callRoute(harness.route, { kind: 'dsh', id: 'session-running' });
  assert.equal(result.status, 409);
  assert.equal(result.body.code, 'running');
});

test('route returns 404 when the session storage is gone', async () => {
  await withHome(tempHome(), async (home) => {
    const harness = makeHarness({});
    installDeleteRoute(harness.ctx)();
    const result = await callRoute(harness.route, { kind: 'dsh', id: 'session-missing' });
    assert.equal(result.status, 404);
    assert.equal(result.body.code, 'missing');
  });
});

test('route moves an existing DSH session into the trash and drops it from the digest', { skip: !HAS_ZSTD ? 'this Node has no zstdCompressSync' : false }, async () => {
  await withHome(tempHome(), async (home) => {
    writeSession(home, 'session-del', 'alpha-unique');
    writeSession(home, 'session-keep', 'beta-keep');
    const harness = makeHarness({});
    installDeleteRoute(harness.ctx)();
    const result = await callRoute(harness.route, { kind: 'dsh', id: 'session-del' });
    assert.equal(result.status, 200);
    assert.equal(result.body.ok, true);
    assert.equal(fs.existsSync(path.join(home, 'sessions', '--bucket--', 'session-del')), false);
    assert.ok(result.body.trashedTo.startsWith(path.join(home, 'storages', 'deleted-sessions')));
    assert.equal(fs.existsSync(result.body.trashedTo), true);
    assert.equal(path.basename(result.body.trashedTo), 'session-del');

    const digestPath = path.join(home, 'storages', 'all-sessions-messages.json');
    assert.equal(fs.existsSync(digestPath), true, 'digest must be rewritten after the move');
    const digest = fs.readFileSync(digestPath, 'utf8');
    assert.equal(digest.includes('session-del'), false, 'deleted session must leave the digest');
    assert.equal(digest.includes('alpha-unique'), false, 'deleted text must leave the digest');
    assert.equal(digest.includes('session-keep'), true, 'remaining session must stay in the digest');
    assert.equal(harness.events.some(([name, id]) => name === 'api-session/removed' && id === 'session-del'), true,
      'the live catalog must be told the session disappeared');
  });
});

test('route returns 404 on a second delete of the same session', async () => {
  await withHome(tempHome(), async (home) => {
    writeSession(home, 'session-twice', 'text');
    const harness = makeHarness({});
    installDeleteRoute(harness.ctx)();
    const first = await callRoute(harness.route, { kind: 'dsh', id: 'session-twice' });
    assert.equal(first.status, 200);
    const second = await callRoute(harness.route, { kind: 'dsh', id: 'session-twice' });
    assert.equal(second.status, 404);
    assert.equal(second.body.code, 'missing');
  });
});

test('route answers 409 busy when the storage rename is locked', async () => {
  await withHome(tempHome(), async (home) => {
    const dir = writeSession(home, 'session-busy', 'text');
    const harness = makeHarness({});
    installDeleteRoute(harness.ctx, { moveToTrash() { throw coded('EBUSY'); } })();
    const result = await callRoute(harness.route, { kind: 'dsh', id: 'session-busy' });
    assert.equal(result.status, 409);
    assert.equal(result.body.code, 'busy');
    assert.equal(fs.existsSync(dir), true, 'source must survive a busy rename');
  });
});

test('route answers 500 when the recycle folder cannot be created', async () => {
  await withHome(tempHome(), async (home) => {
    const dir = writeSession(home, 'session-ro', 'text');
    const harness = makeHarness({});
    installDeleteRoute(harness.ctx, { moveToTrash() { throw coded('ETRASH'); } })();
    const result = await callRoute(harness.route, { kind: 'dsh', id: 'session-ro' });
    assert.equal(result.status, 500);
    assert.equal(fs.existsSync(dir), true);
  });
});

test('route still answers 200 when the digest rebuild fails after the move', async () => {
  await withHome(tempHome(), async (home) => {
    writeSession(home, 'session-warn', 'text');
    const harness = makeHarness({});
    installDeleteRoute(harness.ctx, { syncMessageDigest() { throw new Error('boom'); } })();
    const result = await callRoute(harness.route, { kind: 'dsh', id: 'session-warn' });
    assert.equal(result.status, 200);
    assert.equal(fs.existsSync(path.join(home, 'sessions', '--bucket--', 'session-warn')), false);
    assert.equal(harness.warnings.some((message) => /digest/i.test(message)), true, 'a digest failure must be logged as a warning only');
  });
});

test('route moves a Claude Code transcript into the trash and keeps its extension', async () => {
  await withHome(tempHome(), async (home) => {
    const id = '12afaa2f-6a76-4cfe-a44f-38e9f99ed742';
    const transcript = path.join(home, 'claude-projects', 'proj', `${id}.jsonl`);
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, '{}\n');
    const harness = makeHarness({});
    installDeleteRoute(harness.ctx, {
      findClaudeSessionFile: () => transcript,
      syncClaudeSessions: async () => false,
    })();
    const result = await callRoute(harness.route, { kind: 'cc', id });
    assert.equal(result.status, 200);
    assert.equal(fs.existsSync(transcript), false);
    assert.equal(path.basename(result.body.trashedTo), `${id}.jsonl`);
    assert.equal(fs.existsSync(result.body.trashedTo), true);
    assert.equal(harness.events.some(([name]) => name === 'api-session/removed'), false,
      'Claude Code sessions are not part of the DSH catalog');
  });
});

test('route fails closed when the agent registry is unavailable', async () => {
  const harness = makeHarness({});
  const original = harness.ctx.get;
  harness.ctx.get = (name) => (name === 'agents' ? undefined : original(name));
  installDeleteRoute(harness.ctx)();
  const result = await callRoute(harness.route, { kind: 'dsh', id: 'session-x' });
  assert.equal(result.status, 503);
  assert.equal(result.body.code, 'unavailable');
});

test('route blocks a session whose agent is not idle', async () => {
  const harness = makeHarness({ agents: { get: () => ({ status: 'starting' }) } });
  installDeleteRoute(harness.ctx)();
  const result = await callRoute(harness.route, { kind: 'dsh', id: 'session-starting' });
  assert.equal(result.status, 409);
  assert.equal(result.body.status, 'starting');
});

test('route rejects a batch id payload with 400', async () => {
  const harness = makeHarness({});
  installDeleteRoute(harness.ctx)();
  const result = await callRoute(harness.route, { kind: 'dsh', id: ['a', 'b'] });
  assert.equal(result.status, 400);
});

test('route answers 500 partial with the kept trash copy when the source removal fails', async () => {
  await withHome(tempHome(), async (home) => {
    const dir = writeSession(home, 'session-partial', 'text');
    const trashedTo = path.join(home, 'storages', 'deleted-sessions', 'stamp', 'session-partial');
    const harness = makeHarness({});
    installDeleteRoute(harness.ctx, {
      moveToTrash() {
        throw Object.assign(new Error('partial'), { code: 'EPARTIAL', trashedTo });
      },
    })();
    const result = await callRoute(harness.route, { kind: 'dsh', id: 'session-partial' });
    assert.equal(result.status, 500);
    assert.equal(result.body.code, 'partial');
    assert.equal(result.body.trashedTo, trashedTo);
    assert.equal(fs.existsSync(dir), true, 'source is left for manual recovery');
  });
});

test('route registration is owned by the plugin effect and disposes once', () => {
  let cleanedUp = 0;
  let disposed = 0;
  const ctx = {
    logger: { warn() {}, info() {} },
    effect: (run) => {
      const cleanup = run();
      return () => { cleanedUp += 1; cleanup?.(); };
    },
    on() { return () => {}; },
    get(name) {
      if (name === 'webServer' || name === 'httpServer') {
        return { register() { return () => { disposed += 1; }; } };
      }
      if (name === 'connection') return { requestRejection: () => undefined };
      if (name === 'agents') return { get: () => undefined };
      return undefined;
    },
  };
  const install = installDeleteRoute(ctx);
  assert.equal(typeof install.dispose, 'function');
  install.dispose();
  assert.equal(disposed, 1, 'the route disposer must be called when the plugin unloads');
  install.dispose();
  assert.equal(disposed, 1, 'dispose must be idempotent');
});

test('a duplicate route registration is logged instead of aborting activation', () => {
  const warnings = [];
  const ctx = {
    logger: { warn(message) { warnings.push(String(message)); }, info() {} },
    effect: (run) => run(),
    on() { return () => {}; },
    get(name) {
      if (name === 'webServer' || name === 'httpServer') {
        return {
          register() {
            const error = new Error('webserver: duplicate undefined route "/plugins/dsh-zed-cc-workbench/delete"');
            throw error;
          },
        };
      }
      if (name === 'connection') return { requestRejection: () => undefined };
      return undefined;
    },
  };
  assert.doesNotThrow(() => installDeleteRoute(ctx));
  assert.equal(warnings.some((message) => /duplicate|registration failed/i.test(message)), true);
});

test('route detaches a resident session through the store entry', async () => {
  await withHome(tempHome(), async (home) => {
    writeSession(home, 'session-resident', 'text');
    let detached = 0;
    const entries = new Map([['session-resident', { detach() { detached += 1; } }]]);
    const harness = makeHarness({ agents: { get: () => ({ status: 'idle' }) } });
    const original = harness.ctx.get;
    harness.ctx.get = (name) => {
      if (name === 'sessions') return { store: entries };
      return original(name);
    };
    installDeleteRoute(harness.ctx)();
    const result = await callRoute(harness.route, { kind: 'dsh', id: 'session-resident' });
    assert.equal(result.status, 200);
    assert.equal(detached, 1, 'the resident session entry must be detached once');
    assert.equal(harness.events.some(([name, id]) => name === 'api-session/removed' && id === 'session-resident'), true);
  });
});

test('route tolerates a session store without internals', async () => {
  await withHome(tempHome(), async (home) => {
    writeSession(home, 'session-cold', 'text');
    const harness = makeHarness({});
    const original = harness.ctx.get;
    harness.ctx.get = (name) => (name === 'sessions' ? { get: () => undefined } : original(name));
    installDeleteRoute(harness.ctx)();
    const result = await callRoute(harness.route, { kind: 'dsh', id: 'session-cold' });
    assert.equal(result.status, 200);
  });
});

test('route does not register twice on repeated service events', async () => {
  const harness = makeHarness({});
  let registrations = 0;
  const server = { register: () => { registrations += 1; } };
  harness.ctx.get = (name) => {
    if (name === 'webServer' || name === 'httpServer') return server;
    if (name === 'connection') return { requestRejection: () => undefined };
    return undefined;
  };
  const retry = installDeleteRoute(harness.ctx);
  retry();
  retry();
  assert.equal(registrations, 1);
});
