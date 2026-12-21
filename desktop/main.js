const { app, BrowserWindow } = require('electron');
const { autoUpdater } = require('electron-updater');
const { createServices } = require('./services');

const services = createServices({
  dataDir: app.getPath('userData'),
  resourcesDir: process.resourcesPath
});

const splash = (text) =>
  `data:text/html;charset=utf-8,${encodeURIComponent(
    `<body style="background:#121212;color:#eee;font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0">${text}</body>`
  )}`;

async function createWindow() {
  const win = new BrowserWindow({ width: 1280, height: 860, autoHideMenuBar: true });
  win.loadURL(splash('Iniciando Ghostfolio…'));
  try {
    win.loadURL(await services.start());
  } catch (error) {
    win.loadURL(splash(`Error: ${error.message}<br>Logs en ${app.getPath('userData')}\\logs`));
  }
}

if (!app.requestSingleInstanceLock()) app.quit();

app.whenReady().then(() => {
  createWindow();
  autoUpdater.checkForUpdatesAndNotify().catch(() => {});
});

app.on('window-all-closed', () => app.quit());

let stopped = false;
app.on('before-quit', (event) => {
  if (stopped) return;
  event.preventDefault();
  stopped = true;
  services.stop().finally(() => app.quit());
});
