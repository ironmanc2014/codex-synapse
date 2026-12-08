import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual, promisify } from 'node:util';
import { projectMapTurn, projectThreadForMap } from './thread-preview.mjs';

const runFile = promisify(execFile);
const rpcTimeoutMs = 60_000;
const historyPageSize = 100;
const updatePageSize = 64;
const mapCursorLimit = 1_024;
const mapSnapshotMaxAgeMs = 5 * 60_000;

function adapterError(message, statusCode, cause) {
  return Object.assign(new Error(message, { cause }), { statusCode });
}

function rpcError({ message = 'Codex rejected the request', code }) {
  const notFound = /thread not loaded|no rollout found|thread (?:was )?not found/i.test(message);
  const error = adapterError(message, notFound ? 404 : code === -32600 || code === -32602 ? 400 : 502);
  error.rpcCode = code;
  return error;
}

function historyIdentity(thread) {
  return JSON.stringify([
    thread.historyMode, thread.sessionId, thread.forkedFromId,
    thread.parentThreadId, thread.createdAt, thread.path,
  ]);
}

function isNativeCursor(value) {
  return typeof value === 'string' && value.length > 0;
}

function hasReliableTurnIds(turns) {
  const ids = turns.map(turn => turn?.id);
  return ids.every(isNativeCursor) && new Set(ids).size === ids.length;
}

function missingTurnList(error) {
  return error.rpcCode === -32601 ||
    (error.rpcCode === -32600 && /unknown (?:method|variant).*thread\/turns\/list/i.test(error.message));
}

function isSyntheticTurnId(id) {
  return /^rollout-\d+$/.test(id);
}

function sameInheritedTurn(expected, actual) {
  if (!isSyntheticTurnId(expected.id)) return expected.id === actual.id;
  if (!isSyntheticTurnId(actual.id)) return false;
  // Legacy projection can assign fresh turn and item IDs when it rebuilds a fork's history.
  const contents = turn => turn.items.map(({ id, ...item }) => item);
  return isDeepStrictEqual(contents(expected), contents(actual));
}

function openConnection(executable, env, onClose, capabilities) {
  const child = spawn(executable, ['app-server', '--stdio'], { env, windowsHide: true });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  let nextId = 0;
  let finished = false;

  const connection = {
    request(method, params) {
      if (finished) return Promise.reject(adapterError('Codex App Server connection closed', 503));
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(adapterError(`Codex timed out responding to ${method}`, 504));
        }, rpcTimeoutMs);
        pending.set(id, { resolve, reject, timeout });
        send({ id, method, params });
      });
    },
    close() {
      finish(adapterError('Codex App Server connection closed', 503));
      child.kill();
    }
  };

  function finish(error) {
    if (finished) return;
    finished = true;
    lines.close();
    for (const { reject, timeout } of pending.values()) {
      clearTimeout(timeout);
      reject(error);
    }
    pending.clear();
    onClose(connection);
  }

  function send(message) {
    child.stdin.write(JSON.stringify(message) + '\n', (error) => {
      if (error) {
        finish(adapterError('Could not write to Codex App Server', 503, error));
        child.kill();
      }
    });
  }

  child.stdin.on('error', (error) => {
    finish(adapterError('Could not write to Codex App Server', 503, error));
    child.kill();
  });
  child.stderr.resume();
  child.on('error', (error) => {
    finish(adapterError(`Could not start ${executable} app-server: ${error.message}`, 503, error));
  });
  child.on('close', (code) => {
    finish(adapterError(`Codex App Server exited (${code})`, 503));
  });
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let response;
    try {
      response = JSON.parse(line);
    } catch (error) {
      finish(adapterError('Codex App Server returned invalid JSON', 502, error));
      child.kill();
      return;
    }
    if (response.method) {
      if (response.id !== undefined) {
        send({ id: response.id, error: { code: -32601, message: 'Client request is unsupported' } });
      }
      return;
    }
    const request = pending.get(response.id);
    if (!request) return;
    clearTimeout(request.timeout);
    pending.delete(response.id);
    if (response.error) request.reject(rpcError(response.error));
    else request.resolve(response.result);
  });

  connection.ready = connection.request('initialize', {
    clientInfo: { name: 'codex_synapse', title: 'Codex Synapse', version: '0.1.0' },
    capabilities,
  }).then(() => send({ method: 'initialized' }));
  return connection;
}

async function checkHistoricalForkSupport(executable, env) {
  const schemaDir = await mkdtemp(join(tmpdir(), 'codex-synapse-schema-'));
  try {
    await runFile(executable, ['app-server', 'generate-ts', '--experimental', '--out', schemaDir], {
      env,
      timeout: rpcTimeoutMs,
      windowsHide: true
    });
    const schema = await readFile(join(schemaDir, 'v2', 'ThreadForkParams.ts'), 'utf8');
    // Some versions accept unknown JSON fields, which would create a full-history fork.
    if (!/\blastTurnId\??\s*:/.test(schema)) {
      throw new Error('ThreadForkParams has no lastTurnId');
    }
    return { beforeTurnId: /\bbeforeTurnId\??\s*:/.test(schema) };
  } catch (error) {
    throw adapterError('This Codex executable does not expose historical forks. Update Codex to use this action.', 501, error);
  } finally {
    await rm(schemaDir, { recursive: true, force: true });
  }
}

export function createCodexAdapter({
  executable = process.env.CODEX_BIN || process.env.CODEX_CLI_PATH || 'codex',
  env = process.env
} = {}) {
  let connection;
  let historicalForkSupport;
  const mapCursors = new Map();

  async function request(method, params) {
    if (!connection) {
      connection = openConnection(executable, env, (closed) => {
        if (connection === closed) connection = undefined;
      });
    }
    const active = connection;
    try {
      await active.ready;
    } catch (error) {
      active.close();
      throw error;
    }
    return active.request(method, params);
  }

  async function readHistoryPages(method, params, projectEntry) {
    const entries = [];
    const seen = new Set();
    let cursor;
    let backwardsCursor;
    do {
      const page = await request(method, { ...params, cursor, limit: historyPageSize });
      if (!Array.isArray(page?.data) || (page.nextCursor != null && !isNativeCursor(page.nextCursor))) {
        throw adapterError('Codex returned an invalid history page', 502);
      }
      if (cursor === undefined) backwardsCursor = page.backwardsCursor;
      for (const entry of page.data) entries.push(projectEntry ? projectEntry(entry) : entry);
      cursor = page.nextCursor;
      if (cursor) {
        if (seen.has(cursor)) throw adapterError('Codex returned a repeated history cursor', 502);
        seen.add(cursor);
      }
    } while (cursor);
    return { entries, backwardsCursor };
  }

  function readTurnPages(threadId, sortDirection, projectEntry) {
    return readHistoryPages('thread/turns/list', { threadId, sortDirection, itemsView: 'full' }, projectEntry);
  }

  async function readThread(id) {
    const { thread } = await request('thread/read', { threadId: id });
    if (thread.historyMode !== 'paginated') {
      return request('thread/read', { threadId: id, includeTurns: true });
    }
    const { entries: turns } = await readTurnPages(id, 'asc');
    return { thread: { ...thread, turns } };
  }

  async function readThreadTurn(threadId, turnId) {
    try {
      const { entries: items } = await readHistoryPages('thread/items/list', {
        threadId, turnId, sortDirection: 'asc'
      }, entry => {
        if (entry?.turnId !== turnId || !entry.item || typeof entry.item.type !== 'string') {
          throw adapterError('Codex returned an invalid turn item', 502);
        }
        return entry.item;
      });
      if (items.length) return { turn: { id: turnId, items } };
      // An empty result can also mean the requested turn no longer exists.
    } catch (error) {
      if (![-32600, -32601, -32602].includes(error.rpcCode)) throw error;
    }
    const { thread } = await readThread(threadId);
    const turn = thread.turns?.find(item => item.id === turnId);
    if (!turn) throw adapterError('所选回合已更新，请刷新地图。', 404);
    return { turn };
  }

  function rememberMapCursor(thread, nativeCursor, anchorId, verifiedAt) {
    if (!isNativeCursor(nativeCursor) || !anchorId) return null;
    const token = randomUUID();
    mapCursors.set(token, {
      threadId: thread.id, identity: historyIdentity(thread), nativeCursor, anchorId, verifiedAt,
    });
    if (mapCursors.size > mapCursorLimit) mapCursors.delete(mapCursors.keys().next().value);
    return token;
  }

  async function readMapUpdate(thread, token, checkpoint) {
    let page;
    try {
      page = await request('thread/turns/list', {
        threadId: thread.id, cursor: checkpoint.nativeCursor,
        limit: updatePageSize, sortDirection: 'asc', itemsView: 'full',
      });
    } catch (error) {
      if (error.rpcCode === -32600 || error.rpcCode === -32601 || error.rpcCode === -32602) return null;
      throw error;
    }
    const turns = page?.data;
    // A history revert drops the previous tail. A valid backwards cursor replays that tail.
    if (
      page?.nextCursor !== null || !Array.isArray(turns) || turns.length > updatePageSize ||
      turns[0]?.id !== checkpoint.anchorId || !hasReliableTurnIds(turns)
    ) return null;

    let cursor = token;
    if (turns.length > 1) {
      const newest = await request('thread/turns/list', {
        threadId: thread.id, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded',
      });
      const anchorId = turns.at(-1).id;
      if (newest?.data?.length !== 1 || newest.data[0]?.id !== anchorId || !isNativeCursor(newest.backwardsCursor)) {
        return null;
      }
      cursor = rememberMapCursor(thread, newest.backwardsCursor, anchorId, checkpoint.verifiedAt);
    }
    return projectThreadForMap({ thread: { ...thread, turns }, cursor, mode: 'append' });
  }

  async function readThreadMap(id, { cursor } = {}) {
    const { thread } = await request('thread/read', { threadId: id });
    if (thread.historyMode !== 'paginated') {
      const stored = await request('thread/read', { threadId: id, includeTurns: true });
      return projectThreadForMap({ ...stored, cursor: null, mode: 'replace' });
    }

    const checkpoint = mapCursors.get(cursor);
    if (
      checkpoint?.threadId === id && checkpoint.identity === historyIdentity(thread) &&
      Date.now() - checkpoint.verifiedAt < mapSnapshotMaxAgeMs
    ) {
      const update = await readMapUpdate(thread, cursor, checkpoint);
      if (update) return update;
    }

    let snapshot;
    try {
      snapshot = await readTurnPages(id, 'desc', projectMapTurn);
    } catch (error) {
      if (!missingTurnList(error)) throw error;
      const stored = await request('thread/read', { threadId: id, includeTurns: true });
      return projectThreadForMap({ ...stored, cursor: null, mode: 'replace' });
    }
    const { entries: turns, backwardsCursor } = snapshot;
    const nextCursor = hasReliableTurnIds(turns)
      ? rememberMapCursor(thread, backwardsCursor, turns[0]?.id, Date.now())
      : null;
    return { thread: { ...thread, turns: turns.reverse() }, cursor: nextCursor, mode: 'replace' };
  }

  async function readForkTail(thread) {
    if (thread.historyMode === 'paginated') {
      const { data } = await request('thread/turns/list', {
        threadId: thread.id, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded',
      });
      return data[0];
    }
    const { thread: stored } = await readThread(thread.id);
    return stored.turns.at(-1);
  }

  async function forkLegacyTurn(id, turnId, support) {
    const { thread: parent } = await readThread(id);
    const selected = parent.turns.findIndex(turn => turn.id === turnId);
    if (selected < 0) throw adapterError('所选回合已更新，请刷新地图。', 404);
    if (parent.turns[selected].status === 'inProgress') {
      throw adapterError('该回合仍在进行，请等它结束后再分支。', 409);
    }

    const nextTurn = parent.turns[selected + 1];
    let thread;
    if (nextTurn) {
      if (!support.beforeTurnId || isSyntheticTurnId(nextTurn.id)) {
        throw adapterError('当前 Codex 无法在所选旧版回合精确分支。', 422);
      }
      const experimental = openConnection(executable, env, () => {}, { experimentalApi: true });
      try {
        await experimental.ready;
        ({ thread } = await experimental.request('thread/fork', {
          threadId: id, beforeTurnId: nextTurn.id, excludeTurns: true,
        }));
      } finally {
        experimental.close();
      }
    } else {
      ({ thread } = await request('thread/fork', { threadId: id, excludeTurns: true }));
    }

    if (!thread?.id || thread.id === id || thread.forkedFromId !== id) {
      throw adapterError('Codex 返回了无效的新分支。', 502);
    }
    const { thread: child } = await readThread(thread.id);
    const inheritedTurnCount = selected + 1;
    const inheritedTurns = parent.turns.slice(0, inheritedTurnCount);
    if (child.id !== thread.id || child.turns.length !== inheritedTurnCount ||
      !inheritedTurns.every((turn, index) => sameInheritedTurn(turn, child.turns[index]))) {
      throw adapterError(`无法验证新分支 ${thread.id} 的结束位置。`, 502);
    }
    return { thread, forkedFromTurnId: turnId, inheritedTurnCount };
  }

  async function verifyHistoricalFork(parentId, turnId, thread) {
    if (!thread?.id || thread.id === parentId ||
      (thread.forkedFromId != null && thread.forkedFromId !== parentId)) {
      throw adapterError('Codex 返回了无效的新分支。', 502);
    }
    if ((await readForkTail(thread))?.id === turnId) return thread;

    // Older servers can accept the request while ignoring its cutoff. Revert only a new,
    // inactive child whose entire history still matches a prefix of the source.
    const { thread: parent } = await readThread(parentId);
    const { thread: child } = await readThread(thread.id);
    const cutoff = child.turns.findIndex(turn => turn.id === turnId);
    const unwanted = child.turns[cutoff + 1];
    if (cutoff < 0 || !unwanted || child.id !== thread.id || child.forkedFromId !== parentId ||
      child.status?.type === 'active' || child.turns.at(-1)?.status === 'inProgress' ||
      !hasReliableTurnIds(child.turns) ||
      !child.turns.every((turn, index) => turn.id === parent.turns[index]?.id)) {
      throw adapterError(`无法验证新分支 ${thread.id} 的结束位置。`, 502);
    }
    const { thread: reverted } = await request('thread/revert', {
      threadId: thread.id, beforeTurnId: unwanted.id,
    }).catch(error => {
      throw adapterError(`无法将新分支 ${child.id} 截断到所选回合。`, 502, error);
    });
    if (reverted?.id !== thread.id || (await readForkTail(reverted))?.id !== turnId) {
      throw adapterError(`无法验证新分支 ${thread.id} 的结束位置。`, 502);
    }
    return reverted;
  }

  return {
    listThreads({ cursor, cwd, searchTerm, archived, limit = 50 } = {}) {
      return request('thread/list', { cursor, cwd, searchTerm, archived, limit, sortKey: 'updated_at' });
    },
    readThread,
    readThreadTurn,
    readThreadMap,
    archiveThread(id) {
      return request('thread/archive', { threadId: id });
    },
    unarchiveThread(id) {
      return request('thread/unarchive', { threadId: id });
    },
    async forkThread(id, turnId) {
      if (turnId == null) {
        const { thread } = await request('thread/fork', { threadId: id, excludeTurns: true });
        return { thread, forkedFromTurnId: null };
      }
      if (typeof turnId !== 'string' || !turnId.trim()) {
        throw adapterError('A historical fork requires a nonempty turn ID', 400);
      }

      historicalForkSupport ??= checkHistoricalForkSupport(executable, env);
      const support = await historicalForkSupport;
      if (isSyntheticTurnId(turnId)) return forkLegacyTurn(id, turnId, support);

      const { thread } = await request('thread/fork', {
        threadId: id,
        lastTurnId: turnId,
        excludeTurns: true
      });
      return { thread: await verifyHistoricalFork(id, turnId, thread), forkedFromTurnId: turnId };
    },
    close() {
      connection?.close();
      mapCursors.clear();
    }
  };
}
