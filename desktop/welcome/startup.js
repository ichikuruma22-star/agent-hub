(() => {
  const card = document.querySelector('.startup-card');
  const statusEl = document.getElementById('status');
  const detailEl = document.getElementById('detail');
  const actionsEl = document.getElementById('actions');
  const installNodeBtn = document.getElementById('installNodeBtn');
  const retryBtn = document.getElementById('retry');
  const useBuiltinBtn = document.getElementById('useBuiltinBtn');
  const settingsToggleBtn = document.getElementById('settingsToggle');
  const roomForm = document.getElementById('roomForm');
  const roomPortInput = document.getElementById('roomPort');
  const roomDirInput = document.getElementById('roomDir');
  const closeToTrayInput = document.getElementById('closeToTray');
  const formErrorEl = document.getElementById('formError');
  const saveConnectBtn = document.getElementById('saveConnectBtn');
  const formBuiltinBtn = document.getElementById('formBuiltinBtn');
  const cancelSettingsBtn = document.getElementById('cancelSettingsBtn');
  const configPathEl = document.getElementById('configPath');
  const versionLabelEl = document.getElementById('versionLabel');

  const params = new URLSearchParams(window.location.search);
  const isSwitchMode = params.get('switch') === '1';

  function getTauri() {
    return window.__TAURI__ || null;
  }

  const dirty = new Set();
  let configRequest;
  let config;
  let saving = false;
  let needsNode = false;
  let editor = 0;

  function syncActions() {
    const expanded = !roomForm.hidden;
    const error = card.dataset.phase === 'error';
    settingsToggleBtn.setAttribute('aria-expanded', String(expanded));
    actionsEl.hidden = expanded || !error;
    installNodeBtn.hidden = !needsNode;
    useBuiltinBtn.hidden = needsNode;
    retryBtn.className = needsNode ? 'startup-secondary' : 'startup-retry';
    saveConnectBtn.disabled = saving || Boolean(configRequest);
    cancelSettingsBtn.disabled = saving;
    cancelSettingsBtn.textContent = isSwitchMode && card.dataset.phase === 'idle' ? 'Back to room' : 'Cancel';
    formBuiltinBtn.disabled = saving;
    retryBtn.disabled = false;
    useBuiltinBtn.disabled = false;
  }

  function populateEditor(cfg) {
    if (!cfg || roomForm.hidden) return;
    if (!dirty.has(roomPortInput)) roomPortInput.value = String(cfg.port || cfg.default_port || 18790);
    if (!dirty.has(roomDirInput)) roomDirInput.value = cfg.directory || '';
    if (!dirty.has(closeToTrayInput)) closeToTrayInput.checked = cfg.close_to_tray !== false;
    closeToTrayInput.disabled = cfg.tray_available === false;
    if (closeToTrayInput.disabled) {
      closeToTrayInput.checked = false;
      document.getElementById('trayLabel').textContent = 'Tray unavailable. Closing this window quits Agent Hub.';
    }
  }

  function setEditor(expanded) {
    if (expanded === !roomForm.hidden) return;
    const revision = ++editor;
    roomForm.hidden = !expanded;
    formErrorEl.hidden = true;
    dirty.clear();
    syncActions();
    if (!expanded) return;
    if (config) populateEditor(config);
    else loadRoomConfig().then((cfg) => {
      if (revision === editor) populateEditor(cfg);
    });
    roomPortInput.focus();
  }

  roomForm.addEventListener('input', (event) => dirty.add(event.target));

  function applyStatus(detail) {
    if (!detail || typeof detail !== 'object') return;
    const phase = String(detail.phase || 'checking');
    const message = String(detail.message || 'Opening your room…');
    const attempt = Number(detail.attempt || 1);
    const action = detail.action ? String(detail.action) : '';
    const extraDetail = detail.detail ? String(detail.detail) : '';

    if (card) card.dataset.phase = phase;
    if (statusEl) statusEl.textContent = message;

    if (detailEl) {
      if (phase === 'error') {
        const text = extraDetail || (attempt > 1 ? `Stopped after ${attempt} attempts` : '');
        detailEl.textContent = text;
        detailEl.hidden = !text;
      } else if (phase !== 'connected' && phase !== 'idle' && attempt > 1) {
        detailEl.textContent = `Attempt ${attempt} · Retrying automatically…`;
        detailEl.hidden = false;
      } else {
        detailEl.textContent = '';
        detailEl.hidden = true;
      }
    }

    const isError = phase === 'error';
    needsNode = isError && action === 'install_node';
    const wantsSettings = isError && action === 'open_settings';

    if (wantsSettings) setEditor(true);
    else if (!isError && phase !== 'idle') setEditor(false);
    syncActions();
  }

  window.__ahubConnectStatus = function onNativeConnectStatus(detail) {
    applyStatus(detail);
    window.dispatchEvent(new CustomEvent('connect-status', { detail }));
  };

  function loadRoomConfig() {
    if (configRequest) return configRequest;
    const invoke = getTauri()?.core?.invoke;
    if (!invoke) return Promise.resolve(null);
    configRequest = invoke('get_room_config').then((cfg) => {
      config = cfg;
      if (cfg.config_file) {
        configPathEl.textContent = cfg.config_file;
        document.getElementById('configDetails').hidden = false;
      }
      if (cfg.version) versionLabelEl.textContent = `v${cfg.version}`;
      return cfg;
    }).catch(() => null).finally(() => {
      configRequest = null;
      syncActions();
    });
    syncActions();
    return configRequest;
  }

  function triggerReconnect() {
    if (formErrorEl) formErrorEl.hidden = true;
    setEditor(false);
    applyStatus({ phase: 'checking', message: 'Opening your room…', attempt: 1 });
    const tauri = getTauri();
    if (tauri?.core?.invoke) {
      tauri.core.invoke('reconnect_room').catch(() => {
        window.location.replace('index.html');
      });
    } else {
      window.location.replace('index.html');
    }
  }

  async function switchToBuiltinRoom() {
    if (formErrorEl) formErrorEl.hidden = true;
    setEditor(false);
    applyStatus({ phase: 'starting', message: 'Starting your local room…', attempt: 1 });
    const tauri = getTauri();
    if (tauri?.core?.invoke) {
      try {
        config = await tauri.core.invoke('use_builtin_room');
      } catch (err) {
        applyStatus({
          phase: 'error',
          message: String(err || 'Could not switch to the built-in local room.'),
          attempt: 1,
        });
      }
    } else {
      window.location.replace('index.html');
    }
  }

  if (installNodeBtn) {
    installNodeBtn.addEventListener('click', async () => {
      const tauri = getTauri();
      if (tauri?.core?.invoke) {
        try {
          await tauri.core.invoke('open_node_download');
        } catch (err) {
          if (detailEl) {
            detailEl.textContent = String(err || 'Open https://nodejs.org/en/download in your browser.');
            detailEl.hidden = false;
          }
        }
      }
    });
  }

  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      retryBtn.disabled = true;
      triggerReconnect();
    });
  }

  if (useBuiltinBtn) {
    useBuiltinBtn.addEventListener('click', () => {
      useBuiltinBtn.disabled = true;
      switchToBuiltinRoom();
    });
  }

  if (formBuiltinBtn) {
    formBuiltinBtn.addEventListener('click', () => {
      formBuiltinBtn.disabled = true;
      switchToBuiltinRoom().finally(() => {
        formBuiltinBtn.disabled = false;
      });
    });
  }

  settingsToggleBtn.addEventListener('click', () => setEditor(true));

  function cancelSettings() {
    if (saving) return;
    if (isSwitchMode && card.dataset.phase === 'idle') {
      triggerReconnect();
    } else {
      setEditor(false);
      settingsToggleBtn.focus();
    }
  }
  cancelSettingsBtn.addEventListener('click', cancelSettings);
  document.addEventListener('keydown', (event) => {
    if (!event.isComposing && event.key === 'Escape' && !roomForm.hidden) {
      event.preventDefault();
      cancelSettings();
    }
  });

  if (roomForm) {
    roomForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (saving || configRequest) return;
      if (formErrorEl) formErrorEl.hidden = true;
      const port = Number(roomPortInput?.value || 0);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        if (formErrorEl) {
          formErrorEl.textContent = 'Enter a valid port between 1 and 65535.';
          formErrorEl.hidden = false;
        }
        return;
      }
      const directory = (roomDirInput?.value || '').trim();
      const closeToTray = closeToTrayInput.disabled ? config?.close_to_tray !== false : closeToTrayInput.checked;
      const tauri = getTauri();
      if (!tauri?.core?.invoke) {
        triggerReconnect();
        return;
      }
      saving = true;
      syncActions();
      try {
        config = await tauri.core.invoke('save_room_config', {
          port,
          directory: directory || null,
          closeToTray,
        });
        triggerReconnect();
      } catch (err) {
        if (formErrorEl) {
          formErrorEl.textContent = String(err || 'Could not save room settings.');
          formErrorEl.hidden = false;
        }
      } finally {
        saving = false;
        syncActions();
      }
    });
  }

  // Subscribe to native Tauri `connect-status` events when running inside Desktop.
  const tauri = getTauri();
  if (tauri?.event?.listen) {
    tauri.event.listen('connect-status', (ev) => {
      applyStatus(ev.payload);
    }).catch(() => {});
  }

  loadRoomConfig();

  if (isSwitchMode) {
    applyStatus({ phase: 'idle', message: 'Choose the local room to open', attempt: 1 });
    setEditor(true);
  }
})();
