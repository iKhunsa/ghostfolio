const { app, BrowserWindow, dialog } = require('electron');
const { autoUpdater } = require('electron-updater');
const { execFile } = require('child_process');
const { randomBytes } = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');

const URL = 'http://127.0.0.1:3333';
const IMAGE = 'ghcr.io/ikhunsa/ghostfolio:latest';
const DOCKER_DESKTOP = 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe';
const dataDir = app.getPath('userData');
const composeFile = path.join(dataDir, 'docker-compose.yml');
const envFile = path.join(dataDir, '.env');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, { cwd: dataDir, windowsHide: true }, (err, out, stderr) =>
      err ? reject(new Error(stderr || err.message)) : resolve(out)
    )
  );
const compose = (...args) =>
  run('docker', ['compose', '-f', composeFile, '--env-file', envFile, ...args]);

async function waitFor(check, attempts, intervalMs, errorMessage) {
  for (let i = 0; i < attempts; i++) {
    if (await check()) return;
    await sleep(intervalMs);
  }
  throw new Error(errorMessage);
}

const dockerIsUp = () => run('docker', ['info']).then(() => true, () => false);

const appIsHealthy = () =>
  new Promise((resolve) =>
    http
      .get(`${URL}/api/v1/health`, (res) => resolve(res.statusCode === 200))
      .on('error', () => resolve(false))
  );

async function ensureDocker() {
  if (await dockerIsUp()) return;
  execFile(DOCKER_DESKTOP, { windowsHide: true }).unref();
  await waitFor(dockerIsUp, 60, 3000, 'Docker Desktop no arrancó. Instálalo y ábrelo una vez.');
}

function writeConfig() {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(path.join(process.resourcesPath, 'docker-compose.yml'), composeFile);
  if (fs.existsSync(envFile)) return;
  const secret = () => randomBytes(24).toString('hex');
  const [pg, redis] = [secret(), secret()];
  fs.writeFileSync(
    envFile,
    [
      `GHOSTFOLIO_IMAGE=${IMAGE}`,
      'REDIS_HOST=redis',
      'REDIS_PORT=6379',
      `REDIS_PASSWORD=${redis}`,
      'POSTGRES_DB=ghostfolio-db',
      'POSTGRES_USER=user',
      `POSTGRES_PASSWORD=${pg}`,
      `ACCESS_TOKEN_SALT=${secret()}`,
      `JWT_SECRET_KEY=${secret()}`,
      `DATABASE_URL=postgresql://user:${pg}@postgres:5432/ghostfolio-db?connect_timeout=300`
    ].join('\n')
  );
}

async function startBackend() {
  writeConfig();
  await ensureDocker();
  // ponytail: pull falla sin internet; se ignora y se usa la imagen local
  await compose('pull').catch(() => {});
  await compose('up', '-d');
  await waitFor(appIsHealthy, 90, 2000, 'Ghostfolio no respondió a tiempo.');
}

const splash = (text) =>
  `data:text/html;charset=utf-8,${encodeURIComponent(
    `<body style="background:#121212;color:#eee;font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0">${text}</body>`
  )}`;

async function createWindow() {
  const win = new BrowserWindow({ width: 1280, height: 860, autoHideMenuBar: true });
  win.loadURL(splash('Iniciando Ghostfolio…'));
  try {
    await startBackend();
    win.loadURL(URL);
  } catch (error) {
    win.loadURL(splash(`Error: ${error.message}`));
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
  compose('stop').catch(() => {}).finally(() => app.quit());
});
