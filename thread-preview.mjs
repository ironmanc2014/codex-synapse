const TOOL_TYPES = new Set([
  'commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall',
  'webSearch', 'imageView', 'imageGeneration', 'collabAgentToolCall',
]);

function textPreview(limit, separatorLength) {
  let used = 0;
  let truncated = false;
  return {
    take(text) {
      if (typeof text !== 'string' || !text) return '';
      const separator = used ? separatorLength : 0;
      const available = Math.max(0, limit - used - separator);
      const visible = text.length <= available
        ? text
        : text.slice(0, available).replace(/[\uD800-\uDBFF]$/, '');
      if (visible.length < text.length) truncated = true;
      if (visible) used += separator + visible.length;
      return visible;
    },
    get truncated() {
      return truncated;
    },
  };
}

export function projectMapTurn(turn) {
  const user = textPreview(3_000, 1);
  const assistant = textPreview(12_000, 2);
  const items = [];
  for (const item of turn.items ?? []) {
    const { id, type } = item;
    if (type === 'userMessage') {
      const content = [];
      for (const block of item.content ?? []) {
        const text = user.take(block.type === 'text' ? block.text : '[附件]');
        if (text) content.push({ type: 'text', text });
      }
      items.push({ id, type, content });
    } else if (type === 'agentMessage') {
      const text = assistant.take(item.text);
      if (text) items.push({ id, type, text, phase: item.phase });
    } else if (TOOL_TYPES.has(type)) {
      items.push({ id, type, status: item.status, exitCode: item.exitCode });
    }
  }
  const { id, clientTurnId, rootTurnId, status, startedAt, completedAt, durationMs } = turn;
  return {
    id, clientTurnId, rootTurnId, status, startedAt, completedAt, durationMs, items,
    truncated: user.truncated || assistant.truncated,
  };
}

export function projectThreadForMap(result) {
  const { thread } = result;
  return { ...result, thread: { ...thread, turns: (thread.turns ?? []).map(projectMapTurn) } };
}

function projectSearchTurn({ id, items }) {
  const messages = [];
  for (const item of items ?? []) {
    if (item.type === 'userMessage') {
      const content = [];
      for (const block of item.content ?? []) {
        const text = block.type === 'text' ? block.text : '[附件]';
        if (typeof text === 'string' && text) content.push({ type: 'text', text });
      }
      messages.push({ type: 'userMessage', content });
    } else if (item.type === 'agentMessage' && typeof item.text === 'string' && item.text) {
      messages.push({ type: 'agentMessage', text: item.text });
    }
  }
  return { id, items: messages };
}

export function projectThreadForSearch({ thread }) {
  return { thread: { id: thread.id, turns: (thread.turns ?? []).map(projectSearchTurn) } };
}
