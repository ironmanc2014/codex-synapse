export function initPreferences({layout, save, version = ''}) {
  const settingsDialog = document.getElementById('settings-dialog');
  const settingsFields = [...settingsDialog.querySelectorAll('select[name]')];
  const quickPromptsField = document.getElementById('settings-quick-prompts');
  const settingsStatus = document.getElementById('settings-status');
  const root = document.documentElement;
  const listeners = new Set();
  const defaults = {
    theme: 'follow',
    readingSize: 'normal',
    wheelMode: 'pan',
    wheelSpeed: 'normal',
    sendKey: 'modifier-enter',
    quickPrompts: ['请举一个例子', '请解释得更具体', '有哪些替代方案？'],
  };

  function readQuickPrompts(value) {
    return [...new Set(value.filter(entry => typeof entry === 'string')
      .map(entry => entry.trim()).filter(Boolean))];
  }

  function normalize(stored) {
    const normalized = {};
    for (const field of settingsFields) {
      const value = stored?.[field.name];
      normalized[field.name] = [...field.options].some(option => option.value === value)
        ? value : defaults[field.name];
    }
    normalized.quickPrompts = readQuickPrompts(Array.isArray(stored?.quickPrompts)
      ? stored.quickPrompts : defaults.quickPrompts);
    return normalized;
  }

  let settings = normalize(layout.preferences);

  function get() {
    return {...settings, quickPrompts: [...settings.quickPrompts]};
  }

  function applySettings() {
    if (settings.theme === 'follow') delete root.dataset.synapseTheme;
    else root.dataset.synapseTheme = settings.theme;
    root.dataset.readingSize = settings.readingSize;
    root.dataset.wheelMode = settings.wheelMode;
    root.dataset.wheelSpeed = settings.wheelSpeed;
  }

  function syncFields() {
    for (const field of settingsFields) field.value = settings[field.name];
    quickPromptsField.value = settings.quickPrompts.join('\n');
  }

  function commit(next) {
    settings = normalize(next);
    layout.preferences = get();
    applySettings();
    save();
    for (const listener of listeners) listener(get());
  }

  function setVersion(nextVersion) {
    document.getElementById('settings-version').textContent = typeof nextVersion === 'string' ? nextVersion : '';
  }

  function open() {
    if (settingsDialog.open) return;
    syncFields();
    settingsStatus.textContent = '';
    settingsDialog.showModal();
  }

  for (const field of settingsFields) {
    field.addEventListener('change', () => commit({...settings, [field.name]: field.value}));
  }
  quickPromptsField.addEventListener('input', () => {
    commit({...settings, quickPrompts: quickPromptsField.value.split(/\r?\n/)});
  });
  document.getElementById('settings-button').addEventListener('click', open);
  document.getElementById('map-settings-button').addEventListener('click', open);
  document.getElementById('settings-close').addEventListener('click', () => settingsDialog.close());
  document.getElementById('settings-reset').addEventListener('click', () => {
    commit(defaults);
    syncFields();
    settingsStatus.textContent = '已恢复默认设置';
  });

  setVersion(version);
  applySettings();
  return {
    get,
    open,
    setVersion,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
