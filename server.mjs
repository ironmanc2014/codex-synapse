import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { projectThreadForMap, projectThreadForSearch } from './thread-preview.mjs';

const LOOPBACK = '127.0.0.1';
const DEFAULT_PORT = 4317;
const MAX_BODY_BYTES = 128 * 1024;
const MAP_CURSOR_PATTERN = /^[A-Za-z0-9_-]{1,4096}$/;
const HTML = 'text/html; charset=utf-8';
const JAVASCRIPT = 'text/javascript; charset=utf-8';
const ASSETS = new Map([
  ['/', ['index.html', HTML]],
  ['/index.html', ['index.html', HTML]],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', JAVASCRIPT]],
  ['/demo.js', ['demo.js', JAVASCRIPT]],
  ['/graph.js', ['graph.js', JAVASCRIPT]],
  ['/turn-search-index.js', ['turn-search-index.js', JAVASCRIPT]],
  ['/turn-search.js', ['turn-search.js', JAVASCRIPT]],
  ['/rich-text.js', ['rich-text.js', JAVASCRIPT]],
  ['/workspace-state.js', ['workspace-state.js', JAVASCRIPT]],
  ['/preferences.js', ['preferences.js', JAVASCRIPT]],
  ['/follow-up.js', ['follow-up.js', JAVASCRIPT]],
  ['/branch-compare.js', ['branch-compare.js', JAVASCRIPT]],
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

function identifier(value, name) {
  if (typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)) return value;
  throw httpError(400, name + '无效。');
}

function threadId(segment) {
  let value;
  try {
    value = decodeURIComponent(segment);
  } catch {
    throw httpError(400, '会话 ID 无效。');
  }
  return identifier(value, '会话 ID');
}

function normalizeBasePath(basePath) {
  if (basePath === '/') return '';
  if (
    typeof basePath !== 'string' ||
    basePath !== basePath.trim() ||
    !/^(?:\/[A-Za-z0-9._~-]+)+\/?$/.test(basePath) ||
    basePath.split('/').some(segment => segment === '.' || segment === '..')
  ) {
    throw new Error('--base-path 必须是 / 或 /synapse 这样的绝对路径。');
  }
  return basePath.replace(/\/$/, '');
}

export function createSynapseServer({ mode, adapter, basePath = '/' }) {
  const prefix = normalizeBasePath(basePath);
  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const method = request.method;
    try {
      const origin = requestOrigin(request);
      const url = new URL(request.url, origin);
      if (prefix && url.pathname === prefix) {
        requireMethod(request, response, ['GET', 'HEAD']);
        response.writeHead(308, { Location: prefix + '/' + url.search });
        response.end();
        return;
      }
      if (!url.pathname.startsWith(prefix + '/')) throw httpError(404, '页面不存在。');
      const pathname = url.pathname.slice(prefix.length);
      const asset = ASSETS.get(pathname);

      if (asset) {
        requireMethod(request, response, ['GET', 'HEAD']);
        const [filename, type] = asset;
        const body = await readFile(new URL(`./public/${filename}`, import.meta.url));
        reply(response, 200, type, body, method);
        return;
      }

      if (!pathname.startsWith('/api/')) throw httpError(404, '页面不存在。');
      authorizeApi(request, origin);

      if (pathname === '/api/status') {
        requireMethod(request, response, ['GET']);
        json(response, 200, { mode });
        return;
      }

      if (mode !== 'live') throw httpError(503, '演示模式使用页面内的示例会话。');
      if (pathname === '/api/threads') {
        requireMethod(request, response, ['GET']);
        const cursor = url.searchParams.get('cursor') || undefined;
        const archived = url.searchParams.get('archived');
        if (cursor?.length > 4096) throw httpError(400, '会话分页参数无效。');
        if (archived !== null && archived !== 'true' && archived !== 'false') {
          throw httpError(400, '归档筛选参数无效。');
        }
        const { data: threads, nextCursor } = await adapter.listThreads({ cursor, archived: archived === 'true' });
        json(response, 200, { threads, nextCursor: nextCursor ?? null });
        return;
      }

      const route = pathname.match(/^\/api\/threads\/([^/]+)(?:\/(fork|archive|unarchive))?$/);
      if (!route) throw httpError(404, '接口不存在。');
      const id = threadId(route[1]);
      const action = route[2];
      if (!action) {
        requireMethod(request, response, ['GET']);
        const view = url.searchParams.get('view');
        if (view !== null && view !== 'map' && view !== 'search' && view !== 'turn') throw httpError(400, '会话视图参数无效。');
        const cursor = url.searchParams.get('cursor');
        if (cursor !== null && (view !== 'map' || !MAP_CURSOR_PATTERN.test(cursor) || url.searchParams.getAll('cursor').length !== 1)) {
          throw httpError(400, '地图游标无效。');
        }
        const requestedTurn = url.searchParams.get('turnId');
        if (requestedTurn !== null && (view !== 'turn' || url.searchParams.getAll('turnId').length !== 1)) {
          throw httpError(400, '会话轮次参数无效。');
        }
        if (view === 'turn') {
          const turnId = identifier(requestedTurn, '会话轮次 ID');
          if (typeof adapter.readThreadTurn === 'function') {
            json(response, 200, await adapter.readThreadTurn(id, turnId));
          } else {
            const { thread } = await adapter.readThread(id);
            const turn = thread.turns?.find(item => item.id === turnId);
            if (!turn) throw httpError(404, '所选回合已更新，请刷新地图。');
            json(response, 200, { turn });
          }
          return;
        }
        if (view === 'map' && typeof adapter.readThreadMap === 'function') {
          json(response, 200, await adapter.readThreadMap(id, {cursor: cursor ?? undefined}));
          return;
        }
        const result = await adapter.readThread(id);
        if (view === 'map') json(response, 200, { ...projectThreadForMap(result), cursor: null, mode: 'replace' });
        else if (view === 'search') json(response, 200, projectThreadForSearch(result));
        else json(response, 200, result);
        return;
      }

      requireMethod(request, response, ['POST']);
      authorizeApi(request, origin, true);
      const body = await readJson(request);
      if (action === 'fork') {
        json(response, 200, await adapter.forkThread(id, identifier(body.turnId, '分支轮次 ID')));
        return;
      }
      if (Object.keys(body).length) throw httpError(400, '归档请求不需要额外参数。');
      if (action === 'archive') await adapter.archiveThread(id);
      else await adapter.unarchiveThread(id);
      json(response, 200, {});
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
      'base-path': { type: 'string', default: '/' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log('Usage: node server.mjs [--demo] [--port 4317] [--base-path /synapse]');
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

  const basePath = values['base-path'];
  const server = createSynapseServer({ mode, adapter, basePath });
  try {
    server.listen(port, LOOPBACK);
    await once(server, 'listening');
  } catch (error) {
    await adapter?.close?.();
    throw error;
  }

  const entryPath = basePath.endsWith('/') ? basePath : basePath + '/';
  console.log(`Codex Synapse 已启动 http://${LOOPBACK}:${port}${entryPath}${mode === 'demo' ? '（演示模式）' : ''}`);
  process.once('SIGINT', () => server.close());
  process.once('SIGTERM', () => server.close());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
