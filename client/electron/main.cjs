// Processo principal do app Ah Galhera (Electron).
const { app, BrowserWindow, Tray, Menu, ipcMain, session, desktopCapturer, shell, nativeImage, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');

const isDev = !!process.env.AHG_DEV_URL;
const appConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app-config.json'), 'utf8'));

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// Evita que o Chromium abaixe o volume de outros apps ou trate a janela como "em segundo plano".
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}

let win = null;
let tray = null;
let quitting = false;
let origin = null;

const res = (...p) => (app.isPackaged ? path.join(process.resourcesPath, ...p) : path.join(__dirname, '..', '..', 'assets', ...p));
const binPath = (name) => (app.isPackaged ? path.join(process.resourcesPath, 'bin', name) : path.join(__dirname, '..', 'bin', name));

// ---------------- Armazenamento local (token, servidor, preferências) ----------------
const storeFile = () => path.join(app.getPath('userData'), 'ah-galhera.json');
let storeData = null;
function loadStore() {
  if (storeData) return storeData;
  try {
    storeData = JSON.parse(fs.readFileSync(storeFile(), 'utf8'));
  } catch {
    storeData = {};
  }
  if (!storeData.serverUrl && appConfig.defaultServer) storeData.serverUrl = appConfig.defaultServer;
  return storeData;
}
function saveStore() {
  const tmp = storeFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(storeData, null, 2));
  fs.renameSync(tmp, storeFile());
}
ipcMain.handle('store:get', () => loadStore());
ipcMain.handle('store:set', (_e, patch) => {
  Object.assign(loadStore(), patch);
  saveStore();
  return storeData;
});

// ---------------- Servidor local da interface ----------------
// A interface é servida em http://127.0.0.1 (e não file://) porque o player do YouTube
// exige uma origem http de verdade (senão dá "erro 153").
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
};
function startUiServer() {
  const root = path.join(__dirname, '..', 'dist');
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/index.html';
    const full = path.normalize(path.join(root, p));
    if (!full.startsWith(root) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  });
  // Porta fixa para a origem não mudar entre aberturas.
  const ports = [47219, 47229, 47239, 0];
  return new Promise((resolve) => {
    const tryPort = (i) => {
      srv.once('error', () => tryPort(i + 1));
      srv.listen(ports[i], '127.0.0.1', () => resolve(`http://127.0.0.1:${srv.address().port}`));
    };
    tryPort(0);
  });
}

// ---------------- Janela ----------------
function createWindow(hidden) {
  const st = loadStore();
  const b = st.bounds || {};
  win = new BrowserWindow({
    width: b.width || 1360,
    height: b.height || 820,
    x: b.x,
    y: b.y,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#111114',
    title: 'Ah Galhera',
    icon: res('icon.ico'),
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0b0b0d', symbolColor: '#d8d8de', height: 32 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  if (b.maximized) win.maximize();
  win.loadURL(origin);
  win.once('ready-to-show', () => {
    if (!hidden) win.show();
  });
  const saveBounds = () => {
    if (!win || win.isMinimized()) return;
    loadStore().bounds = { ...(win.isMaximized() ? b : win.getNormalBounds()), maximized: win.isMaximized() };
    saveStore();
  };
  win.on('resize', debounce(saveBounds, 500));
  win.on('move', debounce(saveBounds, 500));
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });

  // Janela solta da transmissão (about:blank que a interface preenche) e links externos.
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url === 'about:blank' && frameName.startsWith('popout')) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1280,
          height: 720,
          backgroundColor: '#000000',
          autoHideMenuBar: true,
          title: 'Ah Galhera — transmissão',
          icon: res('icon.ico'),
          webPreferences: { backgroundThrottling: false },
        },
      };
    }
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(origin)) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });
}

function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(res('icon.ico')));
  tray.setToolTip('Ah Galhera');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Abrir Ah Galhera', click: showWindow },
      { type: 'separator' },
      { label: 'Sair', click: () => { quitting = true; app.quit(); } },
    ]),
  );
  tray.on('click', showWindow);
}

// ---------------- Transmissão de tela ----------------
let chosenSource = null; // { id, loopback }
ipcMain.handle('screen:sources', async () => {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 384, height: 216 },
    fetchWindowIcons: true,
  });
  const displays = screen.getAllDisplays();
  return sources
    .filter((s) => !s.name.startsWith('Ah Galhera'))
    .map((s, i) => ({
      id: s.id,
      name: s.id.startsWith('screen:') ? `Tela ${displays.findIndex((d) => String(d.id) === s.display_id) + 1 || i + 1}` : s.name,
      type: s.id.startsWith('screen:') ? 'screen' : 'window',
      thumbnail: s.thumbnail.toDataURL(),
      icon: s.appIcon ? s.appIcon.toDataURL() : null,
    }));
});
ipcMain.handle('screen:select', (_e, sel) => {
  chosenSource = sel;
});

function setupSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(['media', 'display-capture', 'fullscreen', 'clipboard-read', 'clipboard-sanitized-write', 'speaker-selection'].includes(permission));
  });
  ses.setDisplayMediaRequestHandler(async (_req, callback) => {
    try {
      if (!chosenSource) return callback({});
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
      const src = sources.find((s) => s.id === chosenSource.id);
      if (!src) return callback({});
      callback({ video: src, ...(chosenSource.loopback ? { audio: 'loopback' } : {}) });
    } catch {
      callback({});
    }
  });
  // O YouTube recusa embeds sem "Referer".
  ses.webRequest.onBeforeSendHeaders({ urls: ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*', '*://*.googlevideo.com/*'] }, (d, cb) => {
    if (!d.requestHeaders.Referer && !d.requestHeaders.referer) d.requestHeaders.Referer = origin + '/';
    cb({ requestHeaders: d.requestHeaders });
  });
}

// ---------------- Áudio do app/PC (captura por processo no Windows) ----------------
// Usa o ajudante ahg-audio-capture.exe (WASAPI "process loopback"):
//   include <hwnd>  -> só o áudio do programa daquela janela
//   exclude <pid>   -> o PC inteiro MENOS o próprio Ah Galhera (sem eco das vozes)
// Saída: PCM 16 bits, 48 kHz, estéreo, pela saída padrão.
let capProc = null;
function stopCapture() {
  if (capProc) {
    try { capProc.kill(); } catch {}
    capProc = null;
  }
}
ipcMain.handle('audiocap:available', () => process.platform === 'win32' && fs.existsSync(binPath('ahg-audio-capture.exe')));
ipcMain.handle('audiocap:start', (e, { mode, sourceId }) => {
  stopCapture();
  const exe = binPath('ahg-audio-capture.exe');
  if (process.platform !== 'win32' || !fs.existsSync(exe)) return false;
  let args;
  if (mode === 'app') {
    const m = /^window:(\d+):/.exec(sourceId || '');
    if (!m) return false;
    args = ['window', m[1]];
  } else {
    args = ['exclude', String(process.pid)];
  }
  const wc = e.sender;
  const proc = spawn(exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  capProc = proc;
  proc.stdout.on('data', (chunk) => {
    if (!wc.isDestroyed()) wc.send('audiocap:data', chunk);
  });
  proc.stderr.on('data', (d) => console.log('[audio-capture]', String(d).trim()));
  proc.on('exit', (code) => {
    if (capProc === proc) capProc = null;
    if (!wc.isDestroyed()) wc.send('audiocap:end', code);
  });
  return true;
});
ipcMain.handle('audiocap:stop', () => stopCapture());

// ---------------- Push-to-talk (tecla global) ----------------
let hook = null;
let pttBinding = null; // { type: 'key'|'mouse', code }
let pttDown = false;
let captureResolve = null;
const MOUSE_NAMES = { 1: 'Botão esquerdo', 2: 'Botão direito', 3: 'Botão do meio', 4: 'Mouse 4', 5: 'Mouse 5' };

function keyName(code) {
  const { UiohookKey } = require('uiohook-napi');
  const name = Object.keys(UiohookKey).find((k) => UiohookKey[k] === code);
  return name || `Tecla ${code}`;
}

function ensureHook() {
  if (hook) return hook;
  try {
    const { uIOhook } = require('uiohook-napi');
    hook = uIOhook;
  } catch (err) {
    console.log('uiohook indisponível', err.message);
    return null;
  }
  const emit = (down) => {
    if (down === pttDown) return;
    pttDown = down;
    if (win && !win.isDestroyed()) win.webContents.send('ptt', down);
  };
  hook.on('keydown', (e) => {
    if (captureResolve) {
      const r = captureResolve;
      captureResolve = null;
      return r({ type: 'key', code: e.keycode, name: keyName(e.keycode) });
    }
    if (pttBinding && pttBinding.type === 'key' && pttBinding.code === e.keycode) emit(true);
  });
  hook.on('keyup', (e) => {
    if (pttBinding && pttBinding.type === 'key' && pttBinding.code === e.keycode) emit(false);
  });
  hook.on('mousedown', (e) => {
    if (captureResolve && e.button >= 3) {
      const r = captureResolve;
      captureResolve = null;
      return r({ type: 'mouse', code: e.button, name: MOUSE_NAMES[e.button] || `Mouse ${e.button}` });
    }
    if (pttBinding && pttBinding.type === 'mouse' && pttBinding.code === e.button) emit(true);
  });
  hook.on('mouseup', (e) => {
    if (pttBinding && pttBinding.type === 'mouse' && pttBinding.code === e.button) emit(false);
  });
  hook.start();
  return hook;
}
ipcMain.handle('ptt:set', (_e, binding) => {
  pttBinding = binding || null;
  pttDown = false;
  if (pttBinding) ensureHook();
  return !!hook || !pttBinding;
});
ipcMain.handle('ptt:capture', () => {
  if (!ensureHook()) return null;
  return new Promise((resolve) => {
    captureResolve = resolve;
    setTimeout(() => {
      if (captureResolve === resolve) {
        captureResolve = null;
        resolve(null);
      }
    }, 15000);
  });
});

// ---------------- Diversos ----------------
ipcMain.handle('app:version', () => app.getVersion());
ipcMain.on('app:show', () => showWindow());
ipcMain.handle('app:autostart', (_e, on) => {
  if (typeof on === 'boolean') app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
  return app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
});

// ---------------- Atualização automática ----------------
function setupUpdater() {
  if (!app.isPackaged || !appConfig.updateOwner || appConfig.updateOwner === 'PREENCHER') return;
  let autoUpdater;
  try {
    autoUpdater = require('electron-updater').autoUpdater;
  } catch {
    return;
  }
  autoUpdater.setFeedURL({ provider: 'github', owner: appConfig.updateOwner, repo: appConfig.updateRepo });
  autoUpdater.autoDownload = true;
  autoUpdater.on('update-downloaded', () => {
    // Atualiza na hora, mesmo em call: fecha, instala em silêncio e reabre.
    if (win && !win.isDestroyed()) win.webContents.send('update:installing');
    setTimeout(() => {
      quitting = true;
      autoUpdater.quitAndInstall(true, true);
    }, 1500);
  });
  autoUpdater.on('error', (err) => console.log('update error', err && err.message));
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, 15 * 60 * 1000);
}

// ---------------- Início ----------------
app.on('second-instance', showWindow);
app.on('before-quit', () => {
  quitting = true;
  stopCapture();
  try { hook && hook.stop(); } catch {}
});
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  if (process.platform === 'win32') app.setAppUserModelId('app.ahgalhera.cliente');
  if (app.isPackaged) {
    const st = loadStore();
    if (!st.loginItemSet) {
      app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
      st.loginItemSet = true;
      saveStore();
    }
  }
  origin = isDev ? process.env.AHG_DEV_URL.replace(/\/$/, '') : await startUiServer();
  setupSession();
  createWindow(process.argv.includes('--hidden'));
  createTray();
  setupUpdater();
});
