import { isAbsolute, extname } from 'node:path';

export const inject = ['webServer', 'fs', 'sandboxPolicy', 'sessions', 'sessionQuery', 'workingDirectory'];
const route = __EDITOR_ROUTE__;
const maxFile = 4 * 1024 * 1024;
const maxBody = maxFile * 6 + 32 * 1024;
const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const writable = (mode) => mode === 'workspace-write' || mode === 'danger-full-access';

class Failure extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}
function fail(code, status) { throw new Failure(code, status); }

async function policyOf(ctx, sessionId, signal) {
  const live = ctx.sessions.get(sessionId);
  if (live) return ctx.sandboxPolicy.resolve({ session: live });
  // Archived/stored conversations need the exact read-side policy, not an Agent
  // startup or a guess from the deployment default alone.
  let view;
  try {
    view = await ctx.sessionQuery.observeSession(sessionId, { signal, projectionMode: 'none' });
    const attached = ctx.sessions.get(sessionId);
    if (attached) return ctx.sandboxPolicy.resolve({ session: attached });
    const mode = view.data.getState('sandboxMode');
    const directory = view.data.getState('workingDirectory');
    if (!mode || mode.meta.error || !directory || directory.meta.error) fail('session', 409);
    const effective = mode.value ?? ctx.sandboxPolicy.defaultMode;
    const workspaceRoot = directory.value ?? ctx.workingDirectory.defaultDirectory;
    if (!writable(effective) && effective !== 'read-only') fail('session', 409);
    return { mode: effective, workspaceRoot, sessionId };
  } catch (error) {
    if (signal.aborted) throw error;
    fail('session', 409);
  } finally {
    view?.[Symbol.dispose]();
  }
}

function plainPath(path) {
  if (typeof path !== 'string' || !path || path.length > 8192 || path.includes('\0') || !isAbsolute(path)) return false;
  if (process.platform !== 'win32') return true;
  // Don't accept device paths, drive-relative paths, or alternate streams.
  const p = path.replaceAll('\\', '/');
  return !/^\/\/[?.]\//.test(p) && (/^[a-z]:\//i.test(p) || /^\/\/[^/]+\/[^/]+\//.test(p))
    && !p.replace(/^[a-z]:/i, '').includes(':');
}

async function resolveFile(ctx, sessionId, path, signal) {
  const policy = await policyOf(ctx, sessionId, signal);
  if (!plainPath(policy.workspaceRoot)) fail('session', 409);
  const root = await ctx.fs.resolve(policy.workspaceRoot, { signal });
  const target = await ctx.fs.resolve(path, { signal });
  if (!ctx.fs.contains(root, target)) fail('outside', 403);
  return { policy, target };
}

async function readSnapshot(fs, target, signal, saving = false) {
  const before = await fs.stat(target, signal);
  if (before?.type !== 'file') fail(saving ? 'conflict' : 'missing', saving ? 409 : 404);
  let bytes;
  try {
    bytes = await fs.readBytes(target, signal, maxFile);
  } catch (error) {
    if (saving && ['FS_NOT_FOUND', 'FS_NOT_REGULAR_FILE', 'FS_TOO_LARGE'].includes(error?.code)) fail('conflict', 409);
    throw error;
  }
  const after = await fs.stat(target, signal);
  if (after?.type !== 'file' || after.version !== before.version) fail('conflict', 409);
  let raw;
  try { raw = decode.decode(bytes); } catch { fail('encoding', 422); }
  if (raw.includes('\0')) fail('encoding', 422);
  const bom = raw.startsWith('\uFEFF');
  const source = bom ? raw.slice(1) : raw;
  let ending = '';
  let mixed = false;
  for (const [match] of source.matchAll(/\r\n|\r|\n/g)) {
    if (!ending) ending = match;
    else if (match !== ending) { mixed = true; break; }
  }
  return { version: before.version, text: source.replace(/\r\n|\r/g, '\n'), ending: ending || '\n', mixed, bom };
}

export async function fileOperation(ctx, input, signal) {
  const { action, sessionId, path, version, text } = input ?? {};
  if (!['read', 'save'].includes(action) || typeof sessionId !== 'string' || !/^[\w-]{1,160}$/.test(sessionId) || !plainPath(path)) fail('invalid', 400);
  const { target, policy } = await resolveFile(ctx, sessionId, path, signal);
  const json = [path, ctx.fs.processPath(target)].some((name) => extname(name).toLowerCase() === '.json');
  if (action === 'read') {
    const snapshot = await readSnapshot(ctx.fs, target, signal);
    return { text: snapshot.text, version: snapshot.version, mixed: snapshot.mixed, json, writable: writable(policy.mode) };
  }
  if (!writable(policy.mode)) fail('readonly', 403);
  if (typeof version !== 'string' || !version || version.length > 4096 || typeof text !== 'string' || !text.isWellFormed() || text.includes('\0') || text.includes('\r')) fail('invalid', 400);
  if (Buffer.byteLength(text) > maxFile) fail('size', 413);
  if (json) { try { JSON.parse(text); } catch { fail('json', 422); } }
  const info = await ctx.fs.stat(target, signal);
  if (info?.type !== 'file' || info.version !== version) fail('conflict', 409);
  const snapshot = await readSnapshot(ctx.fs, target, signal, true);
  if (snapshot.version !== version) fail('conflict', 409);
  const data = Buffer.from((snapshot.bom ? '\uFEFF' : '') + text.replaceAll('\n', snapshot.ending), 'utf8');
  if (data.length > maxFile) fail('size', 413);
  // Check the current policy and identity again immediately before delegating
  // to DSH's sandboxed guarded write. Never fall back to an unguarded write.
  const latest = await resolveFile(ctx, sessionId, path, signal);
  if (!writable(latest.policy.mode)) fail('readonly', 403);
  if (latest.target.targetKey !== target.targetKey) fail('conflict', 409);
  const out = await ctx.fs.writeBytes(latest.target, data, { kind: 'replaceIfVersion', version }, signal, latest.policy);
  return { version: out.version };
}

function send(res, status, body) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

async function readBody(req, signal) {
  const chunks = [];
  let length = 0;
  // Leave the socket open long enough to deliver a clear refusal.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    signal.throwIfAborted();
    length += chunk.length;
    if (length > maxBody) {
      req.resume();
      fail('size', 413);
    }
    chunks.push(chunk);
  }
  try { return JSON.parse(decode.decode(Buffer.concat(chunks, length))); }
  catch { fail('invalid', 400); }
}

function responseFor(error) {
  if (error instanceof Failure) return [error.status, error.code];
  switch (error?.code) {
    case 'FS_STALE_VERSION': return [409, 'conflict'];
    case 'FS_SANDBOX_DENIED': case 'FS_PERMISSION_DENIED': return [403, 'permission'];
    case 'FS_NOT_FOUND': case 'FS_NOT_REGULAR_FILE': return [404, 'missing'];
    case 'FS_TOO_LARGE': return [413, 'size'];
    case 'FS_NOT_TEXT': return [422, 'encoding'];
    default: return [500, 'failed'];
  }
}

export function apply(ctx) {
  ctx.effect(() => {
    const lifetime = new AbortController();
    const dispose = ctx.webServer.register({
      kind: 'exact', path: route, auth: 'required',
      async handler(req, res, peer) {
        if (peer?.principal.kind !== 'owner') return send(res, 403, { code: 'permission' });
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          return send(res, 405, { code: 'invalid' });
        }
        if (req.headers['x-dsh-file-editor'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site' ||
            req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
          return send(res, 403, { code: 'permission' });
        }
        req.setTimeout?.(30_000, () => req.destroy());
        const disconnect = new AbortController();
        const close = () => disconnect.abort();
        res.once('close', close);
        const signal = AbortSignal.any([lifetime.signal, peer.signal, disconnect.signal, AbortSignal.timeout(30_000)]);
        try {
          const input = await readBody(req, signal);
          const result = await fileOperation(ctx, input, signal);
          send(res, 200, { ok: true, ...result });
        } catch (error) {
          const [status, code] = responseFor(error);
          send(res, status, { code });
        } finally {
          res.off('close', close);
        }
      },
    });
    return () => { lifetime.abort(); dispose(); };
  });
}
