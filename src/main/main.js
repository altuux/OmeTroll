const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, WebContentsView, ipcMain, session, globalShortcut } = require('electron');

const DEBUG_LOG_PATH = app.isPackaged
  ? path.join(app.getPath('userData'), 'popup-debug.log')
  : path.join(__dirname, '../../popup-debug.log');
try {
  fs.writeFileSync(DEBUG_LOG_PATH, `--- OmeTroll Debug Log (${new Date().toISOString()}) ---\n`);
} catch (_) {}

function logDebug(msg) {
  const line = `[${new Date().toTimeString().slice(0, 8)}] ${msg}\n`;
  console.log(line.trim());
  try {
    fs.appendFileSync(DEBUG_LOG_PATH, line);
  } catch (_) {}
}

// Allow WebAudio & video autoplay without user gesture and ensure local WebRTC ICE works without mDNS issues
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
if (process.platform === 'linux') {
  // Enable XDG GlobalShortcuts portal so Electron globalShortcut works on Wayland (e.g. KDE Plasma)
  app.commandLine.appendSwitch('enable-features', 'GlobalShortcutsPortal');
}

const TOP_BAR_HEIGHT = 54;
const BOTTOM_DECK_HEIGHT = 340;
const DEFAULT_URL = 'https://ome.tv/';

let adminWindow = null;
let slotAView = null;
let slotBView = null;
let viewsVisible = true;

const CAMERA_LABELS = [
  'HD Pro Webcam C920 (046d:082d)',
  'Logitech C922 Pro Stream Webcam (046d:085c)',
  'Logitech BRIO (046d:085e)',
  'Logitech HD Webcam C270 (046d:0825)',
  'Integrated Webcam (0c45:671e)',
  'Integrated Camera (13d3:56a2)',
  'FaceTime HD Camera (Built-in)',
  'USB2.0 HD UVC WebCam (13d3:5666)',
  'HP Wide Vision HD Camera (0408:5365)',
  'Lenovo EasyCamera (5986:2113)',
  'Razer Kiyo (1532:0e03)',
  'Microsoft LifeCam HD-3000 (045e:0779)',
  'Elgato Facecam (0fd9:0078)',
  'Dell Integrated Webcam HD (0c45:6723)'
];

const MIC_LABELS = [
  'Default - Microphone (Realtek(R) Audio)',
  'Default - Microphone Array (Intel® Smart Sound Technology)',
  'Default - Microphone (High Definition Audio Device)',
  'Default - Microphone (USB Audio Device)',
  'Default - Yeti Stereo Microphone (046d:0ab7)',
  'Default - HyperX SoloCast (03f0:028e)',
  'Default - MacBook Pro Microphone (Built-in)',
  'Default - Headset Microphone (Realtek USB Audio)',
  'Default - Microphone (Conexant SmartAudio HD)',
  'Default - Microphone (AMD Audio Device)'
];

const SPEAKER_LABELS = [
  'Default - Speakers (Realtek(R) Audio)',
  'Default - Speakers (High Definition Audio Device)',
  'Default - Headphones (Realtek USB Audio)',
  'Default - MacBook Pro Speakers (Built-in)',
  'Default - Speakers (Intel® Display Audio)'
];

const CHROME_VERSIONS = [
  '138.0.0.0',
  '139.0.0.0',
  '140.0.0.0',
  '141.0.0.0',
  '142.0.0.0',
  '143.0.0.0',
  '144.0.0.0',
  '145.0.0.0'
];

const HW_CONCURRENCY_OPTIONS = [4, 6, 8, 12, 16];
const DEVICE_MEMORY_OPTIONS = [4, 8];

const WEBGL_PROFILES = [
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 SUPER Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 6700 XT Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 7600 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 770 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)' }
];

const SCREEN_PROFILES = [
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 },
  { width: 1680, height: 1050 },
  { width: 1536, height: 864 },
  { width: 1440, height: 900 },
  { width: 1366, height: 768 }
];

let slotProfiles = null;

function getProfilesPath() {
  return path.join(app.getPath('userData'), 'slot-profiles.json');
}

function randomHex(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

function pickDifferent(list, exclude = []) {
  const excluded = new Set(exclude.filter(Boolean));
  const candidates = list.filter((item) => !excluded.has(item));
  const pool = candidates.length > 0 ? candidates : list;
  return pool[crypto.randomInt(pool.length)];
}

function generateSlotProfile(slotId, previousProfile = null, otherProfile = null) {
  const prevSalt = previousProfile?.canvasSalt || 0;
  const salts = [1, 2, 3, 4, 5, 6, 7, 9, 11, 13].filter((s) => s !== prevSalt && s !== otherProfile?.canvasSalt);
  const audioSalts = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter(
    (s) => s !== previousProfile?.audioSalt && s !== otherProfile?.audioSalt
  );
  const webglCandidates = WEBGL_PROFILES.filter(
    (w) => w.renderer !== previousProfile?.webglRenderer && w.renderer !== otherProfile?.webglRenderer
  );
  const webgl = (webglCandidates.length ? webglCandidates : WEBGL_PROFILES)[
    crypto.randomInt(webglCandidates.length ? webglCandidates.length : WEBGL_PROFILES.length)
  ];
  const screenCandidates = SCREEN_PROFILES.filter(
    (s) => s.width !== previousProfile?.screenWidth && s.width !== otherProfile?.screenWidth
  );
  const scr = (screenCandidates.length ? screenCandidates : SCREEN_PROFILES)[
    crypto.randomInt(screenCandidates.length ? screenCandidates.length : SCREEN_PROFILES.length)
  ];
  return {
    slotId,
    cameraLabel: pickDifferent(CAMERA_LABELS, [previousProfile?.cameraLabel, otherProfile?.cameraLabel]),
    micLabel: pickDifferent(MIC_LABELS, [previousProfile?.micLabel, otherProfile?.micLabel]),
    speakerLabel: pickDifferent(SPEAKER_LABELS, [previousProfile?.speakerLabel, otherProfile?.speakerLabel]),
    cameraDeviceId: randomHex(32),
    cameraGroupId: randomHex(32),
    micDeviceId: randomHex(32),
    micGroupId: randomHex(32),
    speakerGroupId: randomHex(32),
    chromeVersion: pickDifferent(CHROME_VERSIONS, [previousProfile?.chromeVersion, otherProfile?.chromeVersion]),
    hardwareConcurrency: pickDifferent(HW_CONCURRENCY_OPTIONS, [previousProfile?.hardwareConcurrency, otherProfile?.hardwareConcurrency]),
    deviceMemory: pickDifferent(DEVICE_MEMORY_OPTIONS, [previousProfile?.deviceMemory, otherProfile?.deviceMemory]),
    canvasSalt: salts[crypto.randomInt(salts.length)],
    audioSalt: audioSalts[crypto.randomInt(audioSalts.length)],
    webglVendor: webgl.vendor,
    webglRenderer: webgl.renderer,
    screenWidth: scr.width,
    screenHeight: scr.height,
    rotatedAt: new Date().toISOString()
  };
}

function saveSlotProfiles() {
  if (!slotProfiles) return;
  try {
    fs.writeFileSync(getProfilesPath(), JSON.stringify(slotProfiles, null, 2));
  } catch (err) {
    logDebug(`[Profiles] Failed to save slot-profiles.json: ${err.message}`);
  }
}

function ensureSlotProfiles() {
  if (slotProfiles) return slotProfiles;
  let loaded = {};
  try {
    const raw = fs.readFileSync(getProfilesPath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') loaded = parsed;
  } catch (_) {}

  const valid = (p) =>
    p &&
    typeof p.cameraLabel === 'string' &&
    typeof p.cameraDeviceId === 'string' &&
    typeof p.webglRenderer === 'string' &&
    typeof p.screenWidth === 'number' &&
    typeof p.audioSalt === 'number';
  const profA = valid(loaded.A) ? loaded.A : generateSlotProfile('A');
  const profB = valid(loaded.B) ? loaded.B : generateSlotProfile('B', null, profA);
  slotProfiles = { A: profA, B: profB };
  saveSlotProfiles();
  return slotProfiles;
}

function getSlotProfile(slotId) {
  const profiles = ensureSlotProfiles();
  return slotId === 'B' ? profiles.B : profiles.A;
}

function rotateSlotProfile(slotId) {
  const profiles = ensureSlotProfiles();
  const key = slotId === 'B' ? 'B' : 'A';
  const otherKey = key === 'A' ? 'B' : 'A';
  profiles[key] = generateSlotProfile(key, profiles[key], profiles[otherKey]);
  saveSlotProfiles();
  return profiles[key];
}

function getCleanUserAgent(slotId) {
  const defaultUA = app.userAgentFallback || '';
  let ua = defaultUA
    .replace(/\s*Electron\/[^\s]+/g, '')
    .replace(/\s*ometroll\/[^\s]+/gi, '');
  if (slotId === 'A' || slotId === 'B') {
    const profile = getSlotProfile(slotId);
    ua = ua.replace(/Chrome\/\d+\.\d+\.\d+\.\d+/, `Chrome/${profile.chromeVersion}`);
  }
  return ua;
}

function setupSessionPermissions(ses, slotId) {
  ses.setUserAgent(getCleanUserAgent(slotId));

  ses.setPermissionRequestHandler((_webContents, permission, callback) => {
    const allowed = ['media', 'mediaKeySystem', 'clipboard-read', 'fullscreen', 'pointerLock'];
    callback(allowed.includes(permission));
  });

  ses.setPermissionCheckHandler((_webContents, permission) => {
    const allowed = ['media', 'mediaKeySystem', 'clipboard-read', 'fullscreen', 'pointerLock'];
    return allowed.includes(permission);
  });

  // Keep Sec-CH-UA client hints aligned with each slot's spoofed Chrome version
  if (slotId === 'A' || slotId === 'B') {
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      const profile = getSlotProfile(slotId);
      const major = (profile.chromeVersion || '142.0.0.0').split('.')[0];
      const headers = { ...details.requestHeaders };
      for (const key of Object.keys(headers)) {
        const lower = key.toLowerCase();
        if (lower === 'sec-ch-ua') {
          headers[key] = `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not_A Brand";v="24"`;
        } else if (lower === 'sec-ch-ua-full-version-list') {
          headers[key] = `"Chromium";v="${profile.chromeVersion}", "Google Chrome";v="${profile.chromeVersion}", "Not_A Brand";v="24.0.0.0"`;
        }
      }
      callback({ requestHeaders: headers });
    });
  }

  // Strip COOP header so OAuth popups can postMessage back to window.opener
  ses.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'cross-origin-opener-policy') {
        delete headers[key];
      }
    }
    callback({ responseHeaders: headers });
  });
}

function updateViewBounds() {
  if (!adminWindow || !slotAView || !slotBView) return;
  const [winW, winH] = adminWindow.getContentSize();
  const viewH = Math.max(120, winH - TOP_BAR_HEIGHT - BOTTOM_DECK_HEIGHT);
  const halfW = Math.floor(winW / 2);

  slotAView.setBounds({
    x: 10,
    y: TOP_BAR_HEIGHT,
    width: Math.max(200, halfW - 15),
    height: viewH
  });

  slotBView.setBounds({
    x: halfW + 5,
    y: TOP_BAR_HEIGHT,
    width: Math.max(200, winW - halfW - 15),
    height: viewH
  });
}

function createSlotView(slotId, partitionName) {
  const ses = session.fromPartition(partitionName);
  setupSessionPermissions(ses, slotId);

  const view = new WebContentsView({
    webPreferences: {
      partition: partitionName,
      preload: path.join(__dirname, '../preload/slot-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: [`--ometroll-slot=${slotId}`]
    }
  });

  // Mute direct tab speaker output so Admin GUI controls what you hear (monitoring)
  view.webContents.setAudioMuted(true);

  // Forward keyDown events from focused slots so global/modifier keybinds work anywhere
  view.webContents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && !input.isAutoRepeat) {
      adminWindow?.webContents.send('slot:keydown', {
        slotId,
        key: input.key,
        code: input.code,
        control: input.control,
        alt: input.alt,
        shift: input.shift,
        meta: input.meta
      });
    }
  });

  view.webContents.on('did-navigate', (_event, url) => {
    adminWindow?.webContents.send('slot:nav', { slotId, url });
  });

  view.webContents.on('did-navigate-in-page', (_event, url) => {
    adminWindow?.webContents.send('slot:nav', { slotId, url });
  });

  view.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2 || /auth|login|oauth|token|opener|cookie|popup/i.test(message)) {
      logDebug(`[Slot ${slotId} console(${level})] ${message}`);
    }
  });

  // Allow popups (OAuth, Ome.TV login/rules dialogs) while preserving window.opener & slot session
  view.webContents.setWindowOpenHandler(({ url, frameName, disposition }) => {
    logDebug(`[Slot ${slotId} window.open] url=${url} frame=${frameName} disp=${disposition}`);
    if (/^(https?:|about:blank)/i.test(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 560,
          height: 700,
          autoHideMenuBar: true,
          webPreferences: {
            partition: partitionName,
            sandbox: false,
            contextIsolation: true,
            nodeIntegration: false
          }
        }
      };
    }
    return { action: 'deny' };
  });

  view.webContents.on('did-create-window', (childWindow, details) => {
    logDebug(`[Slot ${slotId} did-create-window] url=${details.url} frame=${details.frameName}`);
    const wc = childWindow.webContents;
    wc.on('did-navigate', (_e, url) => logDebug(`[Slot ${slotId} popup did-navigate] ${url}`));
    wc.on('did-redirect-navigation', (_e, url) => logDebug(`[Slot ${slotId} popup redirect] ${url}`));
    wc.on('did-fail-load', (_e, code, desc, url) => logDebug(`[Slot ${slotId} popup fail-load] ${code} ${desc} ${url}`));
    wc.on('console-message', (_e, level, msg) => logDebug(`[Slot ${slotId} popup console(${level})] ${msg}`));
    childWindow.on('closed', () => logDebug(`[Slot ${slotId} popup closed]`));
  });

  view.webContents.loadURL(DEFAULT_URL);
  return view;
}

function createMainWindow() {
  setupSessionPermissions(session.defaultSession);

  adminWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1040,
    minHeight: 720,
    backgroundColor: '#0b0e14',
    title: 'OmeTroll — MITM Video/Audio Control Deck',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/admin-preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  adminWindow.loadFile(path.join(__dirname, '../renderer/admin/index.html'));

  slotAView = createSlotView('A', 'persist:slot-a');
  slotBView = createSlotView('B', 'persist:slot-b');

  adminWindow.contentView.addChildView(slotAView);
  adminWindow.contentView.addChildView(slotBView);

  updateViewBounds();
  adminWindow.on('resize', updateViewBounds);

  adminWindow.on('closed', () => {
    adminWindow = null;
    slotAView = null;
    slotBView = null;
  });
}

function getSlotIdBySender(sender) {
  if (slotAView && sender.id === slotAView.webContents.id) return 'A';
  if (slotBView && sender.id === slotBView.webContents.id) return 'B';
  return null;
}

function getViewsForTarget(target) {
  const list = [];
  if ((target === 'A' || target === 'both') && slotAView) list.push({ id: 'A', view: slotAView });
  if ((target === 'B' || target === 'both') && slotBView) list.push({ id: 'B', view: slotBView });
  return list;
}

// --- IPC Signaling & Control ---
ipcMain.on('slot:signal', (event, payload) => {
  const slotId = getSlotIdBySender(event.sender);
  if (!slotId || !adminWindow) return;
  adminWindow.webContents.send('slot:signal', { slotId, payload });
});

ipcMain.on('slot:status', (event, status) => {
  const slotId = getSlotIdBySender(event.sender);
  if (!slotId || !adminWindow) return;
  adminWindow.webContents.send('slot:status', { slotId, status });
});

ipcMain.on('admin:signal', (_event, { slotId, payload }) => {
  const view = slotId === 'A' ? slotAView : slotId === 'B' ? slotBView : null;
  if (view && !view.webContents.isDestroyed()) {
    view.webContents.send('admin:signal', payload);
  }
});

ipcMain.handle('admin:load-url', async (_event, { target, url }) => {
  let finalUrl = url.trim();
  if (!/^https?:\/\//i.test(finalUrl)) {
    finalUrl = 'https://' + finalUrl;
  }
  for (const { view } of getViewsForTarget(target)) {
    view.webContents.loadURL(finalUrl);
  }
  return finalUrl;
});

ipcMain.handle('admin:reload', async (_event, { target }) => {
  for (const { view } of getViewsForTarget(target)) {
    view.webContents.reloadIgnoringCache();
  }
});

ipcMain.on('admin:dom-action', (_event, { target, action }) => {
  for (const { view } of getViewsForTarget(target)) {
    view.webContents.send('admin:signal', { type: 'dom-action', action });
  }
});

const MYINSTANTS_CATEGORIES = {
  sfx: 'https://www.myinstants.com/en/categories/sound%20effects/ca/',
  memes: 'https://www.myinstants.com/en/categories/memes/',
  viral: 'https://www.myinstants.com/en/trending/',
  games: 'https://www.myinstants.com/en/categories/games/'
};

ipcMain.handle('admin:fetch-myinstants', async (_event, arg) => {
  const query = typeof arg === 'string' ? arg : arg?.query || '';
  const category = typeof arg === 'object' && arg?.category ? arg.category : 'sfx';
  const q = query.trim();
  const targetUrl = q
    ? `https://www.myinstants.com/en/search/?name=${encodeURIComponent(q)}`
    : MYINSTANTS_CATEGORIES[category] || MYINSTANTS_CATEGORIES.sfx;
  const res = await fetch(targetUrl, {
    headers: { 'User-Agent': getCleanUserAgent() }
  });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  const matches = [...html.matchAll(/play\('([^']+)'.*?title="Play ([^"]+) sound"/gs)];
  const seen = new Set();
  const results = [];
  for (const m of matches) {
    const soundUrl = m[1];
    const name = m[2].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    if (!seen.has(soundUrl)) {
      seen.add(soundUrl);
      results.push({ name, url: soundUrl });
    }
  }
  return results.slice(0, 40);
});

ipcMain.handle('admin:fetch-audio', async (_event, soundPath) => {
  const fullUrl = soundPath.startsWith('http') ? soundPath : `https://www.myinstants.com${soundPath}`;
  const res = await fetch(fullUrl, {
    headers: { 'User-Agent': getCleanUserAgent() }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
});

ipcMain.on('admin:set-views-visible', (_event, visible) => {
  viewsVisible = Boolean(visible);
  slotAView?.setVisible(viewsVisible);
  slotBView?.setVisible(viewsVisible);
});

ipcMain.handle('admin:set-proxy', async (_event, { slotId, proxyRules }) => {
  const partitionName = slotId === 'A' ? 'persist:slot-a' : 'persist:slot-b';
  const ses = session.fromPartition(partitionName);
  const rules = (proxyRules || '').trim();
  if (!rules) {
    await ses.setProxy({ mode: 'direct' });
    return { ok: true, mode: 'direct' };
  }
  await ses.setProxy({ proxyRules: rules });
  return { ok: true, mode: 'fixed_servers', proxyRules: rules };
});

ipcMain.on('slot:get-profile', (event, slotId) => {
  event.returnValue = getSlotProfile(slotId);
});

ipcMain.handle('admin:get-profiles', () => {
  const profiles = ensureSlotProfiles();
  return { A: profiles.A, B: profiles.B };
});

ipcMain.handle('admin:clear-session', async (_event, { slotId }) => {
  const partitionName = slotId === 'A' ? 'persist:slot-a' : 'persist:slot-b';
  const ses = session.fromPartition(partitionName);
  const view = slotId === 'A' ? slotAView : slotBView;

  // 1. Close active connections so sockets/WebSockets/HTTP2 sessions don't persist
  try {
    await ses.closeAllConnections();
  } catch (_) {}

  // 2. Wipe storage, HTTP cache, auth cache, DNS host cache, and JS/WASM code caches
  await Promise.allSettled([
    ses.clearStorageData(),
    ses.clearCache(),
    ses.clearAuthCache(),
    ses.clearHostResolverCache(),
    ses.clearCodeCaches({})
  ]);

  try {
    ses.flushStorageData();
  } catch (_) {}

  // 3. Clear sessionStorage & navigation history on the active WebContents
  if (view && !view.webContents.isDestroyed()) {
    try {
      await view.webContents.executeJavaScript('try { sessionStorage.clear(); } catch (_) {}', true);
    } catch (_) {}
    try {
      if (view.webContents.navigationHistory && typeof view.webContents.navigationHistory.clear === 'function') {
        view.webContents.navigationHistory.clear();
      } else if (typeof view.webContents.clearHistory === 'function') {
        view.webContents.clearHistory();
      }
    } catch (_) {}
  }

  // 4. Rotate device identity (camera/mic/speaker names, deviceIds, UA, hardware fingerprint)
  const profile = rotateSlotProfile(slotId);
  const newUA = getCleanUserAgent(slotId);
  ses.setUserAgent(newUA);
  if (view && !view.webContents.isDestroyed()) {
    view.webContents.setUserAgent(newUA);
    view.webContents.reloadIgnoringCache();
  }

  logDebug(
    `[Slot ${slotId} clear-session] Wiped storage/cache/history & rotated identity -> cam="${profile.cameraLabel}", mic="${profile.micLabel}", Chrome/${profile.chromeVersion}`
  );

  return { ok: true, profile };
});

ipcMain.handle('admin:sync-global-shortcuts', (_event, bindings) => {
  globalShortcut.unregisterAll();
  const registered = [];
  const failed = [];
  if (!Array.isArray(bindings)) return { registered, failed };

  const seenAccel = new Set();
  for (const item of bindings) {
    const actionKey = item?.actionKey;
    const accelerator = item?.accelerator;
    if (!actionKey || !accelerator || seenAccel.has(accelerator)) continue;
    seenAccel.add(accelerator);
    try {
      const ok = globalShortcut.register(accelerator, () => {
        logDebug(`[GlobalShortcut] Triggered ${actionKey} (${accelerator})`);
        if (adminWindow && !adminWindow.isDestroyed()) {
          adminWindow.webContents.send('global-shortcut:triggered', actionKey);
        }
      });
      if (ok) {
        registered.push(actionKey);
      } else {
        failed.push({ actionKey, accelerator });
      }
    } catch (err) {
      logDebug(`[GlobalShortcut] Failed to register ${accelerator} (${actionKey}): ${err.message}`);
      failed.push({ actionKey, accelerator });
    }
  }
  logDebug(`[GlobalShortcut] Registered ${registered.length} global shortcut(s) [${bindings.map((b) => b.accelerator).join(', ')}], ${failed.length} failed`);
  return { registered, failed };
});

ipcMain.on('admin:open-devtools', (_event, target) => {
  if (target === 'admin') {
    adminWindow?.webContents.openDevTools({ mode: 'detach' });
  } else if (target === 'A') {
    slotAView?.webContents.openDevTools({ mode: 'detach' });
  } else if (target === 'B') {
    slotBView?.webContents.openDevTools({ mode: 'detach' });
  }
});

app.whenReady().then(() => {
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
