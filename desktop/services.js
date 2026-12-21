// Arranca y detiene Postgres, Redis y la API de Ghostfolio como procesos locales.
const { spawn, execFile } = require('child_process');
const { randomBytes } = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');

const PORTS = { app: 3333, postgres: 54329, redis: 63790 };
const HOST = '127.0.0.1';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createServices({ dataDir, resourcesDir }) {
  const pgBin = (name) => path.join(resourcesDir, 'pg', 'bin', `${name}.exe`);
  const apiDir = path.join(resourcesDir, 'apps', 'api');
  const pgDataDir = path.join(dataDir, 'postgres');
  const logDir = path.join(dataDir, 'logs');
  const children = [];
  let postgresProcess;

  const asNode = (extraEnv) => ({
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    ...extraEnv
  });

  function loadConfig() {
    const file = path.join(dataDir, 'config.json');
    if (!fs.existsSync(file)) {
      const secret = () => randomBytes(24).toString('hex');
      fs.writeFileSync(
        file,
        JSON.stringify({ redisPassword: secret(), salt: secret(), jwt: secret() })
      );
    }
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  function launch(name, command, args, options = {}) {
    fs.mkdirSync(logDir, { recursive: true });
    const log = fs.openSync(path.join(logDir, `${name}.log`), 'a');
    const child = spawn(command, args, {
      windowsHide: true,
      stdio: ['ignore', log, log],
      ...options
    });
    children.push(child);
    return child;
  }

  function runToEnd(name, command, args, options) {
    return new Promise((resolve, reject) => {
      const child = launch(name, command, args, options);
      child.on('error', reject);
      child.on('exit', (code) =>
        code === 0 ? resolve() : reject(new Error(`${name} terminó con código ${code}`))
      );
    });
  }

  const canConnect = (port) =>
    new Promise((resolve) => {
      const socket = net.connect(port, HOST);
      socket.on('connect', () => (socket.destroy(), resolve(true)));
      socket.on('error', () => resolve(false));
    });

  const isHealthy = () =>
    new Promise((resolve) =>
      http
        .get(`http://${HOST}:${PORTS.app}/api/v1/health`, (res) => resolve(res.statusCode === 200))
        .on('error', () => resolve(false))
    );

  async function waitFor(check, seconds, errorMessage) {
    for (let i = 0; i < seconds; i++) {
      if (await check()) return;
      await sleep(1000);
    }
    throw new Error(errorMessage);
  }

  async function retry(task, attempts, delayMs) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await task();
      } catch (error) {
        if (attempt >= attempts) throw error;
        await sleep(delayMs);
      }
    }
  }

  async function startPostgres() {
    if (!fs.existsSync(path.join(pgDataDir, 'PG_VERSION'))) {
      await runToEnd('initdb', pgBin('initdb'), [
        '-D', pgDataDir, '-U', 'ghostfolio', '-A', 'trust', '-E', 'UTF8'
      ]);
    }
    postgresProcess = launch('postgres', pgBin('postgres'), [
      '-D', pgDataDir, '-p', String(PORTS.postgres), '-c', `listen_addresses=${HOST}`
    ]);
    await waitFor(() => canConnect(PORTS.postgres), 60, 'Postgres no arrancó.');
  }

  async function startRedis(config) {
    launch('redis', path.join(resourcesDir, 'redis', 'redis-server.exe'), [
      '--port', String(PORTS.redis),
      '--bind', HOST,
      '--requirepass', config.redisPassword,
      '--save', '',
      '--appendonly', 'no'
    ]);
    await waitFor(() => canConnect(PORTS.redis), 30, 'Redis no arrancó.');
  }

  async function startApi(config) {
    const env = asNode({
      NODE_ENV: 'production',
      HOST,
      PORT: String(PORTS.app),
      REDIS_HOST: HOST,
      REDIS_PORT: String(PORTS.redis),
      REDIS_PASSWORD: config.redisPassword,
      DATABASE_URL: `postgresql://ghostfolio@${HOST}:${PORTS.postgres}/postgres`,
      ACCESS_TOKEN_SALT: config.salt,
      JWT_SECRET_KEY: config.jwt
    });
    const prismaCli = path.join(apiDir, 'node_modules', 'prisma', 'build', 'index.js');
    const options = { cwd: apiDir, env };
    // Postgres abre el puerto antes de terminar de recuperarse: se reintenta hasta que acepte consultas
    const migrate = () => runToEnd('migrate', process.execPath, [prismaCli, 'migrate', 'deploy'], options);
    await retry(migrate, 40, 3000);
    await runToEnd('seed', process.execPath, [path.join(apiDir, 'prisma', 'seed.mts')], options);
    launch('api', process.execPath, ['main'], options);
    await waitFor(isHealthy, 120, 'Ghostfolio no respondió a tiempo.');
  }

  async function start() {
    fs.mkdirSync(dataDir, { recursive: true });
    const config = loadConfig();
    await startPostgres();
    await startRedis(config);
    await startApi(config);
    return `http://${HOST}:${PORTS.app}`;
  }

  const stopPostgresGracefully = () =>
    new Promise((resolve) =>
      execFile(pgBin('pg_ctl'), ['stop', '-D', pgDataDir, '-m', 'fast', '-w'], { windowsHide: true }, resolve)
    );

  async function stop() {
    children.filter((child) => child !== postgresProcess).forEach((child) => child.kill());
    await stopPostgresGracefully();
    postgresProcess?.kill();
  }

  return { start, stop };
}

module.exports = { createServices };
