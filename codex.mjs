import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { projectThreadForMap } from './thread-preview.mjs';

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

function openConnection(executable, env, onClose) {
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
    clientInfo: { name: 'codex_synapse', title: 'Codex Synapse', version: '0.1.0' }
  }).then(() => send({ method: 'initialized' }));
  return connection;
}

async function checkHistoricalForkSupport(executable, env) {
  const schemaDir = await mkdtemp(join(tmpdir(), 'codex-synapse-schema-'));
  try {
    await runFile(executable, ['app-server', 'generate-ts', '--out', schemaDir], {
      env,
      timeout: rpcTimeoutMs,
      windowsHide: true
    });
    const schema = await readFile(join(schemaDir, 'v2', 'ThreadForkParams.ts'), 'utf8');
    // Some versions accept unknown JSON fields, which would create a full-history fork.
    if (!/\blastTurnId\??\s*:/.test(schema)) {
      throw new Error('ThreadForkParams has no lastTurnId');
    }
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

  async function readTurnPages(threadId, sortDirection) {
    const turns = [];
    const seen = new Set();
    let cursor;
    let backwardsCursor;
    do {
      const page = await request('thread/turns/list', {
        threadId,
        cursor,
        limit: historyPageSize,
        sortDirection,
        itemsView: 'full'
      });
      if (!Array.isArray(page?.data) || (page.nextCursor != null && !isNativeCursor(page.nextCursor))) {
        throw adapterError('Codex returned an invalid history page', 502);
      }
      if (cursor === undefined) backwardsCursor = page.backwardsCursor;
      turns.push(...page.data);
      cursor = page.nextCursor;
      if (cursor) {
        if (seen.has(cursor)) throw adapterError('Codex returned a repeated history cursor', 502);
        seen.add(cursor);
      }
    } while (cursor);
    return { turns, backwardsCursor };
  }

  async function readThread(id) {
    const { thread } = await request('thread/read', { threadId: id });
    if (thread.historyMode !== 'paginated') {
      return request('thread/read', { threadId: id, includeTurns: true });
    }
    const { turns } = await readTurnPages(id, 'asc');
    return { thread: { ...thread, turns } };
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
      snapshot = await readTurnPages(id, 'desc');
    } catch (error) {
      if (!missingTurnList(error)) throw error;
      const stored = await request('thread/read', { threadId: id, includeTurns: true });
      return projectThreadForMap({ ...stored, cursor: null, mode: 'replace' });
    }
    const { turns, backwardsCursor } = snapshot;
    const nextCursor = hasReliableTurnIds(turns)
      ? rememberMapCursor(thread, backwardsCursor, turns[0]?.id, Date.now())
      : null;
    return projectThreadForMap({ thread: { ...thread, turns: turns.reverse() }, cursor: nextCursor, mode: 'replace' });
  }

  return {
    listThreads({ cursor, cwd, searchTerm, archived, limit = 50 } = {}) {
      return request('thread/list', { cursor, cwd, searchTerm, archived, limit, sortKey: 'updated_at' });
    },
    readThread,
    readThreadMap,
    archiveThread(id) {
      return request('thread/archive', { threadId: id });
    },
    unarchiveThread(id) {
      return request('thread/unarchive', { threadId: id });
    },
    async forkThread(id, turnId) {
      if (turnId !== undefined && turnId !== null) {
        if (typeof turnId !== 'string' || !turnId.trim()) {
          throw adapterError('A historical fork requires a nonempty turn ID', 400);
        }
        historicalForkSupport ??= checkHistoricalForkSupport(executable, env);
        await historicalForkSupport;
      }
      const { thread } = await request('thread/fork', {
        threadId: id,
        lastTurnId: turnId,
        excludeTurns: true
      });
      return { thread, forkedFromTurnId: turnId ?? null };
    },
    close() {
      connection?.close();
      mapCursors.clear();
    }
  };
}
