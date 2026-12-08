export function selectedReplyText(scope) {
  const selection = scope?.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed
      || !scope.contains(selection.anchorNode) || !scope.contains(selection.focusNode)) return '';
  return selection.toString().trim();
}

export function formatFollowUpDraft(quote, text) {
  const excerpt = quote ? quote.split(/\r?\n/).map(line => '> ' + line).join('\n') : '';
  return [excerpt, text.trim()].filter(Boolean).join('\n\n');
}

export async function copyFollowUpDraft(text, container, isCurrent) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (!isCurrent()) return false;
    const clipboard = document.createElement('textarea');
    clipboard.value = text;
    clipboard.setAttribute('aria-label', '复制草稿内容');
    clipboard.readOnly = true;
    container.append(clipboard);
    clipboard.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      clipboard.remove();
    }
  }
}

export function createFollowUpDialog({preferences, openThread, onLayoutChange}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'archive-dialog follow-up-dialog';
  dialog.setAttribute('aria-labelledby', 'follow-up-heading');

  function add(parent, tag, className, text = '') {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.textContent = text;
    parent.append(element);
    return element;
  }

  function button(parent, label, className, callback) {
    const control = add(parent, 'button', className, label);
    control.type = 'button';
    control.addEventListener('click', callback);
    return control;
  }

  const heading = add(dialog, 'h2', '', '追问');
  heading.id = 'follow-up-heading';
  const body = add(dialog, 'div', 'follow-up-body');
  const title = add(body, 'p', 'follow-up-target');
  const quote = add(body, 'blockquote', 'follow-up-quote');
  const quick = add(body, 'div', 'follow-up-quick');
  quick.setAttribute('aria-label', '常用追问');
  const input = add(body, 'textarea', 'follow-up-input');
  input.placeholder = '写下你的追问';
  input.setAttribute('aria-label', '追问草稿');
  input.maxLength = 20000;
  const note = add(body, 'p', 'follow-up-status');
  note.setAttribute('role', 'status');
  const copyBox = add(body, 'textarea', 'follow-up-input');
  copyBox.hidden = true;
  copyBox.readOnly = true;
  copyBox.setAttribute('aria-label', '可手动复制的完整草稿');
  const actions = add(dialog, 'div', 'follow-up-actions');
  const drafts = new Map();
  let context;

  button(actions, '关闭', 'button button--outline', () => close());
  const manualOpen = button(actions, '打开原对话', 'button button--outline', returnToThread);
  manualOpen.hidden = true;
  const continueButton = button(actions, '复制并打开原对话', 'button button--primary', moveToThread);
  document.body.append(dialog);

  function draftText() {
    return formatFollowUpDraft(quote.hidden ? '' : quote.textContent, input.value);
  }

  function remember() {
    if (context && input.value.trim()) drafts.set(context.draftKey, input.value);
    else if (context) drafts.delete(context.draftKey);
  }

  function draftChanged() {
    remember();
    if (!copyBox.hidden) copyBox.value = draftText();
  }

  function close(restoreFocus = true) {
    if (context?.send && context.copying) return false;
    if (!context) return true;
    remember();
    const {opener, mount} = context;
    context = undefined;
    dialog.close();
    if (mount) {
      dialog.classList.remove('is-inline');
      document.body.append(dialog);
      mount.hidden = true;
    }
    onLayoutChange?.(false);
    if (restoreFocus && opener?.isConnected) opener.focus({preventScroll: true});
    return true;
  }

  function refreshQuickPrompts() {
    quick.replaceChildren();
    for (const prompt of preferences.get().quickPrompts) {
      button(quick, prompt, 'button button--outline', () => {
        const prefix = input.value.trimEnd();
        input.value = (prefix ? prefix + '\n' : '') + prompt;
        draftChanged();
        input.focus();
      });
    }
  }

  async function moveToThread() {
    const target = context;
    if (!target || target.copying) return;
    const text = draftText();
    if (!text) {
      note.textContent = '请输入追问内容。';
      input.focus();
      return;
    }
    if (target.demo) {
      note.textContent = '示例模式。切换到本机会话后可继续追问。';
      return;
    }

    target.copying = true;
    continueButton.disabled = true;
    try {
      if (target.send) {
        note.textContent = '正在发送追问…';
        input.readOnly = true;
        try {
          await target.send(text);
          if (context === target) {
            target.copying = false;
            input.value = '';
            close();
          }
        } catch (error) {
          if (context === target) {
            note.textContent = error.deliveryUnknown
              ? '暂未确认发送结果。草稿已保留，请先查看此标签所在的会话。'
              : '发送失败。草稿已保留。' + error.message;
            input.focus();
          }
        } finally {
          input.readOnly = false;
        }
        return;
      }
      const copied = await copyFollowUpDraft(text, dialog, () => context === target && dialog.open);
      if (context !== target || !dialog.open) return;
      if (!copied) {
        copyBox.value = draftText();
        copyBox.hidden = false;
        manualOpen.hidden = false;
        note.textContent = '请复制已选中的草稿，再点「打开原对话」。';
        copyBox.focus();
        copyBox.select();
        return;
      }
      if (draftText() !== text) {
        note.textContent = '草稿已更新，请再次复制。';
        return;
      }
      await returnToThread();
    } finally {
      target.copying = false;
      if (context === target) continueButton.disabled = false;
    }
  }

  async function returnToThread() {
    if (!context || !dialog.open) return;
    const threadId = context.threadId;
    close(false);
    await openThread(threadId);
  }

  preferences.onChange(refreshQuickPrompts);
  input.addEventListener('input', draftChanged);
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    const modified = event.ctrlKey || event.metaKey;
    const enterMode = preferences.get().sendKey === 'enter';
    if (event.shiftKey || event.altKey || (enterMode ? modified : !modified)) return;
    event.preventDefault();
    moveToThread();
  });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || !context?.mount) return;
    event.preventDefault();
    close();
  });
  dialog.addEventListener('close', () => {
    if (!dialog.open) close();
  });

  return {
    isOpen() { return dialog.open; },
    close,
    open(target, mount) {
      const excerpt = (target.quote ?? '').trim().slice(0, 8000);
      const draftKey = target.send ? 'active-thread' : JSON.stringify([target.threadId, target.turnId, excerpt]);
      if (dialog.open && context?.draftKey === draftKey && context.mount === mount) {
        input.focus({preventScroll: Boolean(mount)});
        return;
      }
      if (!close(false)) return;
      context = {threadId: target.threadId, demo: target.demo, send: target.send, draftKey, mount, opener: document.activeElement};
      heading.textContent = target.send ? '新的追问' : mount ? '继续追问' : '追问';
      title.textContent = target.title;
      title.title = target.title;
      quote.textContent = excerpt;
      quote.hidden = !excerpt;
      input.value = drafts.get(context.draftKey) ?? '';
      copyBox.hidden = true;
      manualOpen.hidden = true;
      continueButton.disabled = false;
      continueButton.textContent = target.send ? '发送追问' : '复制并打开原对话';
      note.textContent = target.send ? '' : target.demo ? '示例模式' : '草稿复制后，在对应 Codex 对话中粘贴并发送。';
      refreshQuickPrompts();
      if (mount) {
        dialog.classList.add('is-inline');
        mount.append(dialog);
        mount.hidden = false;
        dialog.show();
      } else {
        dialog.showModal();
      }
      body.scrollTop = 0;
      onLayoutChange?.(true);
      input.focus({preventScroll: Boolean(mount)});
    },
  };
}
