import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { resolve, relative, isAbsolute } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { apply, fileOperation } from './index.js';

const original = Buffer.from(JSON.stringify({ activities: [
  { id: 'example', title: '示例标题', summary: '示例副标题', content: '第一行\n第二行' },
] }, null, 2) + '\n');
const signal = new AbortController().signal;
const root = resolve('fixture-workspace');
const path = resolve(root, 'example.json');
const input = { action: 'read', sessionId: 'example-session', path };

function mock(initial = original, fixturePath = path) {
  let bytes = Buffer.from(initial);
  let version = 1;
  let mode = 'workspace-write';
  let writes = 0;
  let present = true;
  let race = false;
  let detached = false;
  const coldValues = { sandboxMode: null, workingDirectory: root };
  return {
    ctx: {
      sessions: { get: () => detached ? undefined : { id: input.sessionId } },
      sandboxPolicy: { defaultMode: 'workspace-write', resolve: () => ({ mode, workspaceRoot: root }) },
      workingDirectory: { defaultDirectory: root },
      sessionQuery: { observeSession: async () => ({
        [Symbol.dispose]() {},
        data: { getState: (key) => ({ value: coldValues[key], meta: { error: false } }) },
      }) },
      fs: {
        resolve: async (target) => ({ targetKey: target, displayPath: target }),
        processPath: (target) => target.displayPath,
        contains: (parent, target) => {
          const delta = relative(parent.targetKey, target.targetKey);
          return !delta.startsWith('..') && !isAbsolute(delta);
        },
        stat: async ({ targetKey }) => targetKey === fixturePath && present ? { type: 'file', version: `v${version}` } : undefined,
        readBytes: async () => bytes,
        writeBytes: async (target, data, expected, writeSignal, policy) => {
          assert.equal(target.targetKey, fixturePath);
          assert.equal(policy.mode, 'workspace-write');
          assert.equal(policy.workspaceRoot, root);
          assert.equal(expected.kind, 'replaceIfVersion');
          assert.equal(writeSignal.aborted, false);
          if (race) version++;
          if (!present || expected.version !== `v${version}`) throw Object.assign(new Error(), { code: 'FS_STALE_VERSION' });
          bytes = data;
          writes++;
          return { version: `v${++version}` };
        },
      },
    },
    bytes: () => bytes,
    writes: () => writes,
    setMode: (value) => { mode = value; },
    race: () => { race = true; },
    change: () => { version++; },
    remove: () => { present = false; },
    detach: (value) => { detached = true; coldValues.sandboxMode = value; },
  };
}

const read = ({ ctx }) => fileOperation(ctx, input, signal);
const save = ({ ctx }, version, text) => fileOperation(ctx, { ...input, action: 'save', version, text }, signal);

test('reading does not mutate the fixture; a valid JSON edit saves', async () => {
  const state = mock();
  const result = await read(state);
  assert.equal(result.json, true);
  assert.equal(result.writable, true);
  const parsed = JSON.parse(result.text);
  assert.ok(parsed.activities.length > 0);
  assert.equal(state.writes(), 0);
  parsed.activities[0].title += '（仅测试）';
  const edited = JSON.stringify(parsed, null, 2) + '\n';
  assert.notEqual((await save(state, result.version, edited)).version, result.version);
  assert.equal(JSON.parse(state.bytes().toString()).activities[0].title, parsed.activities[0].title);
  assert.equal(state.writes(), 1);
});

test('Markdown source can be edited, saved and reopened without JSON validation', async () => {
  for (const filename of ['说明.md', 'notes.MARKDOWN']) {
    const markdownPath = resolve(root, filename);
    const file = { ...input, path: markdownPath };
    const source = '# 标题\n\n- [ ] 项目\n\n```json\n{"incomplete":\n```\n';
    const rawBytes = (text) => Buffer.from('\uFEFF' + text.replaceAll('\n', '\r\n'));
    const state = mock(rawBytes(source), markdownPath);
    const opened = await fileOperation(state.ctx, file, signal);
    assert.equal(opened.json, false);
    assert.equal(opened.text, source);
    assert.equal(opened.writable, true);
    assert.equal(state.writes(), 0);
    const text = opened.text.replace('[ ]', '[x]');
    const saved = await fileOperation(state.ctx, { ...file, action: 'save', version: opened.version, text }, signal);
    assert.notEqual(saved.version, opened.version);
    assert.deepEqual(state.bytes(), rawBytes(text));
    assert.equal((await fileOperation(state.ctx, file, signal)).text, text);
  }
});

test('the Markdown file menu opens the same editor and does not act on a switched session', () => {
  let contribution;
  let plugin;
  let mounted = 'current';
  const opens = [];
  const source = readFileSync(new URL('./client.js', import.meta.url), 'utf8');
  runInNewContext(source, { window: { __ModuleLoader__: { load({ factory }) { plugin = factory(() => ({})); } } } });
  const disposers = [];
  const contextMenus = { register(value) { contribution = value; return () => { contribution = undefined; }; } };
  const effect = (install) => disposers.push(install());
  plugin.apply({
    effect,
    inject(deps, apply) { assert.equal(deps.join(','), 'contextMenus'); apply({ effect, contextMenus }); },
    locale: { register: () => () => {}, bind: () => (key) => key },
    slots: { inject: () => () => {} },
    sidebarRightTabs: { register: () => () => {} },
    sidebarRight: {
      mounted: { getSnapshot: () => mounted }, openContent: (...args) => opens.push(args),
      openTabs: { getSnapshot: () => [] },
    },
  });
  assert.equal(contribution.target, 'file');
  const file = { path: 'C:\\workspace\\README.MD', sessionId: mounted };
  for (const path of ['relative.md', 'C:relative.md', '/workspace/notes.txt']) {
    assert.equal(contribution.resolve({ ...file, path }).length, 0);
  }
  const [action] = contribution.resolve(file);
  assert.equal(action.label, 'editMarkdown');
  action.run();
  assert.equal(opens.length, 1);
  assert.equal(opens[0][0], 'dsh-builtin-file-editor:editor');
  assert.equal(opens[0][1].path, 'C:/workspace/README.MD');
  assert.equal(opens[0][2].key, 'C:/workspace/README.MD');
  assert.equal(opens[0][2].destination, 'sidebar');
  contribution.resolve({ ...file, path: 'C:/workspace/README.MD' })[0].run();
  assert.deepEqual(opens[0], opens[1]);
  mounted = 'different';
  assert.equal(contribution.resolve(file).length, 0);
  assert.throws(() => action.run(), /session is no longer open/);
  assert.equal(opens.length, 2);
  for (const dispose of disposers.reverse()) dispose();
  assert.equal(contribution, undefined);
});

test('invalid JSON, stale revisions, removed files, and last-moment conflicts do not publish', async () => {
  const state = mock();
  const result = await read(state);
  await assert.rejects(save(state, result.version, '{oops'), { code: 'json' });
  state.change();
  await assert.rejects(save(state, result.version, '{}'), { code: 'conflict' });
  const current = await read(state);
  state.race();
  await assert.rejects(save(state, current.version, '{}'), { code: 'FS_STALE_VERSION' });
  state.remove();
  await assert.rejects(save(state, current.version, '{}'), { code: 'conflict' });
  assert.equal(state.writes(), 0);
});

test('write permission is checked for current live and stored sessions; outside paths are rejected', async () => {
  const state = mock();
  const opened = await read(state);
  state.setMode('read-only');
  assert.equal((await read(state)).writable, false);
  await assert.rejects(save(state, opened.version, '{}'), { code: 'readonly' });
  state.detach('read-only');
  await assert.rejects(save(state, opened.version, '{}'), { code: 'readonly' });
  await assert.rejects(fileOperation(state.ctx, { ...input, path: resolve(root, '..', 'other.json') }, signal), { code: 'outside' });
  assert.equal(state.writes(), 0);
});

test('preserves UTF-8 BOM and CRLF; rejects binary and invalid UTF-8', async () => {
  const state = mock(Buffer.from('\uFEFF{\r\n  "x": 1\r\n}\r\n'));
  const opened = await read(state);
  await save(state, opened.version, opened.text.replace('1', '2'));
  assert.deepEqual(state.bytes(), Buffer.from('\uFEFF{\r\n  "x": 2\r\n}\r\n'));
  await assert.rejects(read(mock(Buffer.from([0]))), { code: 'encoding' });
  await assert.rejects(read(mock(Buffer.from([0xff]))), { code: 'encoding' });
});

test('route narrows to owner, POST and same-origin JSON, maps conflict, and unregisters on unload', async () => {
  let route;
  let unload;
  const state = mock();
  apply({ ...state.ctx, effect: (install) => { unload = install(); }, webServer: {
    register: (value) => { route = value; return () => { route = undefined; }; },
  } });
  assert.equal(route.kind, 'exact');
  assert.equal(route.auth, 'required');
  const call = async (role, payload, headers = {}, method = 'POST') => {
    const pieces = [];
    const res = new Writable({ write(chunk, _, cb) { pieces.push(chunk); cb(); } });
    res.writeHead = (status) => { res.statusCode = status; };
    res.setHeader = () => {};
    const req = Readable.from([Buffer.from(JSON.stringify(payload))]);
    req.headers = { 'content-type': 'application/json', 'x-dsh-file-editor': '1', ...headers };
    req.method = method;
    await route.handler(req, res, { principal: { kind: role }, signal });
    return [res.statusCode, JSON.parse(Buffer.concat(pieces))];
  };
  assert.equal((await call('guest', input))[0], 403);
  assert.equal((await call('owner', input, { 'sec-fetch-site': 'cross-site' }))[0], 403);
  assert.equal((await call('owner', input, {}, 'GET'))[0], 405);
  const [status, current] = await call('owner', input);
  assert.equal(status, 200);
  state.race();
  assert.deepEqual(await call('owner', { ...input, action: 'save', text: '{}', version: current.version }), [409, { code: 'conflict' }]);
  unload();
  assert.equal(route, undefined);
});
