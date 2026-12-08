import {demoThreads} from './demo.js';
import {CARD_WIDTH, CARD_HEIGHT, assistantText, branchComparison, endpointComparison, focusGraph, isVisibleTurn, preview, projectGraph, readingNavigation, threadTitle, userText, visibleGraph} from './graph.js';
import {createMcpTransport} from './mcp-transport.js';
import {appendMarkdown} from './rich-text.js';
import {MAX_CAMERA_SCALE, MIN_CAMERA_SCALE, readWorkspaceLayout, validCamera, workspaceKey, writeWorkspaceLayout} from './workspace-state.js';
import {initPreferences} from './preferences.js';
import {createFollowUpDialog, selectedReplyText} from './follow-up.js';
import {createBranchComparison} from './branch-compare.js';
import {createTurnSearch} from './turn-search.js';

const get = id => document.getElementById(id);
const viewport = get('canvas-viewport');
const world = get('canvas-world');
const nodeLayer = get('canvas-nodes');
const edgeLayer = get('canvas-edges');
const draftMount = get('follow-up-placement');
const transport = document.documentElement.dataset.synapseHost === 'mcp' ? createMcpTransport() : null;
const layout = readWorkspaceLayout();
const firstOpen = !layout.welcomeSeen && Object.keys(layout.views).length === 0;
const {positions, forkPoints, collapsed} = layout;
const readingChoices = new Map(Object.entries(layout.readingChoices));
const preferences = initPreferences({layout, save: () => writeWorkspaceLayout(layout), version: '0.8.3'});
const followUpDialog = createFollowUpDialog({
  preferences,
  openThread: id => openNative(nativeThreadLink(id)),
  onLayoutChange(open) {
    if (!open) followUpAnchor = null;
    draftMount.hidden = !open || !followUpAnchor;
    drawEdges();
  },
});
const demoCatalog = demoThreads.slice();
const demoArchived = new Set();
const statusLabels = {
  completed: '已完成', inProgress: '进行中', failed: '失败', interrupted: '已中断', pending: '待处理',
};
const toolLabels = {
  commandExecution: '命令执行', fileChange: '文件变更', mcpToolCall: 'MCP 工具', dynamicToolCall: '工具调用',
  webSearch: '网页搜索', imageView: '查看图片', imageGeneration: '生成图片', collabAgentToolCall: '子代理',
};
const hostColorVariables = [
  '--color-background-primary', '--color-background-secondary', '--color-background-tertiary',
  '--color-background-inverse', '--color-background-info',
  '--color-text-primary', '--color-text-secondary', '--color-text-tertiary',
  '--color-text-inverse', '--color-text-info',
  '--color-border-primary', '--color-border-secondary', '--color-border-tertiary', '--color-border-info',
  '--color-ring-primary', '--color-ring-info',
];
const state = {
  mode: 'live', demo: false, archived: false, workspace: null, scope: 'all',
  threads: [], cache: new Map(), hydrated: [], graph: {nodes: [], edges: []},
  threadId: null, focusId: null, nodeKey: null, generation: 0, loading: false, catalogLoading: false,
  mutation: null, detailOpen: false, tab: 'map', panMode: false, retryCatalog: false, historyStart: 0,
  threadFollowUp: false,
};
const camera = {x: 0, y: 0, scale: 1};
const WINDOWED_CANVAS_THRESHOLD = 100;
const nodeElements = new Map();
const edgeElements = new Map();
const previewScroll = new Map();
const pendingPreviews = new Map();
let mapSnapshots = new Map();
let mapWorkspace;
let shown = state.graph;
let shownNodes = new Map();
let outgoingNodes = new Set();
let draftEdge;
let canvasFrame = 0;
let previewFrame = 0;
let gestureFrame = 0;
let displayedZoom;
let gesture;
let suppressClick = false;
let toastTimer;
let viewTimer;
let archiveTarget;
let selectedDetailKey;
let detailRequest = 0;
let readingPath = null;
let readingOrigin = null;
let searchOrigin = null;
let searchResume = null;
let comparePick = null;
let conversationRequest = 0;
let followUpAnchor = null;
let observer;

const namespace = () => (state.demo ? 'demo' : 'live') + (state.archived ? '-archived' : '');
const viewKey = () => JSON.stringify([namespace(), state.workspace]);
const threadById = id => state.threads.find(thread => thread.id === id);
const matchingThreads = () => state.threads.filter(thread => workspaceKey(thread.cwd) === state.workspace);
const selectedNode = () => state.graph.nodes.find(node => node.key === state.nodeKey);
const currentThread = () => selectedNode()?.thread ?? threadById(state.threadId);
const nodeTitle = node => node.turn ? userText(node.turn).trim().split('\n')[0] || '含附件的提问' : threadTitle(node.thread);
const nativeThreadLink = id => 'codex://threads/' + encodeURIComponent(id);
const folderName = cwd => cwd?.split(/[\\/]/).filter(Boolean).at(-1) || '未指定目录';
const comparison = createBranchComparison({
  loadTurn: loadFullTurn,
  renderTurn: turnContent,
  titleForNode: nodeTitle,
  openThread: id => requestNativeLink(nativeThreadLink(id)),
});
const turnSearch = createTurnSearch({
  loadText: thread => loadThread(thread, 'search'),
  selectTurn: selectSearchResult,
});

function element(tag, className, content) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (content != null) result.textContent = content;
  return result;
}

function action(label, className, callback, title = label) {
  const button = element('button', className, label);
  button.type = 'button';
  button.title = title;
  button.setAttribute('aria-label', title);
  button.addEventListener('click', callback);
  return button;
}

function notify(message) {
  const toast = get('toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
}

function setEmpty(message) {
  get('canvas-empty').hidden = !message;
  (get('canvas-empty-text') ?? get('canvas-empty')).textContent = message;
}

function storeView() {
  clearTimeout(viewTimer);
  if (state.workspace !== null && state.graph.nodes.length) {
    layout.workspaces[namespace()] = state.workspace;
    layout.views[viewKey()] = {
      camera: {...camera}, threadId: state.threadId, focusId: state.focusId,
      nodeKey: state.nodeKey, scope: state.scope,
    };
  }
  writeWorkspaceLayout(layout);
}

function restoreView() {
  const view = layout.views[viewKey()];
  state.threadId = view?.threadId ?? null;
  state.focusId = view?.focusId ?? null;
  state.nodeKey = view?.nodeKey ?? null;
  state.scope = view?.scope === 'focus' ? 'focus' : 'all';
  return validCamera(view?.camera) ? view.camera : null;
}

async function api(path, payload) {
  const response = await fetch('./api/' + path, payload === undefined ? undefined : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message ?? result.error ?? '请求失败（' + response.status + '）');
  return result;
}

async function listPage(cursor) {
  if (transport) return transport.listThreads({cursor, archived: state.archived});
  const params = new URLSearchParams();
  if (cursor) params.set('cursor', cursor);
  if (state.archived) params.set('archived', 'true');
  return api('threads' + (params.size ? '?' + params : ''));
}

function readThread(id, view, {cursor, turnId} = {}) {
  if (transport) return transport.readThread(id, view === 'full' ? undefined : {view, cursor, turnId});
  const params = new URLSearchParams();
  if (view !== 'full') params.set('view', view);
  if (cursor) params.set('cursor', cursor);
  if (turnId) params.set('turnId', turnId);
  return api('threads/' + encodeURIComponent(id) + (params.size ? '?' + params : ''));
}

async function loadThread(thread, view) {
  if (state.demo) return thread;
  const key = view + ':' + thread.id;
  const cached = state.cache.get(key) ?? (view === 'search' ? state.cache.get('full:' + thread.id) : undefined);
  if (cached) return cached;
  const cache = state.cache;
  const pending = readThread(thread.id, view).then(result => result.thread);
  if (view === 'search') return pending;
  cache.set(key, pending);
  if (view === 'full') {
    const full = [...cache.keys()].filter(item => item.startsWith('full:'));
    if (full.length > 4) cache.delete(full[0]);
  }
  try {
    return await pending;
  } catch (error) {
    if (cache.get(key) === pending) cache.delete(key);
    throw error;
  }
}

function canReuseMap(summary, previous) {
  const updated = summary.updatedAt * 1000;
  const tail = previous?.thread.turns.at(-1);
  // A second edit can share the timestamp of a recently read catalog entry.
  return tail && ['completed', 'failed', 'interrupted'].includes(tail.status)
    && summary.status?.type !== 'active' && Number.isFinite(updated) && updated > 0
    && updated + 1000 <= previous.checkedAt
    && JSON.stringify(summary) === JSON.stringify(previous.summary);
}

function appendMapTurns(previous, replay) {
  if (!previous?.length || !Array.isArray(replay) || replay[0]?.id !== previous.at(-1).id) return null;
  const known = new Set(previous.map(turn => turn.id));
  for (const {id} of replay.slice(1)) {
    if (!id || known.has(id)) return null;
    known.add(id);
  }
  const oldTail = previous.at(-1);
  const tail = JSON.stringify(oldTail) === JSON.stringify(replay[0]) ? oldTail : replay[0];
  return replay.length === 1 && tail === oldTail ? previous : [...previous.slice(0, -1), tail, ...replay.slice(1)];
}

async function loadMapSnapshot(summary, previous, quiet) {
  const checkedAt = Date.now();
  if (state.demo) return {thread: summary, summary, checkedAt};
  if (quiet && canReuseMap(summary, previous)) return previous;

  const cursor = quiet ? previous?.cursor : undefined;
  let result = await readThread(summary.id, 'map', {cursor});
  let turns = result.mode === 'append' ? cursor && appendMapTurns(previous.thread.turns, result.thread.turns) : result.thread.turns;
  if (!turns && cursor) {
    result = await readThread(summary.id, 'map');
    if (result.mode === 'append') throw new Error('会话地图需要完整历史才能恢复。');
    turns = result.thread.turns;
  }
  if (result.thread.id !== summary.id || !Array.isArray(turns)) throw new Error('会话地图返回了无效轮次。');

  const next = {...result.thread, turns};
  const old = previous?.thread;
  let thread = next;
  if (old && (old.turns === turns || result.mode !== 'append')) {
    const {turns: oldTurns, ...oldMetadata} = old;
    const {turns: newTurns, ...newMetadata} = next;
    if (oldTurns === newTurns || JSON.stringify(oldTurns) === JSON.stringify(newTurns)) {
      thread = JSON.stringify(oldMetadata) === JSON.stringify(newMetadata) ? old : {...newMetadata, turns: oldTurns};
    }
  }
  return {thread, summary, checkedAt, cursor: result.cursor};
}

async function loadFullTurn(node) {
  if (!state.demo && !state.cache.has('full:' + node.thread.id)) {
    const {turn} = await readThread(node.thread.id, 'turn', {turnId: node.turn.id});
    if (turn?.id !== node.turn.id) throw new Error('所选回合已更新，请刷新地图。');
    return {...node.turn, ...turn};
  }
  const thread = await loadThread(node.thread, 'full');
  const turn = thread.turns.find(item => item.id === node.turn.id);
  if (!turn) throw new Error('所选回合已更新，请刷新地图。');
  return turn;
}

function updateControls() {
  const blocked = state.catalogLoading || Boolean(state.mutation);
  get('thread-follow-up').hidden = !state.threadFollowUp || state.demo || state.archived;
  const demo = get('demo-button');
  demo.textContent = state.demo ? '查看本机会话' : '体验示例';
  demo.hidden = state.mode !== 'live';
  demo.disabled = blocked;
  demo.setAttribute('aria-pressed', String(state.demo));
  get('source-status').textContent = state.demo ? '示例模式' : '本机 Codex';
  get('source-status').dataset.mode = state.demo ? 'demo' : 'live';
  get('load-more').hidden = !state.retryCatalog;
  get('load-more').textContent = '重试读取会话';
  get('load-more').disabled = blocked;
  get('refresh-button').disabled = blocked;
  get('archive-list')?.setAttribute('aria-pressed', String(state.archived));
  if (get('archive-list')) get('archive-list').disabled = blocked;
  get('scope-all').setAttribute('aria-pressed', String(state.scope === 'all'));
  get('scope-focus').setAttribute('aria-pressed', String(state.scope === 'focus'));
  get('scope-focus').disabled = !state.focusId;
  get('turn-search-open').disabled = state.loading || state.catalogLoading || Boolean(state.mutation);
  get('view-chat').disabled = !currentThread();
  get('details-tab').disabled = !currentThread();
  get('workspace-select').disabled = state.catalogLoading || !get('workspace-select').options.length;
  get('new-thread').disabled = state.demo;
  for (const button of nodeLayer.querySelectorAll('[data-mutation]')) {
    button.disabled = state.loading || blocked || button.dataset.unavailable === 'true';
  }
}

function renderWorkspaces() {
  const workspaces = new Map(state.threads.map(thread => [workspaceKey(thread.cwd), thread.cwd]));
  const select = get('workspace-select');
  select.replaceChildren(...Array.from(workspaces, ([key, cwd]) => {
    const option = element('option', '', folderName(cwd));
    option.value = key;
    option.title = cwd || '';
    return option;
  }));
  select.value = state.workspace ?? '';
  select.title = workspaces.get(state.workspace) ?? '';
}

function renderThreads() {
  const query = get('search-input').value.trim().toLowerCase();
  const threads = matchingThreads().filter(thread => (threadTitle(thread) + ' ' + (thread.preview ?? '')).toLowerCase().includes(query));
  get('thread-count').textContent = String(threads.length);
  const list = get('thread-list');
  if (!threads.length) {
    list.replaceChildren(element('p', 'thread-empty', query ? '没有匹配的会话' : state.archived ? '暂无已归档会话' : '暂无会话'));
    return;
  }
  list.replaceChildren(...threads.map(thread => {
    const selected = thread.id === state.threadId;
    const button = action('', 'thread-item' + (selected ? ' is-selected' : ''), () => chooseThread(thread.id), threadTitle(thread));
    button.setAttribute('aria-pressed', String(selected));
    const content = element('span', 'thread-item__content');
    content.append(element('span', 'thread-item__title', threadTitle(thread)));
    if (thread.forkedFromId) content.append(element('span', 'thread-item__meta', '分支'));
    button.append(content);
    return button;
  }));
}

async function loadCatalog({threadId, turnId, restore = false, quiet = false} = {}) {
  if (state.catalogLoading || state.mutation) return;
  state.catalogLoading = true;
  state.retryCatalog = false;
  updateControls();
  if (!quiet) setEmpty(state.archived ? '正在读取归档…' : '正在读取会话…');
  const nextThreads = new Map();
  try {
    if (state.demo) {
      for (const thread of demoCatalog) {
        if (demoArchived.has(thread.id) === state.archived) nextThreads.set(thread.id, thread);
      }
    } else {
      let cursor;
      const seenCursors = new Set();
      do {
        const page = await listPage(cursor);
        for (const thread of page.threads) nextThreads.set(thread.id, thread);
        cursor = page.nextCursor;
        if (cursor && seenCursors.has(cursor)) throw new Error('会话列表返回了重复的分页位置。');
        if (cursor) seenCursors.add(cursor);
      } while (cursor);
    }
    state.threads = [...nextThreads.values()];
    if (!quiet) state.cache = new Map();
    const preferred = threadById(threadId);
    const requestedWorkspace = preferred ? workspaceKey(preferred.cwd)
      : restore ? layout.workspaces[namespace()] : state.workspace;
    const workspace = state.threads.some(thread => workspaceKey(thread.cwd) === requestedWorkspace)
      ? requestedWorkspace : state.threads.length ? workspaceKey(state.threads[0].cwd) : null;
    const restoreCamera = state.workspace !== workspace || restore;
    state.workspace = workspace;
    const savedCamera = restoreCamera ? restoreView() : null;
    renderWorkspaces();
    await loadWorkspace({savedCamera, defaultCamera: restoreCamera, threadId: preferred?.id, turnId, quiet: quiet && !restoreCamera});
  } catch (error) {
    if (quiet) return;
    state.retryCatalog = true;
    if (state.graph.nodes.length) {
      setEmpty('');
      notify('更新会话失败。' + error.message);
    } else {
      setEmpty('读取会话目录失败。' + error.message);
    }
  } finally {
    state.catalogLoading = false;
    updateControls();
  }
}

async function loadWorkspace({savedCamera = null, defaultCamera = false, threadId, turnId, quiet = false} = {}) {
  const generation = ++state.generation;
  const summaries = matchingThreads();
  const previousKey = state.nodeKey;
  const workspace = viewKey();
  const previousSnapshots = mapWorkspace === workspace ? mapSnapshots : new Map();
  state.loading = true;
  if (searchOrigin?.workspace !== viewKey()) {
    searchOrigin = null;
    searchResume = null;
  }
  if (comparePick?.workspace !== viewKey()) comparePick = null;
  if (!quiet) {
    turnSearch.invalidate();
    state.detailOpen = false;
    selectedDetailKey = null;
    setTab('map');
    setEmpty(summaries.length ? '正在读取工作区会话…' : state.archived ? '暂无已归档会话' : '暂无会话可显示');
  }
  if (defaultCamera || !summaries.length) {
    state.graph = {nodes: [], edges: []};
    renderGraph();
  }
  let errors = 0;
  const hydrated = [];
  const snapshots = new Map();
  try {
    for (let index = 0; index < summaries.length; index += 5) {
      const batch = summaries.slice(index, index + 5);
      const page = await Promise.allSettled(batch.map(thread => loadMapSnapshot(thread, previousSnapshots.get(thread.id), quiet)));
      if (generation !== state.generation) return;
      for (const [offset, result] of page.entries()) {
        const id = batch[offset].id;
        const previous = previousSnapshots.get(id);
        const snapshot = result.status === 'fulfilled' ? result.value : quiet && previous;
        if (result.status === 'rejected') errors += 1;
        if (!snapshot) continue;
        if (snapshot !== previous) state.cache.delete('full:' + id);
        snapshots.set(id, snapshot);
        hydrated.push(snapshot.thread);
      }
    }
    mapWorkspace = workspace;
    mapSnapshots = snapshots;
    if (quiet && hydrated.length === state.hydrated.length
        && hydrated.every(thread => previousSnapshots.get(thread.id)?.thread === thread)) {
      renderThreads();
      return;
    }
    if (gesture?.moved) finishGesture();
    const previousSelection = quiet ? selectedNode() : null;
    state.hydrated = hydrated;
    // Keep automatic rows stable when refreshing the catalogue or changing its order.
    const ordered = hydrated.slice().sort((left, right) => left.id.localeCompare(right.id));
    if (quiet) turnSearch.invalidate();
    state.graph = projectGraph(ordered, forkPoints);
    state.threadId = [threadId, state.threadId].find(id => hydrated.some(thread => thread.id === id)) ?? hydrated[0]?.id ?? null;
    if (threadId || !hydrated.some(thread => thread.id === state.focusId)) state.focusId = state.threadId;
    if (threadId && (turnId || !state.graph.nodes.some(node => node.key === previousKey && node.thread.id === threadId))) {
      state.nodeKey = pickNode(threadId, turnId)?.key ?? null;
      if (state.nodeKey) expandAncestors(state.nodeKey);
    } else {
      state.nodeKey = state.graph.nodes.some(node => node.key === previousKey) ? previousKey : pickNode(state.threadId)?.key ?? null;
    }
    const selection = selectedNode();
    if (previousSelection?.key !== selection?.key || previousSelection?.turn !== selection?.turn) selectedDetailKey = null;
    setEmpty(hydrated.length ? '' : errors ? '暂时无法读取这个工作区的会话。' : state.archived ? '暂无已归档会话' : '暂无会话可显示');
    renderGraph({preserveCards: quiet});
    if (savedCamera && (!threadId || state.nodeKey === previousKey)) Object.assign(camera, savedCamera);
    else if (defaultCamera || threadId) locateSelection(defaultCamera);
    updateCamera();
    storeView();
    if (!quiet && errors && hydrated.length) notify(errors + ' 个会话暂时无法读取，可刷新重试。');
  } finally {
    if (generation === state.generation) {
      state.loading = false;
      updateControls();
    }
  }
}

function pickNode(threadId, turnId) {
  const candidates = state.graph.nodes.filter(node => node.thread.id === threadId);
  return candidates.find(node => turnId && node.turn?.id === turnId) ?? candidates.at(-1);
}

function expandAncestors(key) {
  const parents = new Map(state.graph.edges.map(edge => [edge.target, edge.source]));
  for (let parent = parents.get(key); parent; parent = parents.get(parent)) {
    collapsed.delete(parent);
  }
}

function chooseThread(id) {
  closeSidebar();
  const node = pickNode(id);
  if (!node) {
    notify('此会话的轮次暂时无法读取。');
    return;
  }
  state.threadId = id;
  state.focusId = id;
  state.nodeKey = node.key;
  readingOrigin = state.detailOpen ? {key: node.key, focusId: id} : null;
  expandAncestors(node.key);
  requestMap();
  renderGraph();
  locateSelection();
  storeView();
}

function point(node) {
  return positions[node.key] ?? {x: node.x, y: node.y};
}

function placeCard(node, card) {
  const {x, y} = point(node);
  card.style.left = x + 'px';
  card.style.top = y + 'px';
}

function edgeGeometry(start, end) {
  const sx = start.x + CARD_WIDTH;
  const sy = start.y + CARD_HEIGHT / 2;
  const ex = end.x;
  const ey = end.y + CARD_HEIGHT / 2;
  const handle = Math.max(25, Math.abs(ex - sx) * 0.46);
  return ['M', sx, sy, 'C', sx + handle, sy, ex - handle, ey, ex, ey].join(' ');
}

function edgePath(className) {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('class', className);
  return path;
}

function draftPoint(source) {
  return {x: source.x + CARD_WIDTH + 56, y: source.y};
}

function canvasBounds() {
  if (shown.nodes.length <= WINDOWED_CANVAS_THRESHOLD || !viewport.clientWidth || !viewport.clientHeight) return null;
  const margin = 240;
  return {
    left: (-camera.x - margin) / camera.scale,
    right: (viewport.clientWidth - camera.x + margin) / camera.scale,
    top: (-camera.y - margin) / camera.scale,
    bottom: (viewport.clientHeight - camera.y + margin) / camera.scale,
  };
}

function drawEdges(bounds = canvasBounds()) {
  if (state.tab !== 'map') return;
  const edges = bounds ? shown.edges.filter(edge => {
    const start = point(shownNodes.get(edge.source));
    const end = point(shownNodes.get(edge.target));
    const sx = start.x + CARD_WIDTH;
    const ex = end.x;
    const handle = Math.max(25, Math.abs(ex - sx) * 0.46);
    return Math.min(sx, ex - handle) <= bounds.right && Math.max(ex, sx + handle) >= bounds.left
      && Math.min(start.y, end.y) + CARD_HEIGHT / 2 <= bounds.bottom
      && Math.max(start.y, end.y) + CARD_HEIGHT / 2 >= bounds.top;
  }) : shown.edges;
  const visible = new Set(edges);
  for (const [edge, path] of edgeElements) {
    if (visible.has(edge)) continue;
    path.remove();
    edgeElements.delete(edge);
  }
  const added = document.createDocumentFragment();
  for (const edge of edges) {
    let path = edgeElements.get(edge);
    if (!path) {
      path = edgePath(edge.branch ? 'edge is-branch' : 'edge');
      updateEdgePosition(edge, path);
      edgeElements.set(edge, path);
      added.append(path);
    }
    path.classList.toggle('is-reading-path', Boolean(readingPath?.edges.has(edge)));
  }
  edgeLayer.append(added);
  updateDraftEdge();
}

function updateEdgePosition(edge, path) {
  path.setAttribute('d', edgeGeometry(point(shownNodes.get(edge.source)), point(shownNodes.get(edge.target))));
}

function updateDraftEdge() {
  const source = shownNodes.get(followUpAnchor);
  if (source) {
    const start = point(source);
    const end = draftPoint(start);
    draftMount.style.left = end.x + 'px';
    draftMount.style.top = end.y + 'px';
    if (!draftEdge) {
      draftEdge = edgePath('edge is-draft');
      edgeLayer.append(draftEdge);
    }
    draftEdge.setAttribute('d', edgeGeometry(start, end));
  } else if (draftEdge) {
    draftEdge.remove();
    draftEdge = undefined;
  }
}

function toolItems(turn) {
  return (turn?.items ?? []).filter(item => Object.hasOwn(toolLabels, item.type));
}

function richContent(container, text) {
  if (text) appendMarkdown(container, text);
  else container.append(element('p', '', '本轮暂无文字回复。'));
}

function chooseCard(node, inspect = true) {
  readingOrigin = inspect ? {key: node.key, focusId: state.focusId} : null;
  state.nodeKey = node.key;
  state.threadId = node.thread.id;
  state.detailOpen = inspect;
  selectedDetailKey = null;
  if (inspect) closeSidebar();
  const ready = updateSelection();
  renderThreads();
  storeView();
  return ready;
}

function openFollowUp(thread, turn, quote, inline) {
  if (followUpDialog.isOpen()) return;
  const anchor = inline && shown.nodes.find(node => node.thread.id === thread.id && node.canContinue);
  const target = {threadId: thread.id, turnId: turn?.id ?? '', title: threadTitle(thread), quote, demo: state.demo};
  if (!anchor) {
    followUpDialog.open(target);
    return;
  }

  requestMap();
  chooseCard(anchor, false);
  followUpAnchor = anchor.key;
  followUpDialog.open(target, draftMount);
  const draft = draftPoint(point(anchor));
  const margin = 18;
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  const cardWidth = draftMount.offsetWidth;
  const cardHeight = draftMount.offsetHeight;
  if (width > 2 * margin && height > 2 * margin && cardWidth && cardHeight) {
    camera.scale = Math.max(MIN_CAMERA_SCALE, Math.min(camera.scale,
      (width - 2 * margin) / cardWidth, (height - 2 * margin) / cardHeight));
    const x = draft.x * camera.scale;
    const y = draft.y * camera.scale;
    camera.x = Math.max(margin - x, Math.min(camera.x, width - margin - x - cardWidth * camera.scale));
    camera.y = Math.max(margin - y, Math.min(camera.y, height - margin - y - cardHeight * camera.scale));
  }
  updateCamera();
}

function openThreadFollowUp() {
  if (!state.threadFollowUp || state.demo || state.archived || followUpDialog.isOpen()) return;
  followUpDialog.open({
    title: '发送到此地图标签所在的 Codex 会话',
    async send(text) {
      await transport.sendFollowUp(text);
      notify('追问已提交给此会话');
      const workspace = state.workspace;
      for (const delay of [700, 5000]) {
        setTimeout(() => {
          if (state.workspace === workspace && !state.demo && !state.archived && !document.hidden
              && state.tab === 'map' && !state.loading && !document.querySelector('dialog[open]')) {
            loadCatalog({quiet: true});
          }
        }, delay);
      }
    },
  });
}

function followUpAction(thread, turn, source, {className = '', label = '引用追问', title = label, inline = false} = {}) {
  let excerpt = '';
  const control = action(label, className, () => {
    openFollowUp(thread, turn, excerpt || selectedReplyText(source), inline);
    excerpt = '';
  }, title);
  control.addEventListener('pointerdown', () => { excerpt = selectedReplyText(source); });
  return control;
}

function makeCard(node, outgoing) {
  const {key, turn, thread} = node;
  const current = () => shownNodes.get(key) ?? node;
  const card = element('article', 'turn-card' + (node.branch ? ' is-branch' : ''));
  card.dataset.node = key;
  card.setAttribute('aria-label', nodeTitle(node));
  const grip = element('span', 'turn-card__grip', '···');
  grip.setAttribute('aria-hidden', 'true');
  grip.title = '拖动卡片';
  const head = element('div', 'turn-card__head');
  const title = action(preview(nodeTitle(node), 96), 'turn-card__title', () => {
    if (!suppressClick) chooseCard(current());
  }, nodeTitle(node));
  const metadata = element('div', 'turn-card__meta');
  const label = [node.branch ? '分支' : '对话', turn ? '第 ' + node.ordinal + ' 轮' : '等待追问'];
  if (turn && turn.status !== 'completed' && statusLabels[turn.status]) label.push(statusLabels[turn.status]);
  metadata.append(element('span', '', label.join(' · ')));
  const count = toolItems(turn).length;
  if (count) metadata.append(action('工具 ' + count, 'turn-card__tools', async () => {
    await chooseCard(current());
    if (state.nodeKey !== node.key) return;
    const details = get('detail-body').querySelector('details');
    if (details) {
      details.open = true;
      details.scrollIntoView({block: 'nearest'});
    }
  }, '查看 ' + count + ' 项工具活动'));
  head.append(title, metadata);

  const body = element('div', 'turn-card__preview');
  body.tabIndex = 0;
  body.setAttribute('aria-label', '回合回复');
  const answer = turn ? assistantText(turn) : '在 Codex 中打开会话继续。';
  const summary = preview(answer, 160) || '本轮暂无文字回复。';
  function renderPreview() {
    if (body.dataset.loaded) return;
    body.dataset.loaded = 'true';
    body.replaceChildren();
    // Render a useful excerpt in the canvas and keep the full reply in Details.
    richContent(body, answer.slice(0, 12000));
    if (answer.length > 12000 || turn?.truncated) body.append(element('p', 'preview-end', '完整回复请查看详情。'));
    body.scrollTop = previewScroll.get(key) ?? 0;
  }
  body.addEventListener('focus', renderPreview, {once: true});
  body.addEventListener('scroll', () => {
    if (body.dataset.loaded) previewScroll.set(key, body.scrollTop);
  }, {passive: true});
  if (observer) {
    body.textContent = summary;
    body.renderPreview = renderPreview;
    body.releasePreview = () => {
      if (!body.dataset.loaded || body.matches(':focus-within') || selectedReplyText(body)) return;
      previewScroll.set(key, body.scrollTop);
      delete body.dataset.loaded;
      body.textContent = summary;
    };
    observer.observe(body);
  } else renderPreview();

  const footer = element('footer', 'turn-card__foot');
  footer.append(withIcon(action('详情', '', () => showConversation(current())), 'details'));
  if (turn && !state.archived && !node.canContinue) footer.append(followUpAction(thread, turn, body));
  const native = action('Codex', '', () => {
    chooseCard(current(), false);
    openNative(nativeThreadLink(thread.id));
  }, '在 Codex 中打开会话');
  native.disabled = state.demo;
  footer.append(withIcon(native, 'external'));
  const archive = action(state.archived ? '恢复' : '归档', '', () => confirmArchive(current().thread));
  archive.dataset.mutation = 'archive';
  footer.append(withIcon(archive, 'archive'));

  const edges = element('div', 'turn-card__edge-actions');
  const canContinue = node.canContinue && !state.archived;
  if (canContinue) {
    const follow = followUpAction(thread, turn, body, {label: '', title: '添加追问', inline: true});
    edges.append(withIcon(follow, 'plus'));
  }
  if (!canContinue && outgoing) {
    const fold = action(collapsed.has(key) ? '+' : '−', '', () => toggleCollapse(key), collapsed.has(key) ? '展开后续' : '折叠后续');
    fold.setAttribute('aria-expanded', String(!collapsed.has(key)));
    edges.append(fold);
  }
  if (turn && !state.archived && !canContinue && outgoing) {
    const fork = withIcon(action('', '', () => forkAt(current()), '在新对话中分支'), 'branch');
    fork.dataset.mutation = 'fork';
    fork.dataset.unavailable = String(turn.status === 'inProgress');
    edges.append(fork);
  }
  card.append(grip, head, body, footer, edges);
  card.addEventListener('click', event => {
    if (suppressClick || state.panMode || event.target.closest('button, a, .turn-card__grip')) return;
    if (window.getSelection()?.toString()) return;
    chooseCard(current());
  });
  nodeElements.set(key, card);
  placeCard(node, card);
  return card;
}

function withIcon(button, name) {
  const ns = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(ns, 'svg');
  icon.setAttribute('class', 'icon');
  icon.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#i-' + name);
  icon.append(use);
  button.prepend(icon);
  return button;
}

function updateCardSelection(key, card) {
  card.classList.toggle('is-selected', key === state.nodeKey);
  card.classList.toggle('is-reading-path', Boolean(readingPath?.nodeKeys.has(key)));
  card.classList.toggle('is-compare-source', key === comparePick?.key);
  card.querySelector('.turn-card__title').setAttribute('aria-pressed', String(key === state.nodeKey));
}

function removeCanvasCard(key, card) {
  const body = card.querySelector('.turn-card__preview');
  observer?.unobserve(body);
  pendingPreviews.delete(body);
  card.remove();
  nodeElements.delete(key);
}

function paintCanvas() {
  cancelAnimationFrame(canvasFrame);
  canvasFrame = 0;
  if (state.tab !== 'map') return;
  const bounds = canvasBounds();
  const focused = document.activeElement?.closest('[data-node]')?.dataset.node;
  const retained = new Set([focused, state.nodeKey, followUpAnchor, gesture?.node?.key]);
  const live = bounds ? shown.nodes.filter(node => {
    if (retained.has(node.key)) return true;
    const {x, y} = point(node);
    return x <= bounds.right && x + CARD_WIDTH >= bounds.left && y <= bounds.bottom && y + CARD_HEIGHT >= bounds.top;
  }) : shown.nodes;
  const keys = new Set(live.map(node => node.key));
  for (const [key, card] of nodeElements) {
    if (keys.has(key)) continue;
    removeCanvasCard(key, card);
  }
  const added = document.createDocumentFragment();
  for (const node of live) {
    if (nodeElements.has(node.key)) continue;
    const card = makeCard(node, outgoingNodes.has(node.key));
    updateCardSelection(node.key, card);
    added.append(card);
  }
  if (added.childElementCount) {
    nodeLayer.append(added);
    if (state.loading || state.catalogLoading || state.mutation) updateControls();
  }
  drawEdges(bounds);
}

function scheduleCanvasWindow() {
  if (shown.nodes.length > WINDOWED_CANVAS_THRESHOLD && !canvasFrame && state.tab === 'map') canvasFrame = requestAnimationFrame(paintCanvas);
}

function sameCanvasCard(before, after) {
  return before && after && before.key === after.key && before.turn === after.turn
    && before.canContinue === after.canContinue && before.ordinal === after.ordinal
    && before.branch === after.branch && threadTitle(before.thread) === threadTitle(after.thread);
}

function renderGraph({preserveCards = false} = {}) {
  const oldNodes = shownNodes;
  const oldOutgoing = outgoingNodes;
  const graph = state.scope === 'focus' ? focusGraph(state.graph, state.focusId, state.hydrated) : state.graph;
  shown = visibleGraph(graph, collapsed);
  shownNodes = new Map(shown.nodes.map(node => [node.key, node]));
  if (followUpAnchor && !shown.nodes.some(node => node.key === followUpAnchor)) followUpDialog.close();
  if (!shown.nodes.some(node => node.key === state.nodeKey)) {
    state.nodeKey = shown.nodes.findLast(node => node.thread.id === state.threadId)?.key ?? shown.nodes.at(-1)?.key ?? null;
    if (state.nodeKey) state.threadId = selectedNode().thread.id;
    state.detailOpen = false;
  }
  outgoingNodes = new Set(graph.edges.map(edge => edge.source));
  if (preserveCards) {
    for (const [key, card] of nodeElements) {
      const before = oldNodes.get(key);
      const after = shownNodes.get(key);
      if (!sameCanvasCard(before, after) || oldOutgoing.has(key) !== outgoingNodes.has(key)) removeCanvasCard(key, card);
      else if (before.x !== after.x || before.y !== after.y) placeCard(after, card);
    }
  } else {
    observer?.disconnect();
    pendingPreviews.clear();
    nodeElements.clear();
    nodeLayer.replaceChildren();
    edgeElements.clear();
    edgeLayer.replaceChildren();
    draftEdge = undefined;
  }
  paintCanvas();
  get('canvas-title').textContent = state.scope === 'focus' && state.focusId ? threadTitle(threadById(state.focusId) ?? {}) : '会话地图';
  get('canvas-meta').textContent = shown.nodes.length
    ? shown.nodes.filter(node => node.turn).length + ' 个回合 · ' + new Set(shown.nodes.map(node => node.thread.id)).size + ' 个会话' : '';
  get('fit-button').disabled = !shown.nodes.length;
  renderThreads();
  updateSelection();
  updateControls();
}

function toggleCollapse(key) {
  if (collapsed.has(key)) collapsed.delete(key);
  else collapsed.add(key);
  selectedDetailKey = null;
  renderGraph();
  storeView();
  nodeElements.get(key)?.querySelector('[aria-expanded]')?.focus({preventScroll: true});
}

function detailsSection(title, content) {
  const section = element('section', 'detail-section');
  const text = element('div', 'detail-text markdown');
  richContent(text, content);
  section.append(element('h3', 'detail-label', title), text);
  return section;
}

function turnContent(turn) {
  const sections = [
    detailsSection('提问', userText(turn) || '本轮包含附件。'),
    detailsSection('Codex 回复', assistantText(turn)),
  ];
  const tools = toolItems(turn);
  if (!tools.length) return sections;
  const details = element('details', 'detail-tools');
  details.append(element('summary', '', '工具活动（' + tools.length + '）'));
  for (const item of tools) {
    const tool = element('div', 'detail-tool');
    const subject = item.command || item.tool || item.query || item.changes?.map(change => change.path).join('\n');
    tool.append(element('div', 'detail-label', [toolLabels[item.type], statusLabels[item.status]].filter(Boolean).join(' · ')));
    if (subject) tool.append(element('pre', '', subject));
    if (item.aggregatedOutput) tool.append(element('pre', '', item.aggregatedOutput));
    details.append(tool);
  }
  return [...sections, details];
}

function updateReadingNavigation(node) {
  readingPath = node ? readingNavigation(state.graph, node.key, readingChoices) : null;
  viewport.classList.toggle('has-reading-path', Boolean(readingPath));
  get('detail-reading-nav').hidden = !node;
  get('reading-prev').disabled = !readingPath?.previous;
  get('reading-next').disabled = !readingPath?.next;
  get('reading-origin').hidden = !node || !readingOrigin || readingOrigin.key === node.key
    || !state.graph.nodes.some(candidate => candidate.key === readingOrigin.key);
  const branch = get('reading-branch');
  const routes = readingPath?.choices ?? [];
  get('reading-branch-choice').hidden = routes.length < 2;
  branch.replaceChildren(...(routes.length < 2 ? [] : routes.map(({node: step}) => {
    const label = step.thread.id === node.thread.id ? '当前会话' : threadTitle(step.thread);
    const suffix = step.turn ? ' · 第 ' + step.ordinal + ' 轮 · ' + preview(nodeTitle(step), 32) : ' · 等待追问';
    const option = element('option', '', label + suffix);
    option.value = step.key;
    return option;
  })));
  if (routes.length > 1) branch.value = readingPath.next.node.key;
}

function readCard(node, focusId = state.focusId) {
  if (!node) return;
  const control = document.activeElement;
  const redraw = state.focusId !== focusId || !shown.nodes.some(candidate => candidate.key === node.key);
  state.focusId = focusId;
  if (redraw) {
    if (state.scope === 'focus' && !focusGraph(state.graph, state.focusId, state.hydrated).nodes.some(candidate => candidate.key === node.key)) {
      state.focusId = node.thread.id;
    }
    expandAncestors(node.key);
  }
  state.nodeKey = node.key;
  state.threadId = node.thread.id;
  state.detailOpen = true;
  if (redraw) renderGraph();
  else {
    updateSelection();
    renderThreads();
  }
  storeView();
  if (control?.disabled || control?.closest('[hidden]')) {
    const target = [get('reading-next'), get('reading-prev')].find(button => !button.disabled) ?? get('detail-title');
    target.focus({preventScroll: true});
  }
}

function openTurnSearch(resume = null) {
  if (state.loading || state.catalogLoading || state.mutation || document.querySelector('dialog[open]')) return;
  setMenu(false);
  setZoomMenu(false);
  stopWheelZoom();
  if (!resume) {
    searchOrigin = {
      workspace: viewKey(), camera: {...camera}, scope: state.scope, focusId: state.focusId,
      threadId: state.threadId, key: state.nodeKey, detailOpen: state.detailOpen,
      readingOrigin, collapsed: new Set(collapsed),
    };
    searchResume = null;
    updateMapActions(selectedNode());
  }
  turnSearch.show(state.graph, {
    threadId: state.threadId,
    focused: state.scope === 'focus',
    missing: matchingThreads().length - state.hydrated.length,
    resume,
  });
}

function locateTurn(node) {
  closeSidebar();
  readingOrigin = {key: node.key, focusId: state.focusId};
  readCard(node);
  readingOrigin.focusId = state.focusId;
  locateSelection();
  get('detail-title').focus({preventScroll: true});
  storeView();
}

function selectSearchResult(key, resume) {
  const node = state.graph.nodes.find(candidate => candidate.key === key);
  if (!node) {
    notify('这个轮次已更新，请重新搜索。');
    return;
  }
  searchResume = resume;
  locateTurn(node);
}

function restoreSearchMap() {
  const origin = searchOrigin;
  if (!origin || origin.workspace !== viewKey()) return;
  searchOrigin = null;
  searchResume = null;
  state.scope = origin.scope;
  state.focusId = origin.focusId;
  state.threadId = origin.threadId;
  state.nodeKey = origin.key;
  state.detailOpen = origin.detailOpen;
  readingOrigin = origin.readingOrigin;
  collapsed.clear();
  for (const key of origin.collapsed) collapsed.add(key);
  Object.assign(camera, origin.camera);
  renderGraph();
  updateCamera();
  (state.detailOpen ? get('detail-title') : nodeElements.get(state.nodeKey)?.querySelector('.turn-card__title'))?.focus({preventScroll: true});
  storeView();
}

const bookmarkScope = () => JSON.stringify([state.demo ? 'demo' : 'live', state.workspace]);
const workspaceBookmarks = () => Array.isArray(layout.bookmarks[bookmarkScope()]) ? layout.bookmarks[bookmarkScope()] : [];

function updateBookmarks(items) {
  layout.bookmarks[bookmarkScope()] = items;
  writeWorkspaceLayout(layout);
  updateMapActions(selectedNode());
}

function showBookmarks() {
  if (state.loading || state.catalogLoading || document.querySelector('dialog[open]')) return;
  const dialog = get('bookmark-dialog');
  renderBookmarks();
  dialog.showModal();
}

function renderBookmarks() {
  const dialog = get('bookmark-dialog');
  const items = workspaceBookmarks();
  get('bookmark-empty').hidden = items.length > 0;
  get('bookmark-list').replaceChildren(...items.map(item => {
    const node = state.graph.nodes.find(candidate => candidate.key === item.key);
    const row = element('li', 'bookmark-row');
    const open = action('', 'bookmark-row__open', () => {
      if (!node) return;
      dialog.close();
      locateTurn(node);
    });
    open.append(element('span', 'bookmark-row__title', node ? preview(nodeTitle(node), 110) : item.title),
      element('span', 'bookmark-row__meta', node ? threadTitle(node.thread) + ' · 第 ' + node.ordinal + ' 轮' : '当前列表中找不到该轮次'));
    open.disabled = !node;
    const remove = action('取消收藏', 'button button--quiet bookmark-row__remove', () => {
      updateBookmarks(workspaceBookmarks().filter(saved => saved.key !== item.key));
      renderBookmarks();
      (get('bookmark-list').querySelector('.bookmark-row__remove') ?? get('bookmark-close')).focus();
    });
    row.append(open, remove);
    return row;
  }));
}

function clearComparePick() {
  comparePick = null;
  updateMapActions(selectedNode());
}

function pickCompareEndpoint(node) {
  if (!node?.turn) return;
  if (!comparePick) {
    comparePick = {key: node.key, workspace: viewKey()};
    updateMapActions(node);
    return;
  }
  if (comparePick.key === node.key) {
    clearComparePick();
    return;
  }
  const endpoints = endpointComparison(state.graph, comparePick.key, node.key);
  clearComparePick();
  if (!endpoints) return;
  comparison.show(endpoints, {demo: state.demo, threads: state.archived ? [] : matchingThreads(), fixedRoutes: true});
}

function updateMapActions(node) {
  const showingDetail = Boolean(node && state.detailOpen && state.tab === 'map');
  const hasSearch = Boolean(searchResume && searchOrigin?.workspace === viewKey());
  get('return-search').hidden = !showingDetail || !hasSearch;
  get('return-search-map').hidden = !showingDetail || !hasSearch;
  const bookmark = get('bookmark-toggle');
  const saved = Boolean(node && workspaceBookmarks().some(item => item.key === node.key));
  bookmark.hidden = !showingDetail || !node?.turn;
  bookmark.setAttribute('aria-pressed', String(saved));
  bookmark.setAttribute('aria-label', saved ? '取消收藏' : '收藏轮次');
  bookmark.title = saved ? '取消收藏' : '收藏轮次';
  bookmark.querySelector('span').textContent = saved ? '已收藏' : '收藏轮次';
  const first = comparePick && state.graph.nodes.find(candidate => candidate.key === comparePick.key);
  if (!first) comparePick = null;
  for (const card of nodeLayer.querySelectorAll('.is-compare-source')) card.classList.toggle('is-compare-source', card.dataset.node === comparePick?.key);
  nodeElements.get(comparePick?.key)?.classList.add('is-compare-source');
  const compare = get('compare-pick');
  compare.hidden = !showingDetail || !node?.turn;
  compare.textContent = !first ? '选作对照' : first.key === node?.key ? '取消选择' : '与已选轮次对照';
  get('compare-pick-banner').hidden = !first || state.tab !== 'map';
  if (first) {
    const label = get('compare-pick-label');
    label.textContent = '选择另一轮进行对照 · 已选第 ' + first.ordinal + ' 轮';
    label.title = nodeTitle(first);
  }
}

function rememberReadingBranch(source, target) {
  readingChoices.set(source, target);
  layout.readingChoices = Object.fromEntries(readingChoices);
}

get('reading-prev').addEventListener('click', () => {
  const previous = readingPath?.previous;
  if (!previous) return;
  if (previous.edge.branch) rememberReadingBranch(previous.node.key, state.nodeKey);
  readCard(previous.node);
});
get('reading-next').addEventListener('click', () => readCard(readingPath?.next?.node));
get('reading-branch').addEventListener('change', event => {
  const next = readingPath?.choices.find(choice => choice.node.key === event.target.value);
  if (!next) return;
  rememberReadingBranch(state.nodeKey, next.node.key);
  readCard(next.node);
});
get('reading-origin').addEventListener('click', () => {
  if (!readingOrigin) return;
  const node = state.graph.nodes.find(candidate => candidate.key === readingOrigin.key);
  readCard(node, readingOrigin.focusId);
});

async function updateSelection() {
  const node = selectedNode();
  const panel = get('detail-panel');
  panel.hidden = !node || !state.detailOpen || state.tab !== 'map';
  panel.classList.toggle('is-open', !panel.hidden);
  updateReadingNavigation(panel.hidden ? null : node);
  for (const [key, card] of nodeElements) updateCardSelection(key, card);
  drawEdges();
  scheduleCanvasWindow();
  get('view-chat').disabled = !currentThread();
  get('details-tab').disabled = !currentThread();
  get('compare-branches').hidden = panel.hidden || !branchComparison(state.graph, node.key);
  updateMapActions(node);
  if (panel.hidden) return;
  get('detail-title').textContent = nodeTitle(node);
  get('detail-meta').textContent = node.turn ? '第 ' + node.ordinal + ' 轮' : '等待追问';
  const body = get('detail-body');
  const open = get('open-button');
  open.hidden = state.demo;
  open.href = nativeThreadLink(node.thread.id);
  const fork = get('fork-button');
  fork.hidden = !node.turn || state.archived;
  fork.disabled = node.turn?.status === 'inProgress' || Boolean(state.mutation);
  const collapse = get('collapse-button');
  collapse.hidden = !state.graph.edges.some(edge => edge.source === node.key);
  collapse.querySelector('span').textContent = collapsed.has(node.key) ? '展开后续' : '折叠后续';
  const follow = panel.querySelector('[data-detail-follow-up]');
  if (!node.canContinue || state.archived) follow?.remove();
  else if (follow?.dataset.detailFollowUp !== node.key) {
    follow?.remove();
    const action = followUpAction(node.thread, node.turn, body, {className: 'button button--outline', label: '继续追问', inline: true});
    action.dataset.detailFollowUp = node.key;
    panel.querySelector('.detail-panel__actions').prepend(action);
  }
  if (selectedDetailKey === node.key) return;
  selectedDetailKey = node.key;
  const request = ++detailRequest;
  body.replaceChildren(element('p', 'detail-empty', node.turn ? '正在读取完整回合…' : '此会话还没有独立回合。'));
  body.scrollTop = 0;
  if (!node.turn) return;
  try {
    const turn = await loadFullTurn(node);
    if (request !== detailRequest || selectedDetailKey !== node.key) return;
    body.replaceChildren(...turnContent(turn));
  } catch (error) {
    if (request !== detailRequest || selectedDetailKey !== node.key) return;
    selectedDetailKey = null;
    body.replaceChildren(element('p', 'detail-empty', '读取回合失败。' + error.message),
      action('重试', 'button button--outline', updateSelection));
  }
}

function closeSidebar() {
  get('sidebar').classList.remove('is-open');
  get('threads-button').setAttribute('aria-expanded', 'false');
}

function closeDetail() {
  state.detailOpen = false;
  updateSelection();
  nodeElements.get(state.nodeKey)?.querySelector('.turn-card__title').focus({preventScroll: true});
}

function setTab(tab) {
  state.tab = tab;
  const map = tab === 'map';
  if (!map) {
    if (followUpAnchor) followUpDialog.close();
    stopWheelZoom();
    finishGesture();
    setMenu(false);
    setZoomMenu(false);
  }
  viewport.hidden = !map;
  get('conversation-view').hidden = map;
  viewport.parentElement.querySelector('.canvas__footer').hidden = !map;
  get('map-tab').setAttribute('aria-selected', String(map));
  get('details-tab').setAttribute('aria-selected', String(!map));
  updateSelection();
}

function requestMap() {
  if (state.tab === 'map') return;
  setTab('map');
  updateCamera();
  nodeElements.get(state.nodeKey)?.querySelector('.turn-card__title')?.focus({preventScroll: true});
}

async function showConversation(node = selectedNode()) {
  const summary = node?.thread ?? currentThread();
  if (!summary) return;
  if (node) chooseCard(node, false);
  const request = ++conversationRequest;
  const body = get('conversation-body');
  get('conversation-title').textContent = threadTitle(summary);
  get('conversation-meta').textContent = '';
  body.replaceChildren(element('p', 'detail-empty', '正在读取完整会话…'));
  setTab('details');
  try {
    const thread = await loadThread(summary, 'full');
    if (request !== conversationRequest || state.tab !== 'details') return;
    const turns = (thread.turns ?? []).filter(isVisibleTurn);
    const index = turns.findIndex(turn => turn.id === node?.turn?.id);
    const anchor = index < 0 ? Math.max(0, turns.length - 1) : index;
    state.historyStart = Math.floor(anchor / 24) * 24;
    renderConversation(thread, turns, anchor);
  } catch (error) {
    if (request !== conversationRequest || state.tab !== 'details') return;
    body.replaceChildren(element('p', 'detail-empty', '读取会话失败。' + error.message),
      action('重试', 'button button--outline', () => showConversation(node)));
  }
}

function renderConversation(thread, turns, anchor) {
  get('conversation-title').textContent = threadTitle(thread);
  get('conversation-meta').textContent = folderName(thread.cwd) + ' · ' + turns.length + ' 个回合';
  const body = get('conversation-body');
  const start = state.historyStart;
  const turnsOnPage = turns.slice(start, start + 24);
  const sections = turnsOnPage.map((turn, index) => {
    const number = start + index;
    const active = number === anchor;
    const section = element('section', 'conversation-turn' + (active ? ' is-active' : ''));
    section.dataset.turn = turn.id;
    const heading = element('h3', 'conversation-turn__title', '第 ' + (number + 1) + ' 轮');
    heading.tabIndex = -1;
    if (active) heading.setAttribute('aria-current', 'true');
    const content = turnContent(turn);
    section.append(heading, ...content);
    if (!state.archived) {
      const footer = element('div', 'conversation-pagination');
      const last = number === turns.length - 1;
      footer.append(followUpAction(thread, turn, content[1].querySelector('.detail-text'), {
        className: 'button button--outline', label: last ? '继续追问' : '引用追问', inline: last,
      }));
      section.append(footer);
    }
    return section;
  });
  const pageButtons = element('div', 'conversation-pagination');
  for (const [label, offset, enabled] of [
    ['更早的回合', -24, start > 0], ['更近的回合', 24, start + 24 < turns.length],
  ]) {
    if (enabled) pageButtons.append(action(label, 'button button--outline', () => {
      state.historyStart += offset;
      renderConversation(thread, turns, state.historyStart);
    }));
  }
  if (!sections.length) sections.push(element('p', 'detail-empty', '此会话还没有对话轮次。'));
  body.replaceChildren(...(pageButtons.childElementCount ? [pageButtons, ...sections] : sections));
  const target = body.querySelector('.conversation-turn.is-active');
  if (target) {
    body.scrollTop = target.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 12;
    target.querySelector('h3').focus({preventScroll: true});
  } else body.scrollTop = 0;
}

function showNativeLink(url) {
  const dialog = element('dialog');
  const form = element('form');
  form.method = 'dialog';
  const label = element('label', '', '复制链接');
  const input = element('input');
  input.type = 'text';
  input.readOnly = true;
  input.value = url;
  input.size = 32;
  input.style.maxWidth = '100%';
  label.append(element('br'), input);
  const close = element('button', 'button button--quiet', '关闭');
  close.type = 'submit';
  form.append(label, close);
  dialog.append(form);
  dialog.addEventListener('close', () => dialog.remove(), {once: true});
  document.body.append(dialog);
  dialog.showModal();
  input.focus();
  input.select();
}

async function requestNativeLink(url) {
  storeView();
  if (!transport) {
    window.location.href = url;
    return false;
  }
  await transport.openLink(url);
  return true;
}

async function openNative(url) {
  try {
    await requestNativeLink(url);
  } catch {
    showNativeLink(url);
  }
}

function updateCamera(persist = true) {
  world.style.transform = 'translate(' + camera.x + 'px, ' + camera.y + 'px) scale(' + camera.scale + ')';
  const percentage = Math.round(camera.scale * 100) + '%';
  if (displayedZoom !== percentage) {
    displayedZoom = percentage;
    get('zoom-level').textContent = percentage;
    get('reset-zoom').setAttribute('aria-label', '缩放选项，当前 ' + percentage);
  }
  const zoomIn = get('zoom-in');
  const zoomOut = get('zoom-out');
  if (zoomIn.disabled !== (camera.scale >= MAX_CAMERA_SCALE)) zoomIn.disabled = camera.scale >= MAX_CAMERA_SCALE;
  if (zoomOut.disabled !== (camera.scale <= MIN_CAMERA_SCALE)) zoomOut.disabled = camera.scale <= MIN_CAMERA_SCALE;
  if (persist) {
    clearTimeout(viewTimer);
    viewTimer = setTimeout(storeView, 200);
  }
  scheduleCanvasWindow();
}

function locateSelection(resetScale = false) {
  stopWheelZoom();
  const node = shown.nodes.find(node => node.key === state.nodeKey)
    ?? shown.nodes.findLast(node => node.thread.id === state.threadId);
  if (!node || !viewport.clientWidth) return;
  const {x, y} = point(node);
  if (resetScale) camera.scale = Math.max(MIN_CAMERA_SCALE, Math.min(1, (viewport.clientWidth - 44) / CARD_WIDTH));
  camera.x = viewport.clientWidth / 2 - (x + CARD_WIDTH / 2) * camera.scale;
  camera.y = viewport.clientHeight / 2 - (y + CARD_HEIGHT / 2) * camera.scale;
  updateCamera();
}

function fit(nodes = shown.nodes) {
  stopWheelZoom();
  if (!nodes.length || !viewport.clientWidth || !viewport.clientHeight) return;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    const {x, y} = point(node);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + CARD_WIDTH);
    maxY = Math.max(maxY, y + CARD_HEIGHT);
  }
  const width = maxX - minX;
  const height = maxY - minY;
  const margin = viewport.clientWidth < 450 ? 32 : 100;
  camera.scale = Math.max(MIN_CAMERA_SCALE, Math.min(1, (viewport.clientWidth - margin) / width, (viewport.clientHeight - margin) / height));
  camera.x = Math.max(margin / 2, (viewport.clientWidth - width * camera.scale) / 2) - minX * camera.scale;
  camera.y = Math.max(margin / 2, (viewport.clientHeight - height * camera.scale) / 2) - minY * camera.scale;
  updateCamera();
}

function zoom(factor, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
  stopWheelZoom();
  const scale = Math.min(MAX_CAMERA_SCALE, Math.max(MIN_CAMERA_SCALE, camera.scale * factor));
  camera.x = x - (x - camera.x) * scale / camera.scale;
  camera.y = y - (y - camera.y) * scale / camera.scale;
  camera.scale = scale;
  updateCamera();
}

function setPanMode(active) {
  state.panMode = active;
  viewport.classList.toggle('is-pan-mode', active);
  get('select-tool').setAttribute('aria-pressed', String(!active));
  get('pan-tool').setAttribute('aria-pressed', String(active));
}

let spacePan = false;
let spacePanUsed = false;
let wheelFrame = 0;
let wheelExponent = 0;
let wheelAnchor;
let wheelPanX = 0;
let wheelPanY = 0;
let wheelIdleTimer;

function stopWheelZoom() {
  cancelAnimationFrame(wheelFrame);
  wheelFrame = 0;
  wheelExponent = 0;
  wheelPanX = 0;
  wheelPanY = 0;
}

function schedulePreviewPaint() {
  if (previewFrame || !pendingPreviews.size || gesture?.moved || wheelIdleTimer) return;
  previewFrame = requestAnimationFrame(() => {
    previewFrame = 0;
    if (gesture?.moved || wheelIdleTimer) return;
    let rendered = 0;
    for (const [body, visible] of pendingPreviews) {
      pendingPreviews.delete(body);
      if (!body.isConnected) continue;
      if (visible) {
        body.renderPreview();
        rendered += 1;
        if (rendered === 3) break;
      } else body.releasePreview();
    }
    schedulePreviewPaint();
  });
}

viewport.addEventListener('pointerdown', event => {
  if (gesture || (event.button !== 0 && event.button !== 1)) return;
  if (event.target.closest('.follow-up-placement')) return;
  const card = event.target.closest('[data-node]');
  const temporaryPan = spacePan || event.button === 1;
  if (!temporaryPan && event.target.closest('.turn-card__foot, .turn-card__edge-actions, .turn-card__tools, a')) return;
  const pan = state.panMode || temporaryPan;
  if (!pan && card && !event.target.closest('.turn-card__grip, .turn-card__head')) return;
  if (pan || event.target.closest('.turn-card__grip')) event.preventDefault();
  if (spacePan) spacePanUsed = true;
  stopWheelZoom();
  const node = pan ? null : shownNodes.get(card?.dataset.node);
  gesture = {
    id: event.pointerId, x: event.clientX, y: event.clientY, node,
    origin: node ? {...point(node)} : {...camera},
    previousPosition: node ? positions[node.key] : undefined,
    moved: false,
  };
});

window.addEventListener('pointermove', event => {
  if (gesture?.id !== event.pointerId) return;
  const dx = event.clientX - gesture.x;
  const dy = event.clientY - gesture.y;
  if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
  if (!gesture.moved) {
    viewport.setPointerCapture(event.pointerId);
    gesture.moved = true;
    viewport.classList.add('is-panning');
    if (gesture.node) {
      gesture.edges = shown.edges.filter(edge => edge.source === gesture.node.key || edge.target === gesture.node.key);
      nodeElements.get(gesture.node.key)?.classList.add('is-dragging');
    }
  }
  gesture.delta = {x: dx, y: dy};
  if (!gestureFrame) gestureFrame = requestAnimationFrame(applyGesture);
});

function applyGesture() {
  cancelAnimationFrame(gestureFrame);
  gestureFrame = 0;
  const {node, origin, delta, edges} = gesture;
  if (node) {
    const x = delta.x / camera.scale;
    const y = delta.y / camera.scale;
    positions[node.key] = {x: origin.x + x, y: origin.y + y};
    const card = nodeElements.get(node.key);
    if (card) card.style.transform = 'translate3d(' + x + 'px, ' + y + 'px, 0)';
    for (const edge of edges) {
      const path = edgeElements.get(edge);
      if (path && shownNodes.has(edge.source) && shownNodes.has(edge.target)) updateEdgePosition(edge, path);
    }
    if (followUpAnchor === node.key) updateDraftEdge();
  } else {
    camera.x = origin.x + delta.x;
    camera.y = origin.y + delta.y;
    updateCamera(false);
  }
}

function finishGesture({revert = false} = {}) {
  const finished = gesture;
  if (!finished) return;
  if (gestureFrame) {
    if (!revert) applyGesture();
    else {
      cancelAnimationFrame(gestureFrame);
      gestureFrame = 0;
    }
  }
  gesture = undefined;
  viewport.classList.remove('is-panning');
  if (viewport.hasPointerCapture(finished.id)) viewport.releasePointerCapture(finished.id);
  if (finished.moved) {
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    if (finished.node) {
      const key = finished.node.key;
      if (revert) {
        if (finished.previousPosition) positions[key] = finished.previousPosition;
        else delete positions[key];
      }
      const card = nodeElements.get(key);
      if (card) {
        placeCard(finished.node, card);
        card.style.transform = '';
        card.classList.remove('is-dragging');
      }
      for (const edge of finished.edges) {
        const path = edgeElements.get(edge);
        if (path && shownNodes.has(edge.source) && shownNodes.has(edge.target)) updateEdgePosition(edge, path);
      }
      drawEdges();
    } else if (revert) {
      Object.assign(camera, finished.origin);
      updateCamera();
    }
    storeView();
  }
  schedulePreviewPaint();
}

function endGesture(event) {
  if (gesture?.id === event.pointerId) finishGesture();
}

window.addEventListener('pointerup', endGesture);
window.addEventListener('pointercancel', endGesture);
viewport.addEventListener('lostpointercapture', endGesture);
viewport.addEventListener('auxclick', event => {
  if (event.button === 1) event.preventDefault();
});
window.addEventListener('blur', () => {
  spacePan = false;
  spacePanUsed = false;
  stopWheelZoom();
  finishGesture({revert: document.hidden});
});
viewport.addEventListener('wheel', event => {
  if (event.target.closest('.follow-up-placement')) return;
  const modified = event.ctrlKey || event.metaKey;
  if (!modified && !state.panMode && event.target.closest('.turn-card__preview')) return;
  event.preventDefault();
  if (gesture) return;
  clearTimeout(wheelIdleTimer);
  wheelIdleTimer = setTimeout(() => {
    wheelIdleTimer = undefined;
    schedulePreviewPaint();
  }, 120);
  const {wheelMode, wheelSpeed} = document.documentElement.dataset;
  const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
  const dx = event.deltaX * units;
  const dy = event.deltaY * units;
  if (modified || wheelMode === 'zoom') {
    const rect = viewport.getBoundingClientRect();
    wheelAnchor = {x: event.clientX - rect.left, y: event.clientY - rect.top};
    const speed = {slow: 0.0015, normal: 0.003, fast: 0.0045}[wheelSpeed] ?? 0.003;
    wheelExponent -= dy * speed;
    if (!wheelFrame) wheelFrame = requestAnimationFrame(() => {
      const factor = Math.exp(wheelExponent);
      wheelFrame = 0;
      wheelExponent = 0;
      zoom(factor, wheelAnchor.x, wheelAnchor.y);
    });
  } else {
    wheelPanX -= event.shiftKey ? dy || dx : dx;
    wheelPanY -= event.shiftKey ? 0 : dy;
    if (!wheelFrame) wheelFrame = requestAnimationFrame(() => {
      camera.x += wheelPanX;
      camera.y += wheelPanY;
      stopWheelZoom();
      updateCamera();
    });
  }
}, {passive: false});

async function forkAt(node) {
  if (!node?.turn || node.turn.status === 'inProgress' || state.mutation || state.loading || state.archived) return;
  state.mutation = 'fork';
  updateControls();
  let child;
  try {
    if (state.demo) {
      const cut = node.thread.turns.findIndex(turn => turn.id === node.turn.id);
      child = {
        id: 'demo-fork-' + (globalThis.crypto?.randomUUID?.() ?? String(Date.now())),
        name: threadTitle(node.thread) + ' · 分支', cwd: node.thread.cwd, forkedFromId: node.thread.id,
        updatedAt: Date.now() / 1000, turns: node.thread.turns.slice(0, cut + 1),
      };
      demoCatalog.unshift(child);
    } else {
      const result = transport ? await transport.forkThread(node.thread.id, node.turn.id)
        : await api('threads/' + encodeURIComponent(node.thread.id) + '/fork', {turnId: node.turn.id});
      child = result.thread;
      const turnId = result.forkedFromTurnId ?? node.turn.id;
      forkPoints[child.id] = result.inheritedTurnCount == null ? turnId : {turnId, inheritedTurnCount: result.inheritedTurnCount};
    }
    collapsed.delete(node.key);
    writeWorkspaceLayout(layout);
  } catch (error) {
    notify('创建分支失败。' + error.message);
  } finally {
    state.mutation = null;
    updateControls();
  }
  if (child) {
    requestMap();
    await loadCatalog({threadId: child.id, quiet: true});
    notify('已从选中回合创建分支');
  }
}

function confirmArchive(thread) {
  if (state.loading || state.catalogLoading || state.mutation) return;
  archiveTarget = thread;
  const restoring = state.archived;
  const verb = restoring ? '恢复' : '归档';
  get('archive-heading').textContent = verb + '会话';
  get('archive-target').textContent = threadTitle(thread);
  get('archive-message').textContent = restoring ? '会话将重新显示在默认地图和列表中。' : '会话将从默认地图和列表移出，可在「已归档」中恢复。';
  get('archive-confirm').textContent = verb;
  get('archive-dialog').showModal();
}

async function submitArchive() {
  const thread = archiveTarget;
  if (!thread || state.mutation) return;
  get('archive-dialog').close();
  const restoring = state.archived;
  const verb = restoring ? '恢复' : '归档';
  state.mutation = 'archive';
  updateControls();
  let changed = false;
  try {
    if (state.demo) {
      if (restoring) demoArchived.delete(thread.id);
      else demoArchived.add(thread.id);
    } else if (transport) {
      await (restoring ? transport.unarchiveThread(thread.id) : transport.archiveThread(thread.id));
    } else {
      await api('threads/' + encodeURIComponent(thread.id) + (restoring ? '/unarchive' : '/archive'), {});
    }
    changed = true;
  } catch (error) {
    notify(verb + '失败。' + error.message);
  } finally {
    state.mutation = null;
    updateControls();
  }
  if (changed) {
    await loadCatalog();
    notify('已' + verb + '会话');
  }
}

function switchScope(scope) {
  if (state.scope === scope) return;
  if (scope === 'focus' && !state.focusId) return;
  state.scope = scope;
  state.detailOpen = false;
  requestMap();
  renderGraph();
  storeView();
}

function setMenu(open) {
  if (open) setZoomMenu(false);
  get('map-menu').hidden = !open;
  get('map-more').setAttribute('aria-expanded', String(open));
}

function selectedVisibleCard() {
  return shown.nodes.find(node => node.key === state.nodeKey);
}

function fitSelected() {
  const node = selectedVisibleCard();
  if (node) fit([node]);
}

function menuButtons(menu) {
  return [...menu.querySelectorAll('button:not(:disabled):not([hidden])')];
}

function installMenuKeys(trigger, menu, setOpen) {
  trigger.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    setOpen(true);
    const buttons = menuButtons(menu);
    (event.key === 'ArrowDown' ? buttons[0] : buttons.at(-1))?.focus();
  });
  menu.addEventListener('keydown', event => {
    const buttons = menuButtons(menu);
    const index = buttons.indexOf(document.activeElement);
    if (!buttons.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home') buttons[0].focus();
    else if (event.key === 'End') buttons.at(-1).focus();
    else {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      buttons[(index + step + buttons.length) % buttons.length].focus();
    }
  });
  menu.addEventListener('focusout', event => {
    const next = event.relatedTarget;
    if (next && next !== trigger && !menu.contains(next)) setOpen(false);
  });
}

function resetZoom() {
  zoom(1 / camera.scale);
}

function setZoomMenu(open) {
  if (open) {
    setMenu(false);
    get('zoom-fit-scope').disabled = !shown.nodes.length;
    get('zoom-fit-card').disabled = !selectedVisibleCard();
  }
  get('zoom-menu').hidden = !open;
  get('reset-zoom').setAttribute('aria-expanded', String(open));
}

function createZoomMenu() {
  const trigger = get('reset-zoom');
  const menu = element('div', 'canvas__menu');
  menu.id = 'zoom-menu';
  menu.hidden = true;
  menu.style.top = 'auto';
  menu.style.bottom = 'calc(100% + 5px)';
  menu.setAttribute('aria-label', '缩放选项');
  menu.setAttribute('role', 'group');
  const choices = [
    ['zoom-reset', '恢复 100%', resetZoom],
    ['zoom-fit-scope', '适配当前范围', () => fit()],
    ['zoom-fit-card', '适配选中卡片', fitSelected],
  ];
  for (const [id, label, apply] of choices) {
    const button = action(label, 'button button--quiet', () => {
      setZoomMenu(false);
      apply();
      trigger.focus();
    });
    button.id = id;
    menu.append(button);
  }
  trigger.closest('.canvas__group').append(menu);
  trigger.title = '缩放选项';
  trigger.setAttribute('aria-label', '缩放选项');
  trigger.setAttribute('aria-controls', menu.id);
  trigger.setAttribute('aria-expanded', 'false');
  trigger.addEventListener('click', () => {
    setZoomMenu(menu.hidden);
    if (!menu.hidden) menuButtons(menu)[0]?.focus();
  });
  installMenuKeys(trigger, menu, setZoomMenu);
}

function showShortcutHelp() {
  const dialog = element('dialog', 'archive-dialog');
  const heading = element('h2', '', '画布快捷键');
  heading.id = 'canvas-shortcut-heading';
  dialog.setAttribute('aria-labelledby', heading.id);
  const shortcuts = [
    ['V / H', '选择阅读 / 平移模式'],
    ['空格 + 左键 / 中键', '拖动画布'],
    ['+ / − / 0', '中心缩放 / 恢复 100%'],
    ['Shift + 1 / 2', '适配当前范围 / 选中卡片'],
    ['F', '居中选中卡片或当前会话末轮'],
    ['Ctrl / ⌘ + Shift + F', '搜索轮次'],
    ['?', '打开快捷键帮助'],
    ['Esc', '取消拖动，或关闭菜单、弹窗和详情'],
  ];
  const list = element('ul');
  list.style.paddingLeft = '1.2em';
  for (const [keys, label] of shortcuts) {
    const row = element('li');
    row.append(element('kbd', '', keys), document.createTextNode('　' + label));
    list.append(row);
  }
  const footer = element('div', 'archive-dialog__actions');
  footer.append(action('关闭', 'button button--outline', () => dialog.close()));
  dialog.append(heading, list, footer);
  dialog.addEventListener('close', () => dialog.remove(), {once: true});
  document.body.append(dialog);
  dialog.showModal();
}

function applySwitchOffset(offset = layout.switchOffset) {
  const target = get('view-switch');
  const bounds = target.getBoundingClientRect();
  const [oldX = 0, oldY = 0] = target.style.translate.match(/-?[\d.]+/g)?.map(Number) ?? [];
  const minX = oldX - bounds.left;
  const minY = oldY - bounds.top;
  const maxX = Math.max(minX, oldX + window.innerWidth - bounds.right);
  const maxY = Math.max(minY, oldY + window.innerHeight - bounds.bottom);
  const x = Math.max(minX, Math.min(maxX, offset.x));
  const y = Math.max(minY, Math.min(maxY, offset.y));
  target.style.translate = x + 'px ' + y + 'px';
  return {x, y};
}

function installSwitchDrag() {
  const grip = get('view-switch-grip');
  grip.title = '拖动或按方向键移动切换器，双击复位';
  grip.setAttribute('aria-label', grip.title);
  grip.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown');
  let drag;
  grip.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    grip.setPointerCapture(event.pointerId);
    drag = {id: event.pointerId, x: event.clientX, y: event.clientY, offset: applySwitchOffset()};
  });
  grip.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    layout.switchOffset = applySwitchOffset({
      x: drag.offset.x + event.clientX - drag.x,
      y: drag.offset.y + event.clientY - drag.y,
    });
  });
  function finish(event) {
    if (drag?.id !== event.pointerId) return;
    drag = undefined;
    writeWorkspaceLayout(layout);
  }
  grip.addEventListener('pointerup', finish);
  grip.addEventListener('pointercancel', finish);
  grip.addEventListener('dblclick', () => {
    layout.switchOffset = {x: 0, y: 0};
    applySwitchOffset();
    writeWorkspaceLayout(layout);
  });
  grip.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const direction = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]}[event.key];
    if (!direction) return;
    event.preventDefault();
    const offset = applySwitchOffset();
    layout.switchOffset = applySwitchOffset({x: offset.x + direction[0] * 8, y: offset.y + direction[1] * 8});
    writeWorkspaceLayout(layout);
  });
  window.addEventListener('resize', () => applySwitchOffset());
  applySwitchOffset();
}

get('view-chat').addEventListener('click', () => {
  const thread = currentThread();
  if (!thread) return;
  if (state.demo) showConversation();
  else openNative(nativeThreadLink(thread.id));
});
get('view-map').addEventListener('click', requestMap);
get('map-tab').addEventListener('click', requestMap);
get('details-tab').addEventListener('click', () => showConversation());
get('conversation-back').addEventListener('click', requestMap);
get('workspace-select').addEventListener('change', async event => {
  storeView();
  state.workspace = event.target.value;
  event.target.title = event.target.selectedOptions[0]?.title ?? '';
  await loadWorkspace({savedCamera: restoreView(), defaultCamera: true});
});
get('search-input').addEventListener('input', renderThreads);
get('refresh-button').addEventListener('click', () => loadCatalog());
get('thread-follow-up').addEventListener('click', openThreadFollowUp);
get('load-more').addEventListener('click', () => loadCatalog());
get('demo-button').addEventListener('click', () => {
  if (state.catalogLoading || state.mutation) return;
  setMenu(false);
  storeView();
  state.demo = !state.demo;
  state.archived = false;
  if (!transport) {
    const url = new URL(location.href);
    if (state.demo) url.searchParams.set('demo', '1');
    else url.searchParams.delete('demo');
    history.replaceState(null, '', url);
  }
  loadCatalog({restore: true});
});
get('archive-list')?.addEventListener('click', () => {
  storeView();
  state.archived = !state.archived;
  loadCatalog({restore: true});
});
get('archive-cancel').addEventListener('click', () => get('archive-dialog').close());
get('archive-confirm').addEventListener('click', event => {
  event.preventDefault();
  submitArchive();
});
get('new-thread').addEventListener('click', () => {
  const cwd = matchingThreads()[0]?.cwd;
  openNative('codex://threads/new' + (cwd ? '?path=' + encodeURIComponent(cwd) : ''));
});
get('scope-all').addEventListener('click', () => switchScope('all'));
get('scope-focus').addEventListener('click', () => switchScope('focus'));
get('turn-search-open').addEventListener('click', () => openTurnSearch());
get('return-search').addEventListener('click', () => { if (searchResume) openTurnSearch(searchResume); });
get('return-search-map').addEventListener('click', restoreSearchMap);
get('bookmark-open').addEventListener('click', showBookmarks);
get('bookmark-close').addEventListener('click', () => get('bookmark-dialog').close());
get('bookmark-toggle').addEventListener('click', () => {
  const node = selectedNode();
  if (!node?.turn) return;
  const items = workspaceBookmarks();
  const remaining = items.filter(item => item.key !== node.key);
  updateBookmarks(remaining.length < items.length ? remaining : [{key: node.key, title: preview(nodeTitle(node), 110)}, ...items]);
});
get('compare-pick').addEventListener('click', () => pickCompareEndpoint(selectedNode()));
get('compare-pick-cancel').addEventListener('click', clearComparePick);
createZoomMenu();
const moreMenu = get('map-menu');
const moreTrigger = get('map-more');
moreMenu.append(action('快捷键帮助', 'button button--quiet', () => {
  setMenu(false);
  moreTrigger.focus();
  showShortcutHelp();
}));
moreTrigger.addEventListener('click', () => {
  setMenu(moreMenu.hidden);
  if (!moreMenu.hidden) menuButtons(moreMenu)[0]?.focus();
});
get('map-settings-button')?.addEventListener('click', () => {
  setMenu(false);
  moreTrigger.focus();
}, {capture: true});
installMenuKeys(moreTrigger, moreMenu, setMenu);
get('reset-layout').addEventListener('click', () => {
  for (const node of state.graph.nodes) delete positions[node.key];
  setMenu(false);
  moreTrigger.focus();
  renderGraph();
  locateSelection(true);
  storeView();
});
document.addEventListener('click', event => {
  if (!get('map-menu').hidden && !event.target.closest('#map-menu, #map-more')) setMenu(false);
  if (!get('zoom-menu').hidden && !event.target.closest('#zoom-menu, #reset-zoom')) setZoomMenu(false);
});
get('select-tool').addEventListener('click', () => setPanMode(false));
get('pan-tool').addEventListener('click', () => setPanMode(true));
get('fit-button').addEventListener('click', () => fit());
get('center-selection')?.addEventListener('click', () => locateSelection());
get('zoom-in').addEventListener('click', () => zoom(1.2));
get('zoom-out').addEventListener('click', () => zoom(1 / 1.2));
get('fork-button').addEventListener('click', () => forkAt(selectedNode()));
get('compare-branches').addEventListener('click', () => {
  const branches = branchComparison(state.graph, state.nodeKey);
  if (!branches) return;
  comparison.show(branches, {demo: state.demo, threads: state.archived ? [] : matchingThreads(), focusKey: state.nodeKey});
});
get('open-button').addEventListener('click', event => {
  event.preventDefault();
  if (currentThread()) openNative(nativeThreadLink(currentThread().id));
});
get('collapse-button').addEventListener('click', () => {
  if (state.nodeKey) toggleCollapse(state.nodeKey);
});
get('detail-close').addEventListener('click', closeDetail);
get('threads-button').addEventListener('click', event => {
  const open = get('sidebar').classList.toggle('is-open');
  if (open) {
    state.detailOpen = false;
    updateSelection();
  }
  event.currentTarget.setAttribute('aria-expanded', String(open));
});
viewport.addEventListener('click', event => {
  if ((state.panMode || spacePan) && event.target.closest('.turn-card__title, .turn-card__preview')) {
    event.preventDefault();
    event.stopPropagation();
  }
}, true);
viewport.addEventListener('click', event => {
  if (suppressClick || event.target !== viewport) return;
  state.nodeKey = null;
  closeDetail();
  viewport.focus({preventScroll: true});
  storeView();
});
viewport.addEventListener('dblclick', event => {
  if (suppressClick || state.panMode || !event.target.closest('.turn-card__title')) return;
  const key = event.target.closest('[data-node]')?.dataset.node;
  const node = shown.nodes.find(item => item.key === key);
  if (node) showConversation(node);
});
window.addEventListener('keyup', event => {
  if (event.code !== 'Space') return;
  if (spacePanUsed) event.preventDefault();
  spacePan = false;
  spacePanUsed = false;
});
document.addEventListener('keydown', event => {
  if (state.tab !== 'map' || event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    openTurnSearch();
    return;
  }
  const area = event.target.closest('.canvas__viewport, .canvas__scope, .canvas__footer');
  if (event.key === 'Escape') {
    if (gesture) finishGesture({revert: true});
    else if (wheelFrame) stopWheelZoom();
    else if (!get('zoom-menu').hidden) {
      setZoomMenu(false);
      get('reset-zoom').focus();
    } else if (!moreMenu.hidden) {
      setMenu(false);
      moreTrigger.focus();
    } else if (state.detailOpen && (area || event.target.closest('#detail-panel'))) closeDetail();
    else return;
    event.preventDefault();
    return;
  }
  if (!area || event.target.closest('.turn-card__preview, input, select, textarea, [contenteditable]')
    || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.code === 'Space') {
    spacePan = true;
    if (spacePanUsed || !event.target.closest('button, a')) event.preventDefault();
    return;
  }
  if (event.target.closest('#zoom-menu, #map-menu')) return;
  const key = event.key.toLowerCase();
  if (key === '+' || key === '=') zoom(1.2);
  else if (key === '-') zoom(1 / 1.2);
  else if (key === '0') resetZoom();
  else if (key === 'f') locateSelection();
  else if (key === 'v') setPanMode(false);
  else if (key === 'h') setPanMode(true);
  else if (event.shiftKey && (event.code === 'Digit1' || key === '!')) fit();
  else if (event.shiftKey && (event.code === 'Digit2' || key === '@')) fitSelected();
  else if (key === '?' && !event.repeat) showShortcutHelp();
  else return;
  event.preventDefault();
});
window.addEventListener('pagehide', storeView);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  spacePan = false;
  spacePanUsed = false;
  stopWheelZoom();
  finishGesture({revert: true});
  storeView();
});

function readEntryParams(context) {
  const path = context?.['openai/deepLink']?.url;
  const entry = typeof path === 'string' && /^\/(?!\/)/.test(path) ? path : transport ? '/' : location.href;
  const params = new URL(entry, 'http://localhost').searchParams;
  return {threadId: params.get('thread'), turnId: params.get('turn'), demo: params.has('demo')};
}

let leftMap = false;
function refreshOnReturn() {
  if (!leftMap || document.hidden || state.demo || state.tab !== 'map'
      || state.loading || state.catalogLoading || state.mutation || document.querySelector('dialog[open]')) return;
  leftMap = false;
  loadCatalog({quiet: true});
}

window.addEventListener('blur', () => { leftMap = true; });
window.addEventListener('focus', refreshOnReturn);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) leftMap = true;
  else refreshOnReturn();
});

function applyHostAppearance(context) {
  const root = document.documentElement;
  const theme = context?.theme;
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  else delete root.dataset.theme;

  const variables = context?.styles?.variables;
  for (const name of hostColorVariables) {
    const value = variables?.[name];
    if (typeof value === 'string' && CSS.supports('color', value)) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  }
}

installSwitchDrag();
get('welcome-dialog').addEventListener('close', () => {
  const welcome = get('welcome-dialog');
  layout.welcomeSeen = true;
  writeWorkspaceLayout(layout);
  if (welcome.returnValue === 'project') openNative('https://github.com/ironmanc2014/codex-synapse');
});
if ('IntersectionObserver' in window) {
  observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.target.isConnected) pendingPreviews.set(entry.target, entry.isIntersecting);
    }
    schedulePreviewPaint();
  }, {root: viewport, rootMargin: '100px'});
}
if ('ResizeObserver' in window) new ResizeObserver(scheduleCanvasWindow).observe(viewport);

transport?.onHostContextChanged(applyHostAppearance);
try {
  const status = transport ? {mode: 'live'} : await api('status');
  state.mode = status.mode;
  const context = transport ? await transport.getHostContext() : null;
  state.threadFollowUp = Boolean(await transport?.canSendFollowUp());
  applyHostAppearance(context);
  const entry = readEntryParams(context);
  state.demo = entry.demo || status.mode === 'demo';
  await loadCatalog({...entry, restore: true});
  if (firstOpen && !state.demo && state.graph.nodes.length && !document.querySelector('dialog[open]')) {
    get('welcome-dialog').showModal();
  }
  let lastEntryPath = context?.['openai/deepLink']?.url;
  transport?.onHostContextChanged(next => {
    const path = next?.['openai/deepLink']?.url;
    if (path === lastEntryPath) return;
    lastEntryPath = path;
    const target = readEntryParams(next);
    if (target.threadId && (target.threadId !== state.threadId || (target.turnId && target.turnId !== selectedNode()?.turn?.id))) {
      loadCatalog(target);
    }
  });
} catch (error) {
  setEmpty('无法启动会话地图。' + error.message);
}
