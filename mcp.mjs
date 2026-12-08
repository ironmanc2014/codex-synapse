import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { createCodexAdapter } from './codex.mjs';
import { projectThreadForSearch } from './thread-preview.mjs';

const resourceUri = 'ui://codex-synapse/map';
const threadResourceUri = 'ui://codex-synapse/thread-map';
const mimeType = 'text/html;profile=mcp-app';
const resources = [resourceUri, threadResourceUri].map(uri => ({ uri, name: '会话地图', mimeType }));
const serverInfo = { name: 'codex-synapse', title: '会话地图', version: '0.8.3' };
const extension = 'io.modelcontextprotocol/ui';
const protocolVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const capabilities = { tools: {}, resources: {}, extensions: { [extension]: {} } };
const adapter = createCodexAdapter();
const objectSchema = { type: 'object', properties: {}, additionalProperties: false };
const identifierSchema = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' };
const mapCursorPattern = /^[A-Za-z0-9_-]{1,4096}$/;
const threadSchema = {
  ...objectSchema, properties: { threadId: identifierSchema }, required: ['threadId'],
};

const tools = [
  {
    name: 'synapse_open', title: '会话地图', description: '打开 Codex Synapse 会话地图。',
    inputSchema: objectSchema, annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: {
      ui: { resourceUri, visibility: ['app'] },
      'openai/ui': { entrypoints: [{ type: 'global' }] },
    },
  },
  {
    name: 'synapse_open_thread', title: '会话地图', description: '在当前 Codex 会话中打开会话地图。',
    inputSchema: objectSchema, annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: {
      ui: { resourceUri: threadResourceUri, visibility: ['app'] },
      'openai/ui': { entrypoints: [{ type: 'thread' }] },
    },
  },
  {
    name: 'synapse_list_threads', title: '列出会话', description: '获取本机 Codex 会话目录。',
    inputSchema: {
      ...objectSchema,
      properties: { cursor: { type: 'string', maxLength: 4096 }, archived: { type: 'boolean' } },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'synapse_read_thread', title: '读取回合', description: '按 ID 获取本机会话的历史回合。',
    inputSchema: {
      ...threadSchema,
      properties: {
        ...threadSchema.properties,
        view: { type: 'string', enum: ['map', 'search', 'turn'] },
        cursor: { type: 'string', pattern: mapCursorPattern.source },
        turnId: identifierSchema,
      },
      dependentSchemas: {
        cursor: { properties: { view: { const: 'map' } }, required: ['view'] },
        turnId: { properties: { view: { const: 'turn' } }, required: ['view'] },
      },
      if: { properties: { view: { const: 'turn' } }, required: ['view'] },
      then: { required: ['turnId'] },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'synapse_fork_thread', title: '从历史回合分支', description: '从指定回合创建原生 Codex 分支。',
    inputSchema: {
      ...objectSchema, properties: { threadId: identifierSchema, turnId: identifierSchema },
      required: ['threadId', 'turnId'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'synapse_archive_thread', title: '归档会话', description: '归档本机 Codex 会话。',
    inputSchema: threadSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'synapse_unarchive_thread', title: '恢复归档会话', description: '将本机 Codex 会话移出归档。',
    inputSchema: threadSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ['app'] } },
  },
];

async function renderResource(uri) {
  const files = [
    'index.html', 'styles.css', 'graph.js', 'turn-search-index.js', 'turn-search.js', 'demo.js', 'rich-text.js', 'workspace-state.js',
    'mcp-transport.js', 'preferences.js', 'follow-up.js', 'branch-compare.js', 'app.js',
  ];
  const [html, styles, ...scripts] = await Promise.all(files.map(file => readFile(new URL(`./public/${file}`, import.meta.url), 'utf8')));
  const styleTag = /<link rel="stylesheet" href="\.\/styles\.css">/;
  const scriptTag = /<script type="module" src="\.\/app\.js"><\/script>/;
  if (!styleTag.test(html) || !scriptTag.test(html)) throw new Error('会话地图资源缺少样式或脚本入口。');

  // The MCP iframe loads one resource. The local web build uses these same modules separately.
  const module = scripts.map(script => script.replace(/^import[ \t]+[^;]+?\s+from[ \t]+['"]\.\/[^'"]+['"];?[ \t]*\r?\n/gm, '')).join('\n');
  const entrypoint = uri === threadResourceUri ? ' data-synapse-entrypoint="thread"' : '';
  return html
    .replace('<html ', '<html data-synapse-host="mcp"' + entrypoint + ' ')
    .replace(styleTag, () => `<style>${styles.replace(/<\/style/gi, '<\\/style')}</style>`)
    .replace(scriptTag, () => `<script type="module">\n${module.replace(/<\/script/gi, '<\\/script')}\n</script>`);
}

function privateResult(data) {
  return { content: [], _meta: { data } };
}

function identifier(value, name) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new Error(`${name}无效。`);
  }
  return value;
}

async function callTool({ name, arguments: args = {} }) {
  try {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('工具参数必须是对象。');
    switch (name) {
      case 'synapse_open':
      case 'synapse_open_thread':
        return { content: [] };
      case 'synapse_list_threads': {
        const { cursor, archived } = args;
        if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 4096)) throw new Error('会话分页参数无效。');
        if (archived !== undefined && typeof archived !== 'boolean') throw new Error('归档筛选参数无效。');
        const { data: threads, nextCursor } = await adapter.listThreads({ cursor, archived });
        return privateResult({ threads, nextCursor: nextCursor ?? null });
      }
      case 'synapse_read_thread': {
        const {view, cursor} = args;
        if (view !== undefined && view !== 'map' && view !== 'search' && view !== 'turn') throw new Error('会话视图参数无效。');
        if (cursor !== undefined && (view !== 'map' || typeof cursor !== 'string' || !mapCursorPattern.test(cursor))) {
          throw new Error('地图游标无效。');
        }
        if (args.turnId !== undefined && view !== 'turn') throw new Error('会话轮次参数无效。');
        const threadId = identifier(args.threadId, '会话 ID');
        if (view === 'map') return privateResult(await adapter.readThreadMap(threadId, {cursor}));
        if (view === 'turn') return privateResult(await adapter.readThreadTurn(threadId, identifier(args.turnId, '会话轮次 ID')));
        const result = await adapter.readThread(threadId);
        if (view === 'search') return privateResult(projectThreadForSearch(result));
        return privateResult(result);
      }
      case 'synapse_fork_thread':
        return privateResult(await adapter.forkThread(identifier(args.threadId, '会话 ID'), identifier(args.turnId, '回合 ID')));
      case 'synapse_archive_thread':
      case 'synapse_unarchive_thread': {
        if (Object.keys(args).some(key => key !== 'threadId')) throw new Error('归档请求不需要额外参数。');
        const threadId = identifier(args.threadId, '会话 ID');
        if (name === 'synapse_archive_thread') await adapter.archiveThread(threadId);
        else await adapter.unarchiveThread(threadId);
        return privateResult({});
      }
      default:
        throw new Error('未知的 Synapse 工具。');
    }
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'Synapse 请求失败。' }] };
  }
}

function rpcError(code, message) {
  return Object.assign(new Error(message), { code });
}

async function dispatch(method, params = {}) {
  switch (method) {
    case 'initialize': {
      const protocolVersion = protocolVersions.includes(params.protocolVersion) ? params.protocolVersion : protocolVersions[0];
      return { protocolVersion, capabilities, serverInfo };
    }
    case 'ping':
      return {};
    case 'tools/list':
      return { tools };
    case 'tools/call':
      return callTool(params);
    case 'resources/list':
      return { resources };
    case 'resources/templates/list':
      return { resourceTemplates: [] };
    case 'resources/read':
      if (!resources.some(resource => resource.uri === params.uri)) throw rpcError(-32602, '未知的 Synapse 资源。');
      return {
        contents: [{ uri: params.uri, mimeType, text: await renderResource(params.uri) }],
      };
    default:
      throw rpcError(-32601, 'MCP 方法不可用。');
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
lines.on('line', async line => {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    send({ id: null, error: { code: -32700, message: 'MCP 请求无法解析。' } });
    return;
  }
  if (!request || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    send({ id: request?.id ?? null, error: { code: -32600, message: 'MCP 请求无效。' } });
    return;
  }
  if (!Object.hasOwn(request, 'id')) return;

  try {
    const result = await dispatch(request.method, request.params);
    send({ id: request.id, result });
  } catch (error) {
    send({ id: request.id, error: { code: error.code ?? -32603, message: error.message } });
  }
});
lines.on('close', () => adapter.close());
