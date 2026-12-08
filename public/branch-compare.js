import {copyFollowUpDraft, formatFollowUpDraft, selectedReplyText} from './follow-up.js';
import {assistantText, preview, threadTitle} from './graph.js';

export function createBranchComparison({loadTurn, renderTurn, titleForNode, openThread}) {
  const get = suffix => document.getElementById('compare-' + suffix);
  const dialog = get('dialog');
  const heading = get('heading');
  const close = get('close');
  const anchorTitle = get('anchor-title');
  const anchorDetails = anchorTitle.closest('details');
  const anchorBody = get('anchor');
  const form = get('quote-form');
  const quote = get('quote-preview');
  const target = get('quote-target');
  const input = get('quote-draft');
  const copyBox = get('quote-copy');
  const manualOpen = get('quote-open');
  const status = get('quote-status');
  const submit = get('quote-submit');
  const cancel = get('quote-cancel');
  const previous = get('prev');
  const next = get('next');
  const start = get('start');
  const endpoints = get('endpoints');
  const columns = ['left', 'right'].map(side => ({
    select: get(side), label: get(side + '-label'), body: get(side + '-body'), meta: get(side + '-meta'), quote: get(side + '-quote'),
  }));
  let current;
  let turnRequest = 0;
  let offset = 0;
  let busy = false;
  let quoteOpener;

  function showMessage(body, text, retry) {
    const message = document.createElement('p');
    message.className = 'detail-empty';
    message.textContent = text;
    body.replaceChildren(message);
    if (retry) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button button--outline';
      button.textContent = '重试';
      button.addEventListener('click', retry);
      body.append(button);
    }
  }

  async function showTurn(body, node, isCurrent, retry = () => showTurn(body, node, isCurrent)) {
    showMessage(body, '正在读取轮次…');
    try {
      const turn = await loadTurn(node);
      if (!isCurrent()) return null;
      const content = renderTurn(turn);
      body.replaceChildren(...content);
      return {turn, reply: content[1].querySelector('.detail-text')};
    } catch {
      if (isCurrent()) showMessage(body, '读取轮次失败。', retry);
      return null;
    }
  }

  function selectedRoutes() {
    if (current.fixedRoutes) return current.routes;
    return columns.map(column => current.routes.find(route => route.key === column.select.value));
  }

  function turnCount(route) {
    return route.nodes[0]?.turn ? route.nodes.length : 0;
  }

  async function showColumn(column, route, request) {
    const atAnchor = current.fixedRoutes && route.key === current.anchor?.key;
    const node = offset === null ? route.nodes.at(-1) ?? (atAnchor ? current.anchor : null) : route.nodes[offset];
    const endpoint = current.fixedRoutes && node?.key === route.key;
    column.reply = null;
    column.excerpt = '';
    column.quote.disabled = true;
    column.body.scrollTop = 0;
    column.meta.textContent = node?.turn ? '会话第 ' + node.ordinal + ' 轮' : '';
    if (node?.turn && endpoint) column.meta.textContent += atAnchor ? ' · 共同起点' : ' · 所选回合';
    if (!node?.turn) {
      let message = '这条路线已读完。';
      if (node || turnCount(route) === 0) message = '这条路线还没有独立回合。';
      if (atAnchor) message = '所选回合是共同起点。展开上方可查看。';
      showMessage(column.body, message);
      return;
    }
    const isCurrent = () => dialog.open && request === turnRequest;
    const result = await showTurn(column.body, node, isCurrent, () => showColumn(column, route, request));
    if (!result || !isCurrent()) return;
    column.reply = result.reply;
    column.threadId = node.thread.id;
    column.quote.disabled = !assistantText(result.turn);
  }

  function renderRounds() {
    const routes = selectedRoutes();
    const {fixedRoutes, anchor} = current;
    const count = Math.max(...routes.map(route => fixedRoutes ? route.nodes.length : turnCount(route)));
    const atEndpoints = offset === null;
    if (!atEndpoints) offset = Math.max(0, Math.min(offset, count - 1));

    let step;
    if (fixedRoutes) {
      const position = atEndpoints ? '所选轮次' : '第 ' + (offset + 1) + ' / ' + count + ' 步';
      step = anchor ? position : '无共同回合 · ' + position;
      start.setAttribute('aria-pressed', String(offset === 0));
      endpoints.setAttribute('aria-pressed', String(atEndpoints));
    } else {
      step = count ? '分叉后第 ' + (offset + 1) + ' / ' + count + ' 轮' : '等待分支产生新轮次';
    }
    get('step').textContent = step;
    previous.disabled = atEndpoints || offset === 0;
    next.disabled = atEndpoints || offset + 1 >= count;
    const request = ++turnRequest;
    columns.forEach((column, index) => {
      if (!fixedRoutes) {
        for (const option of column.select.options) option.disabled = option.value === routes[1 - index].key;
      }
      showColumn(column, routes[index], request);
    });
  }

  function resetQuoteFeedback() {
    copyBox.hidden = true;
    copyBox.value = '';
    manualOpen.hidden = true;
    status.textContent = '';
  }

  function stageQuote(column) {
    if (!current || busy) return;
    const excerpt = column.excerpt || selectedReplyText(column.reply);
    column.excerpt = '';
    if (!excerpt || excerpt.length > 8000) {
      status.textContent = excerpt ? '请选取 8,000 字以内的回复片段。' : '选中回复文字后，再点「引用到会话」。';
      return;
    }
    if (form.hidden) target.value = column.threadId;
    quote.textContent = excerpt;
    quoteOpener = column.quote;
    form.hidden = false;
    resetQuoteFeedback();
    input.focus();
  }

  function disableQuoteControls(disabled) {
    busy = disabled;
    for (const control of [target, input, submit, cancel, manualOpen]) control.disabled = disabled;
  }

  async function deliverDraft(copyFirst) {
    const snapshot = current;
    if (!snapshot || busy || form.hidden || !target.value) return;
    const matches = () => current === snapshot && dialog.open;
    const threadId = target.value;
    const text = formatFollowUpDraft(quote.textContent, input.value);
    if (snapshot.demo) {
      copyBox.value = text;
      copyBox.hidden = false;
      status.textContent = '示例模式。下面可查看完整草稿。';
      copyBox.focus();
      copyBox.select();
      return;
    }
    disableQuoteControls(true);
    let selectCopyBox = false;
    try {
      if (copyFirst) {
        resetQuoteFeedback();
        const copied = await copyFollowUpDraft(text, dialog, matches);
        if (!matches()) return;
        if (!copied) {
          copyBox.value = text;
          copyBox.hidden = false;
          manualOpen.hidden = false;
          status.textContent = '复制草稿失败。请手动复制，然后打开目标会话。';
          selectCopyBox = true;
          return;
        }
        status.textContent = '已复制草稿。正在打开目标会话…';
      }
      try {
        const confirmed = await openThread(threadId);
        if (!matches()) return;
        const copyStatus = copyBox.hidden ? '已复制草稿。' : '草稿可手动复制。';
        status.textContent = copyStatus + (confirmed ? '已打开目标会话。' : '已请求打开目标会话。') + '请在 Codex 中粘贴。';
        manualOpen.hidden = Boolean(confirmed);
      } catch {
        if (!matches()) return;
        status.textContent = (copyBox.hidden ? '已复制草稿。' : '草稿可手动复制。') + '打开目标会话失败，可以重试。';
        manualOpen.hidden = false;
      }
    } finally {
      if (matches()) {
        disableQuoteControls(false);
        if (selectCopyBox) {
          copyBox.focus();
          copyBox.select();
        }
      }
    }
  }

  for (const column of columns) {
    column.select.addEventListener('change', renderRounds);
    column.quote.addEventListener('pointerdown', () => { column.excerpt = selectedReplyText(column.reply); });
    column.quote.addEventListener('click', () => stageQuote(column));
  }
  for (const [button, fallback, delta] of [[previous, next, -1], [next, previous, 1]]) {
    button.addEventListener('click', () => {
      offset += delta;
      renderRounds();
      if (button.disabled) fallback.focus({preventScroll: true});
    });
  }
  for (const [button, destination] of [[start, 0], [endpoints, null]]) {
    button.addEventListener('click', () => {
      if (!current?.fixedRoutes || offset === destination) return;
      offset = destination;
      renderRounds();
    });
  }
  close.addEventListener('click', () => dialog.close());
  anchorDetails.addEventListener('toggle', () => {
    const snapshot = current;
    if (!snapshot?.anchor?.turn || !anchorDetails.open || anchorBody.childElementCount) return;
    showTurn(anchorBody, snapshot.anchor, () => current === snapshot && dialog.open);
  });
  form.addEventListener('submit', event => { event.preventDefault(); deliverDraft(true); });
  manualOpen.addEventListener('click', () => deliverDraft(false));
  cancel.addEventListener('click', () => {
    form.hidden = true;
    input.value = '';
    resetQuoteFeedback();
    (quoteOpener?.disabled ? get('close') : quoteOpener)?.focus();
  });
  input.addEventListener('input', resetQuoteFeedback);
  target.addEventListener('change', resetQuoteFeedback);
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    current = null;
    ++turnRequest;
    quote.textContent = '';
    input.value = '';
    resetQuoteFeedback();
    anchorBody.replaceChildren();
    for (const column of columns) {
      column.body.replaceChildren();
      column.reply = null;
      column.excerpt = '';
    }
  });

  return {
    show(comparison, {demo, threads, focusKey, fixedRoutes = false}) {
      if (dialog.open) return;
      current = {...comparison, demo, fixedRoutes};
      offset = fixedRoutes ? null : 0;
      const {anchor, routes} = comparison;
      heading.textContent = fixedRoutes ? '回合对照' : '分支对照';
      close.title = '关闭' + heading.textContent;
      close.setAttribute('aria-label', close.title);
      start.hidden = !fixedRoutes;
      endpoints.hidden = !fixedRoutes;
      anchorDetails.hidden = !anchor?.turn;
      if (anchor?.turn) anchorTitle.textContent = '共同起点 · 第 ' + anchor.ordinal + ' 轮 · ' + preview(titleForNode(anchor), 85);
      anchorDetails.open = false;
      anchorBody.replaceChildren();
      const focused = routes.findIndex(route => route.nodes.some(node => node.key === focusKey));
      columns.forEach((column, index) => {
        const label = fixedRoutes ? ['左侧所选回合', '右侧所选回合'][index] : ['分支一', '分支二'][index];
        column.label.textContent = label;
        column.body.setAttribute('aria-label', label + '的轮次内容');
        column.select.disabled = fixedRoutes;
        if (fixedRoutes) {
          const route = routes[index];
          const endpoint = route.nodes.at(-1) ?? anchor;
          const round = endpoint.turn ? '第 ' + endpoint.ordinal + ' 轮 · ' + preview(titleForNode(endpoint), 34) : '等待追问';
          column.select.replaceChildren(new Option(threadTitle(endpoint.thread) + ' · ' + round, route.key));
        } else {
          column.select.replaceChildren(...routes.map(({key, nodes}) => {
            const first = nodes[0];
            const prefix = first.thread.id === anchor.thread.id ? '原会话 · ' : '';
            const title = prefix + threadTitle(first.thread);
            return new Option(first.turn ? title + ' · ' + preview(titleForNode(first), 34) : title + ' · 等待追问', key);
          }));
          column.select.selectedIndex = index === 1 && focused > 0 ? focused : index;
        }
        column.quote.hidden = threads.length === 0;
      });
      target.replaceChildren(...threads.map(thread => new Option(threadTitle(thread), thread.id)));
      disableQuoteControls(false);
      form.hidden = true;
      quote.textContent = '';
      input.value = '';
      resetQuoteFeedback();
      dialog.showModal();
      renderRounds();
    },
  };
}
