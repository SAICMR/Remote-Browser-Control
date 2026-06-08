import express from 'express';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import Docker from 'dockerode';
import cors from 'cors';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import net from 'net';
import fs from 'fs';
import os from 'os';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DOCKER_DIR = resolve(__dirname, '../docker');

const app = express();
const server = createServer(app);

app.use(cors());
app.use(express.json());

const DOCKER_IMAGE = 'remote-browser-chromium';

let activeContainer = null;
let containerInfo = null;

// ── Find Docker socket ────────────────────────────────────────────────────────
function findDockerSocket() {
  const candidates = [
    // Linux default
    '/var/run/docker.sock',
    // Docker Desktop on Mac (new location)
    `${os.homedir()}/.docker/run/docker.sock`,
    // Docker Desktop on Mac (older)
    `${os.homedir()}/.docker/desktop/docker.sock`,
    // Colima (popular Mac Docker alternative)
    `${os.homedir()}/.colima/default/docker.sock`,
    // Rancher Desktop
    `${os.homedir()}/.rd/docker.sock`,
    // Podman
    `${os.homedir()}/.local/share/containers/podman/machine/podman.sock`,
    `${os.homedir()}/.local/share/containers/podman/machine/qemu/podman.sock`,
  ];

  for (const p of candidates) {
    try {
      fs.accessSync(p);
      console.log(`✓ Found Docker socket at: ${p}`);
      return p;
    } catch {}
  }

  // Check DOCKER_HOST env var
  const envHost = process.env.DOCKER_HOST;
  if (envHost) {
    console.log(`Using DOCKER_HOST env: ${envHost}`);
    return null; // Let dockerode use the env var
  }

  return null;
}

function createDockerClient() {
  const socketPath = findDockerSocket();

  if (!socketPath && !process.env.DOCKER_HOST) {
    if (process.platform === 'win32') {
      console.log('✓ Using Windows Docker named pipe');
      return new Docker({ socketPath: '//./pipe/docker_engine' });
    }
    console.warn('⚠ No Docker socket found. Set DOCKER_HOST or ensure Docker is running.');
    return new Docker({ socketPath: '/var/run/docker.sock' });
  }

  if (socketPath) {
    return new Docker({ socketPath });
  }

  // Use DOCKER_HOST env var (e.g. tcp://localhost:2375)
  return new Docker();
}

let docker = createDockerClient();

// ── Helpers ───────────────────────────────────────────────────────────────────
function freePort(start = 5900) {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(start, () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', () => freePort(start + 1).then(resolve).catch(reject));
  });
}

function waitForPort(port, host = '127.0.0.1', timeout = 40000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const sock = new net.Socket();
      sock.setTimeout(1000);
      sock.on('connect', () => { sock.destroy(); resolve(); });
      sock.on('error', () => { sock.destroy(); retry(); });
      sock.on('timeout', () => { sock.destroy(); retry(); });
      sock.connect(port, host);
    };
    const retry = () => {
      if (Date.now() - start > timeout) return reject(new Error(`Port ${port} not ready after ${timeout}ms`));
      setTimeout(attempt, 600);
    };
    attempt();
  });
}

async function cleanupStaleContainers() {
  try {
    const list = await docker.listContainers({ all: true });
    for (const c of list) {
      if (c.Names.some(n => n.includes('remote-browser-'))) {
        const container = docker.getContainer(c.Id);
        try {
          if (c.State === 'running') await container.stop({ t: 2 });
          await container.remove({ force: true });
          console.log(`Removed stale container: ${c.Id.slice(0, 12)}`);
        } catch {}
      }
    }
  } catch (err) {
    console.warn('Could not list containers:', err.message);
  }
}

async function buildImage() {
  console.log('Checking Docker image...');
  try {
    await docker.getImage(DOCKER_IMAGE).inspect();
    console.log('Image exists, skipping build.');
    return;
  } catch {}

  console.log(`Building image from: ${DOCKER_DIR} (~2 min first time)...`);
  await new Promise((resolve, reject) => {
    docker.buildImage(
      { context: DOCKER_DIR, src: ['Dockerfile', 'start.sh'] },
      { t: DOCKER_IMAGE },
      (err, stream) => {
        if (err) return reject(new Error(`Build error: ${err.message}`));
        docker.modem.followProgress(
          stream,
          (err) => err ? reject(new Error(`Build failed: ${err.message}`)) : resolve(),
          (event) => { if (event.stream) process.stdout.write(event.stream); }
        );
      }
    );
  });
  console.log('Image built successfully.');
}

// ── Docker connectivity check ─────────────────────────────────────────────────
async function checkDocker() {
  try {
    await docker.ping();
    return { ok: true };
  } catch (err) {
    const socketPath = findDockerSocket();
    return {
      ok: false,
      error: err.message,
      socketPath,
      hint: getDockerHint(err.message),
    };
  }
}

function getDockerHint(errMsg) {
  if (errMsg.includes('ENOENT') || errMsg.includes('EACCES')) {
    const platform = os.platform();
    if (platform === 'darwin') {
      return 'Docker Desktop not running. Open Docker Desktop app on your Mac, wait for it to fully start (whale icon in menu bar), then retry.';
    } else if (platform === 'win32') {
      return 'Docker Desktop not running. Open Docker Desktop from Start Menu and wait for it to fully start, then retry.';
    } else {
      return 'Docker daemon not running. Run: sudo systemctl start docker  (or: sudo service docker start)';
    }
  }
  if (errMsg.includes('ECONNREFUSED')) {
    return 'Docker daemon is not accepting connections. Try restarting Docker Desktop.';
  }
  return 'Make sure Docker is installed and running.';
}

// ── Routes ────────────────────────────────────────────────────────────────────

// Health + Docker status check
app.get('/health', async (_, res) => {
  const dockerStatus = await checkDocker();
  res.json({ ok: true, docker: dockerStatus });
});

app.get('/api/docker/status', async (_, res) => {
  const status = await checkDocker();
  res.json(status);
});

app.post('/api/browser/start', async (req, res) => {
  // First check Docker is reachable
  const dockerCheck = await checkDocker();
  if (!dockerCheck.ok) {
    return res.status(503).json({
      success: false,
      error: dockerCheck.hint || dockerCheck.error,
      dockerError: dockerCheck.error,
    });
  }

  try {
    if (activeContainer) {
      try {
        const inspect = await activeContainer.inspect();
        if (inspect.State.Running) {
          return res.json({ success: true, alreadyRunning: true, ...containerInfo });
        }
      } catch {}
      activeContainer = null;
      containerInfo = null;
    }

    await cleanupStaleContainers();
    await buildImage();

    const hostVncPort = await freePort(5900);
    const hostWsPort  = await freePort(6080);
    console.log(`Ports → VNC: ${hostVncPort}, WS: ${hostWsPort}`);

    const container = await docker.createContainer({
      Image: DOCKER_IMAGE,
      name: `remote-browser-${Date.now()}`,
      ExposedPorts: { '5900/tcp': {}, '6080/tcp': {} },
      HostConfig: {
        PortBindings: {
          '5900/tcp': [{ HostPort: String(hostVncPort) }],
          '6080/tcp': [{ HostPort: String(hostWsPort) }],
        },
        ShmSize: 256 * 1024 * 1024,
        AutoRemove: false,
      },
    });

    await container.start();
    activeContainer = container;

    console.log('Container started. Waiting for websockify...');
    try {
      await waitForPort(hostWsPort);
      console.log(`websockify ready on :${hostWsPort}`);
    } catch (err) {
      console.warn('Port wait timed out:', err.message);
    }

    containerInfo = {
      containerId: container.id.slice(0, 12),
      vncPort: hostVncPort,
      wsPort: hostWsPort,
    };

    res.json({ success: true, ...containerInfo });
  } catch (err) {
    console.error('Start error:', err.message);
    if (activeContainer) {
      try { await activeContainer.remove({ force: true }); } catch {}
      activeContainer = null;
      containerInfo = null;
    }
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/browser/stop', async (req, res) => {
  if (!activeContainer) return res.json({ success: true });
  const c = activeContainer;
  activeContainer = null;
  containerInfo = null;
  try { await c.stop({ t: 5 }); } catch {}
  try { await c.remove({ force: true }); } catch {}
  res.json({ success: true });
});

app.get('/api/browser/status', async (req, res) => {
  if (!activeContainer) return res.json({ running: false });
  try {
    const inspect = await activeContainer.inspect();
    if (!inspect.State.Running) {
      activeContainer = null; containerInfo = null;
      return res.json({ running: false });
    }
    res.json({ running: true, ...containerInfo });
  } catch {
    activeContainer = null; containerInfo = null;
    res.json({ running: false });
  }
});

app.post('/api/browser/navigate', async (req, res) => {
  const { url } = req.body;
  if (!activeContainer) return res.status(400).json({ error: 'No container running' });
  if (!url) return res.status(400).json({ error: 'URL required' });

  const safeUrl = url.startsWith('http') ? url : `https://${url}`;
  const run = async (cmd) => {
    const ex = await activeContainer.exec({
      Cmd: cmd, Env: ['DISPLAY=:99'],
      AttachStdout: false, AttachStderr: false,
    });
    await ex.start({ Detach: true });
  };

  try {
    await run(['xdotool', 'key', '--clearmodifiers', 'ctrl+l']);
    await new Promise(r => setTimeout(r, 400));
    await run(['xdotool', 'type', '--clearmodifiers', '--delay', '10', safeUrl]);
    await new Promise(r => setTimeout(r, 200));
    await run(['xdotool', 'key', '--clearmodifiers', 'Return']);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/browser/screenshot', async (req, res) => {
  if (!activeContainer) return res.status(400).json({ error: 'No container' });
  try {
    const ex1 = await activeContainer.exec({
      Cmd: ['scrot', '-o', '/tmp/ss.png'], Env: ['DISPLAY=:99'],
      AttachStdout: false, AttachStderr: false,
    });
    await ex1.start({ Detach: true });
    await new Promise(r => setTimeout(r, 400));

    const ex2 = await activeContainer.exec({ Cmd: ['cat', '/tmp/ss.png'], AttachStdout: true });
    const stream = await ex2.start({ Detach: false });

    const chunks = [];
    stream.on('data', chunk => chunks.push(chunk));
    stream.on('end', () => {
      const buf = Buffer.concat(chunks);
      // Strip Docker multiplexing headers
      const out = [];
      let i = 0;
      while (i + 8 <= buf.length) {
        const size = buf.readUInt32BE(i + 4);
        if (i + 8 + size > buf.length) break;
        out.push(buf.slice(i + 8, i + 8 + size));
        i += 8 + size;
      }
      const png = out.length ? Buffer.concat(out) : buf;
      res.set('Content-Type', 'image/png').set('Cache-Control', 'no-store').send(png);
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── WebSocket control ─────────────────────────────────────────────────────────
const wss = new WebSocketServer({ server, path: '/ws/control' });
wss.on('connection', ws => {
  ws.on('message', data => { try { console.log('WS msg:', JSON.parse(data)); } catch {} });
});

// ── Shutdown ──────────────────────────────────────────────────────────────────
async function shutdown() {
  if (activeContainer) {
    try { await activeContainer.stop({ t: 3 }); } catch {}
    try { await activeContainer.remove({ force: true }); } catch {}
  }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3001;
server.listen(PORT, async () => {
  console.log(`\n🚀 Backend → http://localhost:${PORT}`);
  console.log(`   Docker dir: ${DOCKER_DIR}`);

  const dockerStatus = await checkDocker();
  if (dockerStatus.ok) {
    console.log('✓ Docker is connected and running\n');
  } else {
    console.error(`\n⚠ Docker NOT reachable: ${dockerStatus.error}`);
    console.error(`  → ${dockerStatus.hint}\n`);
  }
});
