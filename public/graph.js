export const CARD_WIDTH = 310;
export const CARD_HEIGHT = 276;
const COLUMN_STEP = 366;
const ROW_STEP = 344;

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

export const isVisibleTurn = turn => (turn.items ?? []).some(item => item.type === 'userMessage');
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

    const savedFork = forkPoints[thread.id];
    const savedCutId = typeof savedFork === 'string' ? savedFork : savedFork?.turnId;
    const cutId = savedCutId ?? history[inherited - 1]?.id;
    const cutIndex = parentHistory.findIndex(turn => turn.id === cutId);
    const verifiedPrefix = parentGraph && cutIndex >= 0 && savedFork?.inheritedTurnCount === cutIndex + 1;
    if (verifiedPrefix) inherited = Math.min(history.length, cutIndex + 1);
    let anchor = null;
    if (parentGraph && cutIndex >= 0) {
      for (let index = cutIndex; index >= 0 && !anchor; index -= 1) {
        anchor = parentGraph.byTurn.get(parentHistory[index].id);
      }
    }

    const ownTurns = history.slice(inherited).filter(isVisibleTurn);
    const branch = Boolean(thread.forkedFromId);
    const inheritedTurns = history.slice(0, inherited);
    const visibleInherited = (verifiedPrefix ? parentHistory.slice(0, cutIndex + 1) : inheritedTurns).filter(isVisibleTurn).length;
    const byTurn = new Map();
    for (const [index, turn] of inheritedTurns.entries()) {
      // A verified legacy fork can assign new IDs to the turns in the copied prefix.
      const parentTurnId = verifiedPrefix ? parentHistory[index].id : turn.id;
      const shared = parentGraph?.byTurn.get(parentTurnId);
      if (shared) byTurn.set(turn.id, shared);
    }

    const firstColumn = anchor ? anchor.column + 1 : 0;
    const currentRow = row++;
    let previous = anchor;
    const ownNodes = (ownTurns.length ? ownTurns : [null]).map((turn, index) => {
      const column = firstColumn + index;
      const node = {
        key: keyFor(thread.id, turn?.id), thread, turn, column, branch: branch && index === 0,
        ordinal: visibleInherited + index + 1, x: column * COLUMN_STEP, y: currentRow * ROW_STEP,
        hasForkAnchor: Boolean(anchor),
        canContinue: index === Math.max(0, ownTurns.length - 1),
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

export function focusGraph(graph, threadId, threads) {
  if (!threadId) return graph;
  const descendants = new Map();
  for (const thread of threads) {
    if (!thread.forkedFromId) continue;
    if (!descendants.has(thread.forkedFromId)) descendants.set(thread.forkedFromId, []);
    descendants.get(thread.forkedFromId).push(thread.id);
  }
  const threadsInScope = new Set([threadId]);
  for (const id of threadsInScope) {
    for (const child of descendants.get(id) ?? []) threadsInScope.add(child);
  }
  const direct = graph.nodes.filter(node => threadsInScope.has(node.thread.id));
  const keys = new Set(direct.map(node => node.key));
  const incoming = new Map(graph.edges.map(edge => [edge.target, edge.source]));
  // Preserve the inherited path to the fork, without showing unrelated branches of its parent.
  for (const node of direct) {
    let ancestor = incoming.get(node.key);
    while (ancestor && !keys.has(ancestor)) {
      keys.add(ancestor);
      ancestor = incoming.get(ancestor);
    }
  }
  return {
    nodes: graph.nodes.filter(node => keys.has(node.key)),
    edges: graph.edges.filter(edge => keys.has(edge.source) && keys.has(edge.target)),
  };
}

function navigationIndex(graph) {
  const nodes = new Map(graph.nodes.map(node => [node.key, node]));
  const incoming = new Map();
  const outgoing = new Map();
  for (const edge of graph.edges) {
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);
    if (!source || !target) continue;
    if (!incoming.has(target.key)) incoming.set(target.key, {node: source, edge});
    if (!outgoing.has(source.key)) outgoing.set(source.key, []);
    outgoing.get(source.key).push({node: target, edge});
  }
  return {nodes, incoming, outgoing};
}

function continuationsFirst(options, threadId) {
  if (options.length < 2) return options;
  const continuations = [];
  const forks = [];
  for (const option of options) {
    if (option.node.thread.id === threadId) continuations.push(option);
    else forks.push(option);
  }
  return [...continuations, ...forks];
}

export function readingNavigation(graph, focusKey, choices = new Map()) {
  const nodeKeys = new Set();
  const edges = new Set();
  const {nodes, incoming, outgoing} = navigationIndex(graph);
  if (!nodes.has(focusKey)) return {previous: null, next: null, choices: [], nodeKeys, edges};

  function nextChoices(sourceKey) {
    const options = outgoing.get(sourceKey) ?? [];
    return continuationsFirst(options, nodes.get(sourceKey).thread.id);
  }

  function preferredNext(sourceKey, options = nextChoices(sourceKey)) {
    const chosenKey = choices.get(sourceKey);
    return options.find(option => option.node.key === chosenKey) ?? options[0] ?? null;
  }

  const previous = incoming.get(focusKey) ?? null;
  const available = nextChoices(focusKey);
  const next = preferredNext(focusKey, available);
  nodeKeys.add(focusKey);
  for (let step = previous; step && !nodeKeys.has(step.node.key); step = incoming.get(step.node.key)) {
    nodeKeys.add(step.node.key);
    edges.add(step.edge);
  }
  for (let step = next; step && !nodeKeys.has(step.node.key); step = preferredNext(step.node.key)) {
    nodeKeys.add(step.node.key);
    edges.add(step.edge);
  }
  return {previous, next, choices: available, nodeKeys, edges};
}

export function branchComparison(graph, focusKey) {
  const {nodes, incoming, outgoing} = navigationIndex(graph);
  const ancestors = new Set();
  for (let anchor = nodes.get(focusKey); anchor && !ancestors.has(anchor.key); anchor = incoming.get(anchor.key)?.node) {
    ancestors.add(anchor.key);
    const options = outgoing.get(anchor.key) ?? [];
    if (options.length < 2) continue;

    const firstNodes = new Map(continuationsFirst(options, anchor.thread.id).map(({node}) => [node.key, node]));
    if (firstNodes.size < 2) continue;
    const visited = new Set([anchor.key, ...firstNodes.keys()]);
    const routes = [];
    for (const first of firstNodes.values()) {
      const route = {key: first.key, nodes: [first]};
      let current = first;
      while (current) {
        const next = outgoing.get(current.key)?.find(({node}) => node.thread.id === first.thread.id)?.node;
        if (!next || visited.has(next.key)) break;
        visited.add(next.key);
        route.nodes.push(next);
        current = next;
      }
      routes.push(route);
    }
    return {anchor, routes};
  }
  return null;
}

export function endpointComparison(graph, leftKey, rightKey) {
  if (leftKey === rightKey) return null;
  const {nodes, incoming} = navigationIndex(graph);
  if (!nodes.has(leftKey) || !nodes.has(rightKey)) return null;

  function pathTo(key) {
    const path = [];
    const visited = new Set();
    for (let node = nodes.get(key); node && !visited.has(node.key); node = incoming.get(node.key)?.node) {
      visited.add(node.key);
      path.push(node);
    }
    return path.reverse();
  }

  const left = pathTo(leftKey);
  const right = pathTo(rightKey);
  let sharedLength = 0;
  while (left[sharedLength] && left[sharedLength] === right[sharedLength]) sharedLength += 1;
  return {
    anchor: left[sharedLength - 1] ?? null,
    routes: [
      {key: leftKey, nodes: left.slice(sharedLength)},
      {key: rightKey, nodes: right.slice(sharedLength)},
    ],
  };
}
