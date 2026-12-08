const PROTOCOL_VERSION = '2026-01-26';

export function createMcpTransport(frame = window) {
  const parent = frame.parent;
  const pending = new Map();
  let nextId = 0;
  let connection;
  let hostOrigin;
  let closed = false;

  function send(message) {
    // The parent can be an opaque sandbox. Pin ordinary origins after initialization.
    parent.postMessage({jsonrpc: '2.0', ...message}, hostOrigin && hostOrigin !== 'null' ? hostOrigin : '*');
  }

  function request(method, params, timeout = 30000) {
    if (closed || parent === frame) return Promise.reject(new Error('Codex 桌面宿主未连接。'));
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('等待 Codex 桌面宿主响应超时。'));
      }, timeout);
      pending.set(id, {method, resolve, reject, timer});
      try {
        send({id, method, params});
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  }

  function receive(event) {
    const message = event.data;
    if (event.source !== parent || (hostOrigin && event.origin !== hostOrigin) || message?.jsonrpc !== '2.0') return;

    if (typeof message.method === 'string') {
      if (!Object.hasOwn(message, 'id')) return;
      if (message.method === 'ping' || message.method === 'ui/resource-teardown') {
        send({id: message.id, result: {}});
        if (message.method === 'ui/resource-teardown') {
          closed = true;
          frame.removeEventListener('message', receive);
          for (const {timer, reject} of pending.values()) {
            clearTimeout(timer);
            reject(new Error('Codex 桌面宿主已断开。'));
          }
          pending.clear();
        }
      } else {
        send({id: message.id, error: {code: -32601, message: 'Method not found'}});
      }
      return;
    }

    const task = pending.get(message.id);
    if (!task || (!Object.hasOwn(message, 'result') && !Object.hasOwn(message, 'error'))) return;
    pending.delete(message.id);
    clearTimeout(task.timer);
    if (message.error) {
      task.reject(new Error(message.error.message || 'Codex 桌面宿主请求失败。'));
    } else {
      if (task.method === 'ui/initialize') hostOrigin = event.origin;
      task.resolve(message.result);
    }
  }

  frame.addEventListener('message', receive);

  function connect() {
    connection ??= request('ui/initialize', {
      protocolVersion: PROTOCOL_VERSION,
      appInfo: {name: 'Codex Synapse', version: '0.2.0'},
      appCapabilities: {availableDisplayModes: ['inline', 'fullscreen']},
    }, 12000).then(result => {
      if (result?.protocolVersion !== PROTOCOL_VERSION) throw new Error('当前宿主使用的 MCP Apps 协议版本不受支持。');
      send({method: 'ui/notifications/initialized'});
      const dimensions = result.hostContext?.containerDimensions ?? {};
      const width = dimensions.width ?? Math.min(frame.innerWidth, dimensions.maxWidth ?? Infinity);
      const height = dimensions.height ?? Math.min(640, dimensions.maxHeight ?? Infinity);
      if (width > 0 && height > 0) send({method: 'ui/notifications/size-changed', params: {width, height}});
    }).catch(error => {
      connection = undefined;
      hostOrigin = undefined;
      throw error;
    });
    return connection;
  }

  async function callTool(name, params) {
    await connect();
    const result = await request('tools/call', {name, arguments: params});
    if (result?.isError) {
      const message = result.content?.find(item => item.type === 'text')?.text;
      throw new Error(message || 'Codex 工具调用失败。');
    }
    const data = result?._meta?.data;
    if (!data || typeof data !== 'object') throw new Error('Codex 工具未返回会话数据。');
    return data;
  }

  return {
    listThreads: cursor => callTool('synapse_list_threads', cursor ? {cursor} : {}),
    readThread: threadId => callTool('synapse_read_thread', {threadId}),
    forkThread: (threadId, turnId) => callTool('synapse_fork_thread', {threadId, turnId}),
    async openLink(url) {
      await connect();
      const result = await request('ui/open-link', {url}, 8000);
      if (result?.isError) throw new Error('Codex 桌面宿主无法打开会话链接。');
    },
  };
}
