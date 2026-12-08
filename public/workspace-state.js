const layoutKey = 'codex-synapse-layout-v1';

export const MIN_CAMERA_SCALE = 0.2;
export const MAX_CAMERA_SCALE = 4;

export function workspaceKey(cwd = '') {
  return /^[a-z]:[\\/]|^\\\\/i.test(cwd) ? cwd.replaceAll('/', '\\').toLowerCase() : cwd;
}

export function readWorkspaceLayout() {
  let layout;
  try {
    layout = JSON.parse(globalThis.localStorage.getItem(layoutKey));
  } catch {
    // Sandboxed clients may limit storage, but the current view remains usable.
  }
  return {
    positions: layout?.positions ?? {},
    forkPoints: layout?.forkPoints ?? {},
    collapsed: new Set(layout?.collapsed ?? []),
    workspaces: layout?.workspaces ?? {},
    views: layout?.views ?? {},
    switchOffset: layout?.switchOffset ?? {x: 0, y: 0},
    preferences: layout?.preferences,
    readingChoices: layout?.readingChoices && typeof layout.readingChoices === 'object' ? layout.readingChoices : {},
    bookmarks: layout?.bookmarks && typeof layout.bookmarks === 'object' && !Array.isArray(layout.bookmarks) ? layout.bookmarks : {},
    welcomeSeen: layout?.welcomeSeen === true,
  };
}

export function writeWorkspaceLayout(layout) {
  try {
    globalThis.localStorage.setItem(layoutKey, JSON.stringify({...layout, collapsed: [...layout.collapsed]}));
  } catch {
    // Keep the layout in memory if storage is blocked or full.
  }
}

export function validCamera(camera) {
  return camera && Number.isFinite(camera.x) && Number.isFinite(camera.y)
    && Number.isFinite(camera.scale) && camera.scale >= MIN_CAMERA_SCALE && camera.scale <= MAX_CAMERA_SCALE;
}
