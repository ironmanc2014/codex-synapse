import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const LOOPBACK = '127.0.0.1';
const DEFAULT_PORT = 4317;
const MAX_BODY_BYTES = 128 * 1024;
const HTML = 'text/html; charset=utf-8';
const JAVASCRIPT = 'text/javascript; charset=utf-8';
const ASSETS = new Map([
  ['/', ['index.html', HTML]],
  ['/index.html', ['index.html', HTML]],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', JAVASCRIPT]],
  ['/demo.js', ['demo.js', JAVASCRIPT]],
  ['/graph.js', ['graph.js', JAVASCRIPT]],
  ['/mcp-transport.js', ['mcp-transport.js', JAVASCRIPT]],
]);

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function reply(response, status, contentType, body, method) {
  response.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
  });
  response.end(method === 'HEAD' ? undefined : body);
}

function json(response, status, data, method) {
  reply(response, status, 'application/json; charset=utf-8', JSON.stringify(data), method);
}

function requireMethod(request, response, allowed) {
  if (allowed.includes(request.method)) return;
  response.setHeader('Allow', allowed.join(', '));
  throw httpError(405, '此地址不支持该请求方法。');
}

function requestOrigin(request) {
  const host = request.headers.host;
  const localPort = request.socket.localPort;
  const authority = localPort === 80 ? '' : `:${localPort}`;
  if (host !== `${LOOPBACK}${authority}` && host !== `localhost${authority}`) {
    throw httpError(403, '请从本机地址打开 Codex Synapse。');
  }
  return `http://${host}`;
}

function authorizeApi(request, origin, mutation = false) {
  const { origin: suppliedOrigin, 'sec-fetch-site': fetchSite } = request.headers;
  if (
    (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') ||
    (suppliedOrigin && suppliedOrigin !== origin) ||
    (mutation && suppliedOrigin !== origin)
  ) {
    throw httpError(403, '请在 Codex Synapse 页面内发起此操作。');
  }
}

async function readJson(request) {
  const contentType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw httpError(415, '请使用 application/json 请求。');
  }
  if (Number(request.headers['content-length']) > MAX_BODY_BYTES) {
    throw httpError(413, '请求内容过长。');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) throw httpError(413, '请求内容过长。');
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw httpError(400, 'JSON 格式无效。');
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw httpError(400, '请求内容必须是 JSON 对象。');
  }
  return data;
}

function requiredString(value, maxLength, message) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw httpError(400, message);
  }
  return value.trim();
}

function threadId(segment) {
  try {
    const id = decodeURIComponent(segment);
    if (/^[A-Za-z0-9_-]{1,128}$/.test(id)) return id;
  } catch {
    // An invalid path escape is also an invalid thread ID.
  }
  throw httpError(400, '会话 ID 无效。');
}

export function createSynapseServer({ mode, adapter }) {
  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const method = request.method;
    try {
      const origin = requestOrigin(request);
      const url = new URL(request.url, origin);
      const asset = ASSETS.get(url.pathname);

      if (asset) {
        requireMethod(request, response, ['GET', 'HEAD']);
        const [filename, type] = asset;
        const body = await readFile(new URL(`./public/${filename}`, import.meta.url));
        reply(response, 200, type, body, method);
        return;
      }

      if (!url.pathname.startsWith('/api/')) throw httpError(404, '页面不存在。');
      authorizeApi(request, origin);

      if (url.pathname === '/api/status') {
        requireMethod(request, response, ['GET']);
        json(response, 200, { mode });
        return;
      }

      if (mode !== 'live') throw httpError(503, '演示模式使用页面内的示例会话。');
      if (url.pathname === '/api/threads') {
        requireMethod(request, response, ['GET']);
        const cursor = url.searchParams.get('cursor') || undefined;
        const { data: threads, nextCursor } = await adapter.listThreads({ cursor });
        json(response, 200, { threads, nextCursor: nextCursor ?? null });
        return;
      }

      const route = url.pathname.match(/^\/api\/threads\/([^/]+)(?:\/(fork))?$/);
      if (!route) throw httpError(404, '接口不存在。');
      const id = threadId(route[1]);
      const action = route[2];
      if (!action) {
        requireMethod(request, response, ['GET']);
        json(response, 200, await adapter.readThread(id));
        return;
      }

      requireMethod(request, response, ['POST']);
      authorizeApi(request, origin, true);
      const body = await readJson(request);
      const turnId = requiredString(body.turnId, 128, '请选择要分支的轮次。');
      json(response, 200, await adapter.forkThread(id, turnId));
    } catch (error) {
      const isKnown = Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode <= 599;
      if (!isKnown) console.error(error);
      if (!request.complete) request.resume();
      if (!response.destroyed) {
        const message = isKnown ? error.message : 'Codex Synapse 遇到内部错误。';
        json(response, isKnown ? error.statusCode : 500, { error: message }, method);
      }
    }
  });
  server.once('close', async () => {
    try {
      await adapter?.close?.();
    } catch (error) {
      console.error(error);
    }
  });
  return server;
}

async function main() {
  const { values } = parseArgs({
    options: {
      demo: { type: 'boolean' },
      port: { type: 'string', default: String(DEFAULT_PORT) },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log('Usage: node server.mjs [--demo] [--port 4317]');
    return;
  }
  const port = Number(values.port);
  if (!/^\d+$/.test(values.port) || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('--port 必须是 1 到 65535 之间的整数。');
  }

  const mode = values.demo ? 'demo' : 'live';
  let adapter;
  if (mode === 'live') {
    const { createCodexAdapter } = await import('./codex.mjs');
    adapter = createCodexAdapter();
  }

  const server = createSynapseServer({ mode, adapter });
  try {
    server.listen(port, LOOPBACK);
    await once(server, 'listening');
  } catch (error) {
    await adapter?.close?.();
    throw error;
  }

  console.log(`Codex Synapse 已启动 http://${LOOPBACK}:${port}${mode === 'demo' ? '（演示模式）' : ''}`);
  process.once('SIGINT', () => server.close());
  process.once('SIGTERM', () => server.close());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
