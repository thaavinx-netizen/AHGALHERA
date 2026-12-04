// Ah Galhera Servidor: roda o servidor em segundo plano, com ícone na bandeja.
const { app, Tray, Menu, clipboard, shell, nativeImage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { start } = require('../src/server.cjs');

if (!app.requestSingleInstanceLock()) app.quit();

let tray = null;
let srv = null;
let logFile = null;

function log(m) {
  const line = `${new Date().toISOString()} ${m}\n`;
  process.stdout.write(line);
  try {
    if (logFile && fs.existsSync(logFile) && fs.statSync(logFile).size > 5 * 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
    fs.appendFileSync(logFile, line);
  } catch {}
}

function res(...p) {
  return app.isPackaged ? path.join(process.resourcesPath, ...p) : path.join(__dirname, '..', '..', 'assets', ...p);
}

function buildMenu() {
  const addr = srv ? srv.address() : '...';
  return Menu.buildFromTemplate([
    { label: `Ah Galhera Servidor — ${addr}`, enabled: false },
    { label: 'Copiar endereço', click: () => clipboard.writeText(addr) },
    { type: 'separator' },
    { label: 'Abrir pasta de dados', click: () => shell.openPath(app.getPath('userData')) },
    { label: 'Ver log', click: () => shell.openPath(logFile) },
    {
      label: 'Iniciar com o Windows',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
    },
    { type: 'separator' },
    { label: 'Desligar servidor', click: () => app.quit() },
  ]);
}

app.whenReady().then(() => {
  const dataDir = app.getPath('userData');
  logFile = path.join(dataDir, 'servidor.log');
  if (app.isPackaged && !fs.existsSync(path.join(dataDir, '.iniciado'))) {
    // Primeira vez: liga o "iniciar com o Windows".
    app.setLoginItemSettings({ openAtLogin: true });
    fs.writeFileSync(path.join(dataDir, '.iniciado'), '1');
  }
  try {
    srv = start({
      dataDir,
      binDir: app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(__dirname, '..', 'bin'),
      log,
    });
  } catch (e) {
    log('Falha ao iniciar: ' + e.stack);
    dialog.showErrorBox('Ah Galhera Servidor', 'Não consegui iniciar o servidor:\n' + e.message);
    app.quit();
    return;
  }
  const icon = nativeImage.createFromPath(res(process.platform === 'win32' ? 'icon.ico' : 'tray.png'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip('Ah Galhera Servidor');
  tray.setContextMenu(buildMenu());
  tray.on('click', () => tray.popUpContextMenu(buildMenu()));
  // O IP do Tailscale pode aparecer depois que o PC liga.
  setInterval(() => tray.setContextMenu(buildMenu()), 30000);
});

app.on('window-all-closed', (e) => e.preventDefault());
app.on('before-quit', () => srv && srv.stop());
