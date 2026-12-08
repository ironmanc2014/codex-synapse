export const CARD_WIDTH = 268;
export const CARD_HEIGHT = 154;
const COLUMN_STEP = 338;
const ROW_STEP = 230;

export function preview(text, length = 150) {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > length ? `${clean.slice(0, length - 1)}…` : clean;
}

export function userText(turn) {
  return (turn.items ?? [])
    .filter(item => item.type === 'userMessage')
    .flatMap(item => item.content ?? [])
    .map(item => item.type === 'text' ? item.text : '[附件]')
    .filter(Boolean)
    .join('\n');
}

export function assistantText(turn) {
  return (turn.items ?? [])
    .filter(item => item.type === 'agentMessage' && item.text)
    .map(item => item.text)
    .join('\n\n');
}

export function threadTitle(thread) {
  return preview(thread.name || thread.preview || '无标题会话', 72) || '无标题会话';
}

const isVisibleTurn = turn => (turn.items ?? []).some(item => item.type === 'userMessage');
const keyFor = (threadId, turnId) => `${threadId}:${turnId ?? ''}`;

export function projectGraph(threads, forkPoints = {}) {
  const byId = new Map(threads.map(thread => [thread.id, thread]));
  const nodes = [];
  const edges = [];
  const projected = new Map();
  const visiting = new Set();
  let row = 0;

  function project(thread) {
    if (projected.has(thread.id)) return projected.get(thread.id);
    if (visiting.has(thread.id)) return null;
    visiting.add(thread.id);

    const parent = byId.get(thread.forkedFromId);
    const parentGraph = parent ? project(parent) : null;
    const history = thread.turns ?? [];
    const parentHistory = parent?.turns ?? [];
    let inherited = 0;
    while (history[inherited] && history[inherited].id === parentHistory[inherited]?.id) {
      inherited += 1;
    }

    const cutId = forkPoints[thread.id] ?? history[inherited - 1]?.id;
    const cutIndex = parentHistory.findIndex(turn => turn.id === cutId);
    let anchor = null;
    if (parentGraph && cutIndex >= 0) {
      for (let index = cutIndex; index >= 0 && !anchor; index -= 1) {
        anchor = parentGraph.byTurn.get(parentHistory[index].id);
      }
    }

    const ownHistory = history.slice(inherited);
    const ownTurns = ownHistory.filter(isVisibleTurn);
    const branch = Boolean(thread.forkedFromId);
    const hiddenInherited = history.slice(0, inherited).filter(isVisibleTurn).length;
    const byTurn = new Map();
    for (const turn of history.slice(0, inherited)) {
      if (parentGraph?.byTurn.has(turn.id)) byTurn.set(turn.id, parentGraph.byTurn.get(turn.id));
    }

    const firstColumn = anchor ? anchor.column + 1 : 0;
    const currentRow = row++;
    let previous = anchor;
    const ownNodes = (ownTurns.length ? ownTurns : [null]).map((turn, index) => {
      const column = firstColumn + index;
      const node = {
        key: keyFor(thread.id, turn?.id), thread, turn, column, branch: branch && index === 0,
        ordinal: hiddenInherited + index + 1, x: column * COLUMN_STEP, y: currentRow * ROW_STEP,
        hasForkAnchor: Boolean(anchor),
      };
      if (previous) edges.push({source: previous.key, target: node.key, branch: index === 0 && branch});
      previous = node;
      if (turn) byTurn.set(turn.id, node);
      nodes.push(node);
      return node;
    });
    const result = {byTurn, ownNodes};
    visiting.delete(thread.id);
    projected.set(thread.id, result);
    return result;
  }

  threads.forEach(project);
  return {nodes, edges};
}

export function visibleGraph(graph, collapsed) {
  const children = new Map();
  for (const edge of graph.edges) {
    if (!children.has(edge.source)) children.set(edge.source, []);
    children.get(edge.source).push(edge.target);
  }

  const hidden = new Set();
  const pending = [...collapsed].flatMap(key => children.get(key) ?? []);
  while (pending.length) {
    const key = pending.pop();
    if (hidden.has(key)) continue;
    hidden.add(key);
    for (const child of children.get(key) ?? []) pending.push(child);
  }

  return {
    nodes: graph.nodes.filter(node => !hidden.has(node.key)),
    edges: graph.edges.filter(edge => !hidden.has(edge.source) && !hidden.has(edge.target)),
  };
}
