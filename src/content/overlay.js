(() => {
  if (globalThis.__TCT_OVERLAY_INSTALLED__) return;
  globalThis.__TCT_OVERLAY_INSTALLED__ = true;

  const POS_KEY = 'tct_overlay_pos_v1';
  const HOST_ID = 'tct-overlay-host';

  const existing = document.getElementById(HOST_ID);
  if (existing) existing.remove();

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; }
    .tct-box {
      position: fixed;
      left: 50%;
      bottom: 64px;
      transform: translateX(-50%);
      width: min(760px, 88vw);
      max-height: 40vh;
      padding: 10px 42px 10px 14px;
      border-radius: 12px;
      background: rgba(12, 18, 30, var(--tct-bg-opacity, 0.58));
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      font-family: 'Microsoft YaHei UI', 'Segoe UI', system-ui, sans-serif;
      color: #ffffff;
      pointer-events: auto;
      cursor: move;
      user-select: none;
      overflow-y: auto;
      transition: opacity 0.2s ease, background-color 0.2s ease;
    }
    .tct-box.is-locked {
      pointer-events: none;
      cursor: default;
      border-color: transparent;
      box-shadow: none;
    }
    .tct-box.is-hidden {
      display: none !important;
    }
    .tct-controls {
      position: absolute;
      top: 8px;
      right: 8px;
      display: flex;
      align-items: center;
      opacity: 0;
      transition: opacity 0.18s ease;
    }
    .tct-box:hover .tct-controls {
      opacity: 1;
    }
    .tct-box.is-locked .tct-controls {
      display: none;
    }
    .tct-btn {
      width: 24px;
      height: 24px;
      margin-left: 6px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.2);
      background: rgba(15, 23, 42, 0.78);
      color: #e2e8f0;
      font-size: 11px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0;
    }
    .tct-btn:hover {
      background: rgba(30, 41, 59, 0.95);
      border-color: rgba(56, 189, 248, 0.7);
    }
    .tct-status {
      font-size: 12px;
      color: #7dd3fc;
      margin-bottom: 4px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .tct-status.is-empty {
      display: none;
    }
    .tct-lines {
      display: flex;
      flex-direction: column;
    }
    .tct-line {
      margin-bottom: 6px;
    }
    .tct-line:last-child {
      margin-bottom: 0;
    }
    .tct-orig {
      font-size: max(12px, calc(var(--tct-font-size, 18px) - 4px));
      line-height: 1.35;
      color: rgba(226, 232, 240, 0.92);
      text-shadow: -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000;
      margin-bottom: 2px;
    }
    .tct-trans {
      font-size: var(--tct-font-size, 18px);
      font-weight: 700;
      line-height: 1.36;
      color: #ffffff;
      text-shadow:
        -1.5px -1.5px 0 rgba(5, 10, 20, 0.95),
         1.5px -1.5px 0 rgba(5, 10, 20, 0.95),
        -1.5px  1.5px 0 rgba(5, 10, 20, 0.95),
         1.5px  1.5px 0 rgba(5, 10, 20, 0.95),
         0 2px 10px rgba(56, 189, 248, 0.45);
    }
    .tct-lines.mode-translated .tct-orig { display: none; }
    .tct-lines.mode-original .tct-trans { display: none; }
    .tct-unlock-pill {
      position: fixed;
      right: 14px;
      bottom: 14px;
      height: 28px;
      padding: 0 10px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.25);
      background: rgba(15, 23, 42, 0.72);
      color: #e2e8f0;
      font-size: 12px;
      cursor: pointer;
      pointer-events: auto;
      display: none;
    }
    .tct-unlock-pill.is-visible {
      display: inline-flex;
      align-items: center;
    }
  `;

  const box = document.createElement('div');
  box.className = 'tct-box';

  const controls = document.createElement('div');
  controls.className = 'tct-controls';

  const btnMode = document.createElement('button');
  btnMode.className = 'tct-btn';
  btnMode.type = 'button';
  btnMode.title = '切换双语 / 仅译文 / 仅原文';
  btnMode.textContent = '语';

  const btnLock = document.createElement('button');
  btnLock.className = 'tct-btn';
  btnLock.type = 'button';
  btnLock.title = '锁定鼠标穿透';
  btnLock.textContent = '锁';

  const btnClose = document.createElement('button');
  btnClose.className = 'tct-btn';
  btnClose.type = 'button';
  btnClose.title = '隐藏字幕';
  btnClose.textContent = '×';

  controls.append(btnMode, btnLock, btnClose);

  const statusBar = document.createElement('div');
  statusBar.className = 'tct-status';
  statusBar.textContent = 'WebGPU 实时字幕就绪';

  const linesEl = document.createElement('div');
  linesEl.className = 'tct-lines mode-bilingual';

  const placeholder = document.createElement('div');
  placeholder.className = 'tct-line';
  placeholder.innerHTML =
    '<div class="tct-orig">Listening to tab audio via local WebGPU ASR…</div>' +
    '<div class="tct-trans">正在监听当前网页音频（本地 WebGPU 识别中），播放视频语音即出字幕</div>';
  linesEl.appendChild(placeholder);

  box.append(controls, statusBar, linesEl);

  const unlockPill = document.createElement('button');
  unlockPill.className = 'tct-unlock-pill';
  unlockPill.type = 'button';
  unlockPill.textContent = '解锁字幕';

  shadow.append(style, box, unlockPill);

  function mountToFullscreenSafeRoot() {
    const parent = document.fullscreenElement || document.documentElement || document.body;
    if (parent && host.parentElement !== parent) {
      parent.appendChild(host);
    }
  }
  mountToFullscreenSafeRoot();
  document.addEventListener('fullscreenchange', mountToFullscreenSafeRoot);

  let currentConfig = {
    displayMode: 'bilingual',
    fontSize: 18,
    bgOpacity: 0.58,
    locked: false,
    maxLines: 6
  };
  const items = []; // [{ original, translated, meta }]

  function applyConfig(cfg) {
    if (!cfg) return;
    currentConfig = { ...currentConfig, ...cfg };
    box.style.setProperty('--tct-font-size', `${currentConfig.fontSize || 18}px`);
    box.style.setProperty('--tct-bg-opacity', String(currentConfig.bgOpacity ?? 0.58));
    linesEl.className = `tct-lines mode-${currentConfig.displayMode || 'bilingual'}`;
    box.classList.toggle('is-locked', Boolean(currentConfig.locked));
    unlockPill.classList.toggle('is-visible', Boolean(currentConfig.locked) && !box.classList.contains('is-hidden'));
    trimItems();
  }

  function clearLines() {
    items.length = 0;
    renderLines();
  }

  function hideAndClear() {
    clearLines();
    box.classList.add('is-hidden');
    unlockPill.classList.remove('is-visible');
  }

  function trimItems() {
    const cap = currentConfig.maxLines || 6;
    while (items.length > cap) {
      items.shift();
    }
    renderLines();
  }

  function renderLines() {
    if (items.length === 0) {
      linesEl.innerHTML = '';
      linesEl.appendChild(placeholder);
      return;
    }
    linesEl.innerHTML = '';
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'tct-line';
      const orig = document.createElement('div');
      orig.className = 'tct-orig';
      orig.textContent = item.original || '';
      const trans = document.createElement('div');
      trans.className = 'tct-trans';
      trans.textContent = item.translated || '';
      row.append(orig, trans);
      linesEl.appendChild(row);
    }
    box.scrollTop = box.scrollHeight;
  }

  function applyStatus(st) {
    if (!st) return;
    if (st.state === 'loading_model' && st.progress) {
      statusBar.classList.remove('is-empty');
      statusBar.textContent = `加载 ${st.progress.device?.toUpperCase() || 'WebGPU'} 模型：${st.progress.percent || 0}%`;
    } else if (st.state === 'listening') {
      box.classList.remove('is-hidden');
      statusBar.classList.remove('is-empty');
      statusBar.textContent = `本地 ${String(st.deviceUsed || 'webgpu').toUpperCase()} 识别中`;
    } else if (st.state === 'error') {
      box.classList.remove('is-hidden');
      statusBar.classList.remove('is-empty');
      statusBar.textContent = `异常: ${st.message || ''}`;
    } else if (st.state === 'idle') {
      statusBar.classList.remove('is-empty');
      statusBar.textContent = st.message || '已停止监听';
    }
  }

  function addCaption(cap) {
    if (!cap || !cap.original) return;
    box.classList.remove('is-hidden');
    if (cap.isRevision && cap.previousText) {
      const idx = items.findIndex((it) => it.original === cap.previousText);
      if (idx >= 0) {
        items[idx] = { original: cap.original, translated: cap.translated || '' };
        renderLines();
        return;
      }
    }
    items.push({ original: cap.original, translated: cap.translated || '' });
    trimItems();
  }

  // Dragging with persistent coordinates
  chrome.storage?.local.get(POS_KEY, (obj) => {
    const pos = obj?.[POS_KEY];
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
      box.style.left = `${pos.left}px`;
      box.style.top = `${pos.top}px`;
      box.style.bottom = 'auto';
      box.style.transform = 'none';
    }
  });

  let dragState = null;
  box.addEventListener('mousedown', (e) => {
    if (currentConfig.locked || e.button !== 0 || e.composedPath().some((el) => el === controls)) return;
    const rect = box.getBoundingClientRect();
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.bottom = 'auto';
    box.style.transform = 'none';
    dragState = {
      startX: e.clientX,
      startY: e.clientY,
      origLeft: rect.left,
      origTop: rect.top
    };
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragState) return;
    const left = Math.max(8, Math.min(window.innerWidth - box.offsetWidth - 8, dragState.origLeft + (e.clientX - dragState.startX)));
    const top = Math.max(8, Math.min(window.innerHeight - box.offsetHeight - 8, dragState.origTop + (e.clientY - dragState.startY)));
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
  });

  window.addEventListener('mouseup', () => {
    if (!dragState) return;
    const rect = box.getBoundingClientRect();
    dragState = null;
    chrome.storage?.local.set({ [POS_KEY]: { left: Math.round(rect.left), top: Math.round(rect.top) } });
  });

  btnMode.addEventListener('click', (e) => {
    e.stopPropagation();
    const order = ['bilingual', 'translated', 'original'];
    const next = order[(order.indexOf(currentConfig.displayMode) + 1) % order.length];
    chrome.runtime.sendMessage({ type: 'BG_UPDATE_CONFIG', patch: { displayMode: next } });
  });

  btnLock.addEventListener('click', (e) => {
    e.stopPropagation();
    chrome.runtime.sendMessage({ type: 'BG_UPDATE_CONFIG', patch: { locked: true } });
  });

  unlockPill.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'BG_UPDATE_CONFIG', patch: { locked: false } });
  });

  btnClose.addEventListener('click', (e) => {
    e.stopPropagation();
    box.classList.add('is-hidden');
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return false;
    if (msg.type === 'TCT_PING') {
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'TCT_INIT') {
      if (msg.reset) {
        clearLines();
      }
      box.classList.remove('is-hidden');
      applyConfig(msg.config);
      applyStatus(msg.state);
    } else if (msg.type === 'TCT_CLEAR') {
      clearLines();
    } else if (msg.type === 'TCT_HIDE_AND_CLEAR') {
      hideAndClear();
    } else if (msg.type === 'TCT_CONFIG') {
      applyConfig(msg.config);
    } else if (msg.type === 'TCT_STATUS') {
      applyStatus(msg.state);
    } else if (msg.type === 'TCT_CAPTION') {
      addCaption(msg.caption);
    }
    return false;
  });
})();
