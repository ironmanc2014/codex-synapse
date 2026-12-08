import {threadTitle} from './graph.js';
import {createTurnSearchIndex} from './turn-search-index.js';

function turnSearchThreadKeys(graph, threadId) {
  const last = graph.nodes.findLast(node => node.thread.id === threadId);
  const parents = new Map(graph.edges.map(edge => [edge.target, edge.source]));
  const keys = new Set();
  for (let key = last?.key; key && !keys.has(key); key = parents.get(key)) keys.add(key);
  return keys;
}

export function createTurnSearch({loadText, selectTurn}) {
  const get = suffix => document.getElementById('turn-search-' + suffix);
  const dialog = get('dialog');
  const input = get('input');
  const scope = get('scope');
  const status = get('status');
  const results = get('results');
  const retry = get('retry');
  let data;
  let threadKeys = new Set();
  let sourceThreadId;
  let missingThreads = 0;

  function inScope(requirement) {
    return scope.value === 'workspace' || requirement.keys.some(key => threadKeys.has(key));
  }

  function renderResults(hits) {
    const focusedKey = document.activeElement?.dataset.turnSearchKey;
    const items = hits.map(hit => {
      const node = data.nodes.get(hit.key);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'turn-search-result';
      button.dataset.turnSearchKey = node.key;
      const heading = document.createElement('span');
      heading.className = 'turn-search-result__title';
      heading.textContent = threadTitle(node.thread) + ' · 第 ' + node.ordinal + ' 轮';
      const label = document.createElement('span');
      label.className = 'turn-search-result__meta';
      label.textContent = hit.field === 'question' ? '提问' : '回复';
      const excerpt = document.createElement('span');
      excerpt.className = 'turn-search-result__excerpt';
      for (const part of hit.excerpt) {
        if (part.match) {
          const mark = document.createElement('mark');
          mark.textContent = part.text;
          excerpt.append(mark);
        } else excerpt.append(part.text);
      }
      button.append(heading, label, excerpt);
      const row = document.createElement('li');
      row.append(button);
      return row;
    });
    results.replaceChildren(...items);
    if (focusedKey) {
      const replacement = items.find(item => item.firstElementChild.dataset.turnSearchKey === focusedKey);
      if (replacement) replacement.firstElementChild.focus({preventScroll: true});
      else input.focus({preventScroll: true});
    }
  }

  function render() {
    if (!data || !dialog.open) return;
    const query = input.value.trim();
    if (!query) {
      results.replaceChildren();
      status.textContent = '';
      retry.hidden = true;
      return;
    }
    const {total, hits} = data.index.search(query, {keys: scope.value === 'thread' ? threadKeys : undefined});
    const requirements = [...data.requirements.values()].filter(inScope);
    const failed = requirements.filter(item => item.failed).length;
    const pending = requirements.length - failed;
    const messages = [];
    if (total) messages.push('找到 ' + total + ' 轮' + (total > hits.length ? '，显示前 ' + hits.length + ' 轮。' : '。'));
    else if (!pending && !failed && !missingThreads) messages.push('没有匹配的轮次。');
    if (pending) messages.push('正在搜索较长的提问和回复…');
    if (failed) messages.push(failed + ' 个会话的长内容读取失败。');
    if (missingThreads && scope.value === 'workspace') messages.push(missingThreads + ' 个会话尚未读入地图。');
    status.textContent = messages.join(' ');
    retry.hidden = !failed;
    renderResults(hits);
  }

  function queueLongText() {
    if (!data || !dialog.open || !input.value.trim()) return;
    const batch = data;
    const requirements = [...batch.requirements.values()];
    let running = requirements.filter(item => item.running).length;
    for (const item of requirements) {
      if (running >= 3) break;
      if (item.running || item.failed || !inScope(item)) continue;
      item.running = true;
      running += 1;
      settleLongText(batch, item);
    }
  }

  async function settleLongText(batch, item) {
    try {
      const thread = await loadText(item.thread);
      if (data !== batch) return;
      batch.index.fill(item.thread.id, thread.turns);
      const returned = new Set(thread.turns.map(turn => turn.id));
      item.failed = item.keys.some(key => !returned.has(batch.nodes.get(key).turn.id));
      if (!item.failed) batch.requirements.delete(item.thread.id);
    } catch {
      item.failed = true;
    } finally {
      item.running = false;
      if (data === batch) {
        render();
        queueLongText();
      }
    }
  }

  function update() {
    render();
    queueLongText();
  }

  function choose(button) {
    if (!button) return;
    const key = button.dataset.turnSearchKey;
    const resume = {key, query: input.value, scope: scope.value, threadId: sourceThreadId, scroll: results.scrollTop};
    dialog.close();
    selectTurn(key, resume);
  }

  get('close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (!dialog.open) results.replaceChildren();
  });
  input.addEventListener('input', update);
  scope.addEventListener('change', update);
  retry.addEventListener('click', () => {
    for (const item of data.requirements.values()) {
      if (inScope(item)) item.failed = false;
    }
    input.focus({preventScroll: true});
    update();
  });
  results.addEventListener('click', event => choose(event.target.closest('[data-turn-search-key]')));
  dialog.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    const buttons = [...results.querySelectorAll('[data-turn-search-key]')];
    if (event.target === input && event.key === 'Enter' && buttons.length) {
      event.preventDefault();
      choose(buttons[0]);
      return;
    }
    const from = buttons.indexOf(event.target);
    if (from < 0 && event.target !== input) return;
    if (!['ArrowDown', 'ArrowUp'].includes(event.key) || !buttons.length) return;
    event.preventDefault();
    const next = from + (event.key === 'ArrowDown' ? 1 : -1);
    const control = next < 0 ? input : buttons[Math.min(next, buttons.length - 1)];
    control.focus();
  });

  return {
    invalidate() {
      if (dialog.open) dialog.close();
      data = undefined;
      input.value = '';
    },
    show(graph, {threadId, focused, missing = 0, resume}) {
      if (dialog.open) return;
      if (data?.graph !== graph) {
        const index = createTurnSearchIndex();
        index.reset(graph.nodes);
        const nodes = new Map(graph.nodes.map(node => [node.key, node]));
        const requirements = new Map();
        for (const node of graph.nodes) {
          if (!node.turn?.truncated) continue;
          if (!requirements.has(node.thread.id)) requirements.set(node.thread.id, {thread: node.thread, keys: []});
          requirements.get(node.thread.id).keys.push(node.key);
        }
        data = {graph, index, nodes, requirements};
        scope.value = focused && threadId ? 'thread' : 'workspace';
        input.value = '';
      }
      sourceThreadId = resume ? resume.threadId : threadId;
      threadKeys = turnSearchThreadKeys(graph, sourceThreadId);
      missingThreads = missing;
      if (resume) {
        input.value = resume.query;
        scope.value = resume.scope;
      }
      scope.querySelector('[value="thread"]').disabled = !threadKeys.size;
      if (!threadKeys.size) scope.value = 'workspace';
      dialog.showModal();
      input.select();
      update();
      if (resume) {
        const button = [...results.querySelectorAll('[data-turn-search-key]')]
          .find(candidate => candidate.dataset.turnSearchKey === resume.key);
        button?.focus({preventScroll: true});
        results.scrollTop = resume.scroll;
      }
    },
  };
}
