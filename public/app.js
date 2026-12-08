import {demoThreads} from './demo.js';
import {CARD_WIDTH, CARD_HEIGHT, assistantText, preview, projectGraph, threadTitle, userText, visibleGraph} from './graph.js';
import {createMcpTransport} from './mcp-transport.js';

const get = id => document.getElementById(id);
const viewport = get('canvas-viewport');
const world = get('canvas-world');
const nodeLayer = get('canvas-nodes');
const edgeLayer = get('canvas-edges');
const svgNS = 'http://www.w3.org/2000/svg';
const storageKey = 'codex-synapse-layout-v1';
const mcpTransport = document.documentElement.dataset.synapseHost === 'mcp' ? createMcpTransport() : null;
const initialDemo = !mcpTransport && new URLSearchParams(location.search).has('demo');
const workspaceKey = cwd => {
  const path = cwd || '';
  return /^[a-z]:[\\/]|^\\\\/i.test(path) ? path.replaceAll('/', '\\').toLowerCase() : path;
};
const folderName = cwd => cwd?.split(/[\\/]/).filter(Boolean).at(-1) || '未指定目录';
const statusText = {
  completed: '已完成', inProgress: '进行中', failed: '失败', interrupted: '已中断', pending: '待处理',
};

function readLayout() {
  try {
    return JSON.parse(localStorage.getItem(storageKey)) ?? {};
  } catch {
    return {};
  }
}

const layout = readLayout();
const positions = layout.positions ?? {};
const forkPoints = layout.forkPoints ?? {};
const collapsed = new Set(layout.collapsed ?? []);
const demoCatalog = demoThreads.slice();
const state = {
  available: 'demo', demo: initialDemo, threads: [], cache: new Map(), graph: {nodes: [], edges: []},
  workspace: '', selectedThread: null, selectedNode: null, cursor: null, generation: 0, busy: false,
  forking: false, detailOpen: true,
};
const camera = {x: 0, y: 0, scale: 1};
const nodeElements = new Map();
let shown = state.graph;
let gesture;
let suppressClick = false;
let toastTimer;

function saveLayout() {
  try {
    localStorage.setItem(storageKey, JSON.stringify({positions, forkPoints, collapsed: [...collapsed]}));
  } catch {
    // The current tab can still hold the layout if browser storage is unavailable.
  }
}

function element(tag, className, content) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (content != null) result.textContent = content;
  return result;
}

function notify(message) {
  const toast = get('toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
}

async function api(path, payload) {
  const response = await fetch(`/api/${path}`, payload === undefined ? undefined : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message ?? result.error ?? `请求失败（${response.status}）`);
  return result;
}

function matchingThreads() {
  return state.threads.filter(thread => state.workspace === workspaceKey(thread.cwd));
}

function updateControls() {
  const modeButton = get('demo-button');
  modeButton.textContent = state.demo ? '查看本机会话' : '体验示例';
  modeButton.hidden = state.available !== 'live';
  modeButton.setAttribute('aria-pressed', String(state.demo));
  const source = get('source-status');
  source.textContent = state.demo ? '示例模式' : '本机 Codex';
  source.dataset.mode = state.demo ? 'demo' : 'live';
  get('refresh-button').disabled = state.busy || state.forking;
  modeButton.disabled = state.busy || state.forking;
  const more = get('load-more');
  more.hidden = !state.cursor;
  more.disabled = state.busy || state.forking;
}

function renderWorkspaces() {
  const workspaces = new Map(state.threads.map(thread => [workspaceKey(thread.cwd), thread.cwd]));
  const select = get('workspace-select');
  if (!workspaces.has(state.workspace)) state.workspace = workspaces.keys().next().value ?? '';
  select.replaceChildren(...Array.from(workspaces, ([key, cwd]) => {
    const option = element('option', '', cwd || '未指定目录');
    option.value = key;
    return option;
  }));
  select.value = state.workspace;
  select.title = workspaces.get(state.workspace) || '';
  select.disabled = workspaces.size === 0;
}

function timestamp(seconds) {
  return seconds ? new Intl.DateTimeFormat('zh-CN', {month: 'short', day: 'numeric'}).format(new Date(seconds * 1000)) : '';
}

function renderThreads() {
  const query = get('search-input').value.trim().toLowerCase();
  const available = matchingThreads();
  const threads = available.filter(thread => `${threadTitle(thread)} ${thread.preview ?? ''}`.toLowerCase().includes(query));
  get('thread-count').textContent = String(threads.length);
  const list = get('thread-list');
  if (!threads.length) {
    list.replaceChildren(element('p', 'thread-empty', query ? '没有匹配的会话' : '暂无会话'));
    return;
  }
  const buttons = threads.map(thread => {
    const selected = thread.id === state.selectedThread;
    const button = element('button', `thread-item${selected ? ' is-selected' : ''}`);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(selected));
    const content = element('span', 'thread-item__content');
    content.append(element('span', 'thread-item__title', threadTitle(thread)));
    content.append(element('span', 'thread-item__meta', [thread.forkedFromId ? '分支' : folderName(thread.cwd), timestamp(thread.updatedAt)].filter(Boolean).join(' · ')));
    button.append(content);
    button.addEventListener('click', () => {
      get('sidebar').classList.remove('is-open');
      get('threads-button').setAttribute('aria-expanded', 'false');
      selectThread(thread.id, {reveal: true});
    });
    return button;
  });
  list.replaceChildren(...buttons);
}

async function loadThread(threadId) {
  const cached = state.cache.get(threadId);
  if (cached) return cached;
  const cache = state.cache;
  const reading = mcpTransport ? mcpTransport.readThread(threadId) : api(`threads/${encodeURIComponent(threadId)}`);
  const pending = reading.then(result => result.thread);
  cache.set(threadId, pending);
  try {
    return await pending;
  } catch (error) {
    cache.delete(threadId);
    throw error;
  }
}

function familyIds(threadId) {
  const relatives = new Map();
  function add(from, to) {
    if (!relatives.has(from)) relatives.set(from, []);
    relatives.get(from).push(to);
  }
  for (const thread of matchingThreads()) {
    if (!thread.forkedFromId) continue;
    add(thread.id, thread.forkedFromId);
    add(thread.forkedFromId, thread.id);
  }
  const family = new Set([threadId]);
  for (const id of family) {
    for (const other of relatives.get(id) ?? []) family.add(other);
  }
  return family;
}

function setEmpty(message) {
  const empty = get('canvas-empty');
  empty.hidden = !message;
  const label = get('canvas-empty-text') ?? empty;
  if (message) label.textContent = message;
}

async function selectThread(threadId, {resetView = true, keepSelection = false, reveal = false} = {}) {
  const generation = ++state.generation;
  state.selectedThread = threadId;
  if (!keepSelection) state.selectedNode = null;
  const summary = state.threads.find(thread => thread.id === threadId);
  if (resetView) state.detailOpen = window.innerWidth > 820;
  get('canvas-title').textContent = summary ? threadTitle(summary) : '会话地图';
  get('canvas-meta').textContent = summary ? folderName(summary.cwd) : '';
  renderThreads();
  if (resetView || !summary) {
    state.graph = {nodes: [], edges: []};
    renderGraph();
  }
  if (!summary) {
    setEmpty('暂无会话可显示');
    return;
  }
  setEmpty('正在读取会话…');

  try {
    const primary = state.demo ? summary : await loadThread(threadId);
    if (generation !== state.generation) return;
    if (!state.demo) Object.assign(summary, {...primary, turns: undefined});
    const ids = [...familyIds(threadId)].filter(id => id !== threadId);
    const related = [];
    let unreadable = 0;
    for (let index = 0; index < ids.length; index += 5) {
      const batch = ids.slice(index, index + 5);
      const results = await Promise.allSettled(batch.map(id => state.demo
        ? state.threads.find(thread => thread.id === id)
        : loadThread(id)));
      if (generation !== state.generation) return;
      for (const result of results) {
        if (result.status === 'fulfilled' && result.value) related.push(result.value);
        else unreadable += 1;
      }
    }
    const family = [primary, ...related];
    state.graph = projectGraph(family, forkPoints);
    if (reveal) {
      const parents = new Map(state.graph.edges.map(edge => [edge.target, edge.source]));
      const finalNode = state.graph.nodes.findLast(node => node.thread.id === threadId);
      let key = parents.get(finalNode?.key);
      let expanded = false;
      while (key) {
        expanded = collapsed.delete(key) || expanded;
        key = parents.get(key);
      }
      if (expanded) saveLayout();
    }
    const available = visibleGraph(state.graph, collapsed).nodes;
    if (!available.some(node => node.key === state.selectedNode)) {
      state.selectedNode = (available.findLast(node => node.thread.id === threadId) ?? available.at(-1))?.key ?? null;
    }
    const turnCount = state.graph.nodes.filter(node => node.turn).length;
    get('canvas-meta').textContent = `${turnCount} 个回合 · ${family.length} 个会话`;
    setEmpty('');
    renderGraph();
    if (resetView) fit({centerSelected: true});
    if (unreadable) notify(`${unreadable} 个关联会话暂时无法读取`);
  } catch (error) {
    if (generation !== state.generation) return;
    state.graph = {nodes: [], edges: []};
    renderGraph();
    setEmpty(`读取会话失败。${error.message}`);
  }
}

async function loadCatalog({append = false} = {}) {
  if (state.busy || state.forking) return;
  state.busy = true;
  if (!append) {
    state.generation += 1;
    state.cache = new Map();
    if (!state.threads.length) setEmpty('正在连接 Codex…');
  }
  updateControls();
  try {
    const cursor = append ? state.cursor : null;
    const result = state.demo ? {threads: demoCatalog.slice(), nextCursor: null}
      : mcpTransport ? await mcpTransport.listThreads(cursor)
      : await api(`threads${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
    state.threads = append
      ? [...new Map([...state.threads, ...result.threads].map(thread => [thread.id, thread])).values()]
      : result.threads;
    state.cursor = result.nextCursor;
    renderWorkspaces();
    const active = matchingThreads().find(thread => thread.id === state.selectedThread);
    await selectThread(active?.id ?? matchingThreads()[0]?.id ?? null, {resetView: !active, keepSelection: Boolean(active)});
  } catch (error) {
    if (state.threads.length) {
      notify(`刷新失败。${error.message}`);
    } else {
      setEmpty(`无法连接 Codex。${error.message}`);
    }
  } finally {
    state.busy = false;
    updateControls();
  }
}

function point(node) {
  return positions[node.key] ?? {x: node.x, y: node.y};
}

function placeCard(node, card) {
  if (!card) return;
  const {x, y} = point(node);
  card.style.left = `${x}px`;
  card.style.top = `${y}px`;
}

function drawEdges() {
  const nodes = new Map(shown.nodes.map(node => [node.key, node]));
  edgeLayer.replaceChildren(...shown.edges.map(edge => {
    const start = point(nodes.get(edge.source));
    const end = point(nodes.get(edge.target));
    const sx = start.x + CARD_WIDTH;
    const sy = start.y + CARD_HEIGHT / 2;
    const ex = end.x;
    const ey = end.y + CARD_HEIGHT / 2;
    const handle = Math.max(25, Math.abs(ex - sx) * 0.46);
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('class', `edge${edge.branch ? ' is-branch' : ''}`);
    path.setAttribute('d', `M ${sx} ${sy} C ${sx + handle} ${sy}, ${ex - handle} ${ey}, ${ex} ${ey}`);
    return path;
  }));
}

function renderGraph() {
  shown = visibleGraph(state.graph, collapsed);
  nodeElements.clear();
  const cards = shown.nodes.map(node => {
    const {key, turn, thread} = node;
    const card = element('button', `turn-card${node.branch ? ' is-branch' : ''}`);
    card.type = 'button';
    card.dataset.node = key;
    const head = element('span', 'turn-card__head');
    const label = node.branch ? '分支' : turn ? `第 ${node.ordinal} 轮` : '会话';
    head.append(element('span', 'turn-card__label', label));
    head.append(element('span', 'turn-card__meta', turn ? statusText[turn.status] ?? turn.status : '等待追问'));
    const title = turn ? preview(userText(turn), 64) || '含附件的提问' : threadTitle(thread);
    const answer = turn ? preview(assistantText(turn), 138) || '本轮暂无文字回复' : '在 Codex 中打开此会话继续。';
    const count = toolItems(turn).length;
    card.append(head, element('span', 'turn-card__title', title), element('span', 'turn-card__preview', answer));
    const foot = [count ? `${count} 项工具活动` : '', collapsed.has(key) ? '后续已折叠' : ''].filter(Boolean).join(' · ');
    if (foot) card.append(element('span', 'turn-card__foot', foot));
    card.addEventListener('click', () => {
      if (suppressClick) return;
      state.selectedNode = key;
      openDetail();
    });
    nodeElements.set(key, card);
    placeCard(node, card);
    return card;
  });
  nodeLayer.replaceChildren(...cards);
  drawEdges();
  updateSelection();
  get('fit-button').disabled = cards.length === 0;
}

function toolItems(turn) {
  const tools = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch', 'imageView', 'imageGeneration', 'collabAgentToolCall']);
  return (turn?.items ?? []).filter(item => tools.has(item.type));
}

function toolName(item) {
  return ({
    commandExecution: '命令执行', fileChange: '文件变更', mcpToolCall: 'MCP 工具', dynamicToolCall: '工具调用',
    webSearch: '网页搜索', imageView: '查看图片', imageGeneration: '生成图片', collabAgentToolCall: '子代理',
  })[item.type];
}

function detailsSection(title, content) {
  const section = element('section', 'detail-section');
  section.append(element('h3', 'detail-label', title), element('div', 'detail-text', content));
  return section;
}

function showThreadLink(url) {
  const dialog = element('dialog');
  const form = element('form');
  form.method = 'dialog';
  const label = element('label', '', '复制会话链接');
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

function updateSelection() {
  for (const [key, card] of nodeElements) {
    card.classList.toggle('is-selected', key === state.selectedNode);
    card.setAttribute('aria-pressed', String(key === state.selectedNode));
  }
  const node = shown.nodes.find(item => item.key === state.selectedNode);
  const body = get('detail-body');
  const open = get('open-button');
  const fork = get('fork-button');
  const collapse = get('collapse-button');
  const panel = get('detail-panel');
  panel.hidden = !state.detailOpen;
  panel.classList.toggle('is-open', state.detailOpen && Boolean(node));
  get('detail-title').textContent = node?.turn ? preview(userText(node.turn), 72) || '含附件的提问' : node ? threadTitle(node.thread) : '回合详情';
  get('detail-meta').textContent = node ? [node.branch ? '分支会话' : node.turn ? `第 ${node.ordinal} 轮` : '会话', node.turn ? statusText[node.turn.status] : '等待追问'].filter(Boolean).join(' · ') : '';
  open.hidden = !node || state.demo;
  if (node && !state.demo) open.href = `codex://threads/${encodeURIComponent(node.thread.id)}`;
  else open.removeAttribute('href');
  fork.hidden = !node?.turn;
  fork.disabled = state.forking || !node?.turn || node.turn.status === 'inProgress';
  fork.querySelector('span').textContent = state.forking ? '正在创建…' : '从此回合分支';
  collapse.hidden = !node || !state.graph.edges.some(edge => edge.source === node.key);
  collapse.querySelector('span').textContent = node && collapsed.has(node.key) ? '展开后续' : '折叠后续';
  if (!node?.turn) {
    body.replaceChildren(element('p', 'detail-empty', node ? '此会话还没有独立回合。' : '选择一张卡片查看这一轮的提问与回复。'));
    return;
  }
  const turn = node.turn;
  const sections = [detailsSection('提问', userText(turn) || '本轮包含附件。'), detailsSection('Codex 回复', assistantText(turn) || '本轮暂无文字回复。')];
  const tools = toolItems(turn);
  if (tools.length) {
    const details = element('details', 'detail-tools');
    details.append(element('summary', '', `工具活动（${tools.length}）`));
    for (const item of tools) {
      const tool = element('div', 'detail-tool');
      const subject = item.command || item.tool || item.query || item.changes?.map(change => change.path).join('\n');
      tool.append(element('div', 'detail-label', [toolName(item), statusText[item.status]].filter(Boolean).join(' · ')));
      if (subject) tool.append(element('pre', '', subject));
      if (item.aggregatedOutput) tool.append(element('pre', '', item.aggregatedOutput));
      details.append(tool);
    }
    sections.push(details);
  }
  body.replaceChildren(...sections);
  body.scrollTop = 0;
}

function openDetail() {
  const width = viewport.clientWidth;
  get('sidebar').classList.remove('is-open');
  get('threads-button').setAttribute('aria-expanded', 'false');
  state.detailOpen = true;
  updateSelection();
  camera.x += (viewport.clientWidth - width) / 2;
  updateCamera();
}

function closeDetail() {
  const width = viewport.clientWidth;
  state.detailOpen = false;
  updateSelection();
  camera.x += (viewport.clientWidth - width) / 2;
  updateCamera();
  nodeElements.get(state.selectedNode)?.focus({preventScroll: true});
}

function updateCamera() {
  world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`;
  get('zoom-level').textContent = `${Math.round(camera.scale * 100)}%`;
  get('zoom-in').disabled = camera.scale >= 2;
  get('zoom-out').disabled = camera.scale <= 0.25;
}

function fit({centerSelected = false} = {}) {
  if (!shown.nodes.length) return;
  const points = shown.nodes.map(point);
  const minX = Math.min(...points.map(value => value.x));
  const minY = Math.min(...points.map(value => value.y));
  const width = Math.max(...points.map(value => value.x)) + CARD_WIDTH - minX;
  const height = Math.max(...points.map(value => value.y)) + CARD_HEIGHT - minY;
  const margin = viewport.clientWidth < 450 ? 32 : 70;
  const horizontal = (viewport.clientWidth - margin) / width;
  const vertical = (viewport.clientHeight - margin) / height;
  const selected = centerSelected && shown.nodes.find(node => node.key === state.selectedNode);
  if (selected && Math.min(horizontal, vertical) < 0.25) {
    const {x, y} = point(selected);
    camera.scale = Math.min(1, (viewport.clientWidth - margin) / CARD_WIDTH);
    camera.x = viewport.clientWidth / 2 - (x + CARD_WIDTH / 2) * camera.scale;
    camera.y = viewport.clientHeight / 2 - (y + CARD_HEIGHT / 2) * camera.scale;
    updateCamera();
    return;
  }
  camera.scale = Math.max(0.25, Math.min(1, horizontal, vertical));
  camera.x = Math.max(margin / 2, (viewport.clientWidth - width * camera.scale) / 2) - minX * camera.scale;
  camera.y = Math.max(margin / 2, (viewport.clientHeight - height * camera.scale) * 0.4) - minY * camera.scale;
  updateCamera();
}

function zoom(factor, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
  const scale = Math.min(2, Math.max(0.25, camera.scale * factor));
  camera.x = x - (x - camera.x) * scale / camera.scale;
  camera.y = y - (y - camera.y) * scale / camera.scale;
  camera.scale = scale;
  updateCamera();
}

viewport.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  const key = event.target.closest('[data-node]')?.dataset.node;
  if (event.target.closest('button') && !key) return;
  const node = shown.nodes.find(item => item.key === key);
  gesture = {id: event.pointerId, x: event.clientX, y: event.clientY, node, origin: node ? {...point(node)} : {...camera}, moved: false};
});

window.addEventListener('pointermove', event => {
  if (gesture?.id !== event.pointerId) return;
  const dx = event.clientX - gesture.x;
  const dy = event.clientY - gesture.y;
  if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
  if (!gesture.moved) viewport.setPointerCapture(event.pointerId);
  gesture.moved = true;
  viewport.classList.add('is-panning');
  const {node, origin} = gesture;
  if (node) {
    positions[node.key] = {x: origin.x + dx / camera.scale, y: origin.y + dy / camera.scale};
    placeCard(node, nodeElements.get(node.key));
    drawEdges();
  } else {
    camera.x = origin.x + dx;
    camera.y = origin.y + dy;
    updateCamera();
  }
});

function endGesture(event) {
  if (gesture?.id !== event.pointerId) return;
  if (gesture.moved) {
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    if (gesture.node) saveLayout();
  }
  gesture = undefined;
  viewport.classList.remove('is-panning');
}

window.addEventListener('pointerup', endGesture);
window.addEventListener('pointercancel', endGesture);
viewport.addEventListener('wheel', event => {
  event.preventDefault();
  if (event.ctrlKey || event.metaKey) {
    const bounds = viewport.getBoundingClientRect();
    zoom(Math.exp(-event.deltaY * 0.003), event.clientX - bounds.left, event.clientY - bounds.top);
  } else {
    camera.x -= event.shiftKey ? event.deltaY : event.deltaX;
    camera.y -= event.shiftKey ? 0 : event.deltaY;
    updateCamera();
  }
}, {passive: false});

async function forkSelected() {
  const node = shown.nodes.find(item => item.key === state.selectedNode);
  if (!node?.turn || state.forking || state.busy) return;
  state.forking = true;
  updateControls();
  updateSelection();
  try {
    let child;
    if (state.demo) {
      const cut = node.thread.turns.findIndex(turn => turn.id === node.turn.id);
      child = {
        id: `demo-${crypto.randomUUID?.() ?? `${Date.now()}-${demoCatalog.length}`}`, name: `${threadTitle(node.thread)} · 分支`, cwd: node.thread.cwd,
        forkedFromId: node.thread.id, updatedAt: Date.now() / 1000, turns: node.thread.turns.slice(0, cut + 1),
      };
      demoCatalog.unshift(child);
    } else {
      const result = mcpTransport ? await mcpTransport.forkThread(node.thread.id, node.turn.id)
        : await api(`threads/${encodeURIComponent(node.thread.id)}/fork`, {turnId: node.turn.id});
      child = result.thread;
      forkPoints[child.id] = result.forkedFromTurnId ?? node.turn.id;
    }
    collapsed.delete(node.key);
    saveLayout();
    state.threads.unshift({...child, forkedFromId: node.thread.id});
    if (state.workspace === workspaceKey(child.cwd)) await selectThread(child.id, {reveal: true});
    notify('已从选中回合创建分支');
  } catch (error) {
    notify(`创建分支失败。${error.message}`);
  } finally {
    state.forking = false;
    updateControls();
    updateSelection();
  }
}

get('workspace-select').addEventListener('change', event => {
  state.workspace = event.target.value;
  event.target.title = event.target.selectedOptions[0]?.textContent ?? '';
  selectThread(matchingThreads()[0]?.id ?? null);
});
get('search-input').addEventListener('input', renderThreads);
get('refresh-button').addEventListener('click', () => loadCatalog());
get('load-more').addEventListener('click', () => loadCatalog({append: true}));
get('demo-button').addEventListener('click', () => {
  if (state.busy || state.forking) return;
  state.demo = !state.demo;
  if (!mcpTransport) {
    const url = new URL(location.href);
    if (state.demo) url.searchParams.set('demo', '1');
    else url.searchParams.delete('demo');
    history.replaceState(null, '', url);
  }
  state.threads = [];
  state.cursor = null;
  state.selectedThread = null;
  state.selectedNode = null;
  state.graph = {nodes: [], edges: []};
  renderGraph();
  renderWorkspaces();
  renderThreads();
  loadCatalog();
});
get('fit-button').addEventListener('click', () => fit());
get('zoom-in').addEventListener('click', () => zoom(1.2));
get('zoom-out').addEventListener('click', () => zoom(1 / 1.2));
get('fork-button').addEventListener('click', forkSelected);
if (mcpTransport) {
  get('open-button').addEventListener('click', async event => {
    const url = event.currentTarget.href;
    if (!url) return;
    event.preventDefault();
    try {
      await mcpTransport.openLink(url);
    } catch {
      showThreadLink(url);
    }
  });
}
get('collapse-button').addEventListener('click', () => {
  const key = state.selectedNode;
  if (!key) return;
  if (collapsed.has(key)) collapsed.delete(key);
  else collapsed.add(key);
  saveLayout();
  renderGraph();
  nodeElements.get(key)?.focus({preventScroll: true});
});
get('detail-close')?.addEventListener('click', () => {
  closeDetail();
});
get('threads-button')?.addEventListener('click', event => {
  const open = get('sidebar').classList.toggle('is-open');
  if (open) {
    state.detailOpen = false;
    updateSelection();
  }
  event.currentTarget.setAttribute('aria-expanded', String(open));
});
viewport.addEventListener('keydown', event => {
  if (event.key === '+' || event.key === '=') zoom(1.2);
  else if (event.key === '-') zoom(1 / 1.2);
  else if (event.key === '0') fit();
  else if (event.key === 'Escape') closeDetail();
  else return;
  event.preventDefault();
});

try {
  const status = mcpTransport ? {mode: 'live'} : await api('status');
  state.available = status.mode;
  state.demo = initialDemo || status.mode === 'demo';
  await loadCatalog();
} catch (error) {
  setEmpty(`无法启动会话地图。${error.message}`);
}
