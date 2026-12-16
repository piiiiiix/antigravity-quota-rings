import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const OWNER = Date.now() * 1000 + (process.pid % 1000);
const PROFILE = process.env.ANTIGRAVITY_PROFILE
  || join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Antigravity');
const PORT_FILE = join(PROFILE, 'DevToolsActivePort');
const AGY_BIN = process.env.AGY_BIN
  || (process.platform === 'win32'
    ? join(homedir(), '.gemini', 'bin', 'agy.exe')
    : join(homedir(), '.gemini', 'bin', 'agy'));

const POLL_INTERVAL_MS = 60_000;
const REFRESH_BINDING = '__AGY_QUOTA_RINGS_REFRESH__';

function desktopTarget(target, debugPort) {
  if (target?.type !== 'page' || !/^[a-f0-9]{32}$/i.test(target.id)) return null;
  try {
    const page = new URL(target.url);
    const socket = new URL(target.webSocketDebuggerUrl);
    const loopback = new Set(['127.0.0.1', 'localhost', '[::1]']);
    if (!['http:', 'https:'].includes(page.protocol) || !loopback.has(page.hostname) || !page.port ||
        page.username || page.password || Number(page.port) === debugPort ||
        socket.protocol !== 'ws:' || !loopback.has(socket.hostname) ||
        socket.port !== String(debugPort) || socket.username || socket.password ||
        socket.pathname !== `/devtools/page/${target.id}` || socket.search || socket.hash) return null;
    return {
      origin: page.origin,
      endpoint: `ws://127.0.0.1:${debugPort}${socket.pathname}`,
    };
  } catch {
    return null;
  }
}

class CdpConnection {
  constructor(url, onBindingCalled) {
    this.url = url;
    this.onBindingCalled = onBindingCalled;
    this.pending = new Map();
    this.nextId = 0;
    this.closed = false;
  }

  async open() {
    this.socket = new WebSocket(this.url);
    this.socket.addEventListener('message', event => {
      try {
        const message = JSON.parse(event.data);
        if (message.method === 'Runtime.bindingCalled' && message.params?.name === REFRESH_BINDING) {
          this.onBindingCalled?.(message.params.payload);
          return;
        }
        if (!message.id) return;
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(message.error.message || 'CDP command failed'));
        else pending.resolve(message.result || {});
      } catch {}
    });
    this.socket.addEventListener('close', () => this.close());
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP connection timeout')), 5000);
      this.socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      this.socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP connection failed')); }, { once: true });
    });
    return this;
  }

  command(method, params = {}) {
    if (this.closed) return Promise.reject(new Error('CDP connection closed'));
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP command timeout')); }, 5000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('CDP connection closed'));
    }
    this.pending.clear();
    try { this.socket?.close(); } catch {}
  }
}

async function localJson(port, path) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    redirect: 'error',
    signal: AbortSignal.timeout(2500),
  });
  if (!response.ok) throw new Error(`Local debugger returned HTTP ${response.status}`);
  return response.json();
}

function parseUsagePayload(rawJson) {
  const groups = rawJson?.command?.data?.groups || [];
  const findGroup = (pred) => groups.find(pred) || null;
  const geminiGroup = findGroup(g => /gemini/i.test(g.name || '') || g.buckets?.some(b => /^gemini-/i.test(b.id || '')));
  const thirdPartyGroup = findGroup(g => /claude|gpt|other|3p/i.test(g.name || '') || g.buckets?.some(b => /^3p-/i.test(b.id || '')));

  const extractPool = (group, key, title, shortLabel, sourceLabel) => {
    const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
    const b5 = buckets.find(b => b.window === '5h' || /5h/i.test(b.id || ''));
    const bw = buckets.find(b => b.window === 'weekly' || /weekly/i.test(b.id || ''));
    return {
      key,
      title,
      shortLabel,
      sourceLabel,
      fiveHour: {
        remaining: typeof b5?.remaining_fraction === 'number' ? b5.remaining_fraction : null,
        resetTime: b5?.reset_time || null,
      },
      weekly: {
        remaining: typeof bw?.remaining_fraction === 'number' ? bw.remaining_fraction : null,
        resetTime: bw?.reset_time || null,
      },
    };
  };

  return {
    updatedAt: Date.now(),
    refreshing: false,
    error: null,
    pools: {
      gemini: extractPool(geminiGroup, 'gemini', 'Gemini 主池', 'Gemini', '额度来源：Gemini 主池'),
      thirdParty: extractPool(thirdPartyGroup, 'thirdParty', '第三方池（Claude）', 'Claude', '额度来源：第三方池（Claude）'),
    },
  };
}

function fetchUsageViaCli() {
  return new Promise((resolve, reject) => {
    execFile(
      AGY_BIN,
      ['usage', '--json'],
      { encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr?.trim() || err.message));
        try {
          const parsed = JSON.parse(String(stdout || '').trim());
          resolve(parseUsagePayload(parsed));
        } catch (parseErr) {
          reject(parseErr);
        }
      }
    );
  });
}

function makeSource(origin, runtime, owner, initialData) {
  return `(() => {
    if (window.top !== window || location.origin !== ${JSON.stringify(origin)}) return 'outside-desktop';
    const nextOwner = ${Number(owner) || 0};
    if (nextOwner && Number(window.__AGY_QUOTA_RINGS_OWNER__ || 0) > nextOwner) return 'superseded';
    if (window.__AGY_QUOTA_RINGS_INITIALIZED__) {
      if (nextOwner && window.__AGY_QUOTA_RINGS_OWNER__ !== nextOwner && typeof window.__AGY_QUOTA_RINGS_DISPOSE__ === 'function') {
        window.__AGY_QUOTA_RINGS_DISPOSE__();
      } else {
        return 'already-active';
      }
    }
    if (nextOwner) window.__AGY_QUOTA_RINGS_OWNER__ = nextOwner;
    window.__AGY_QUOTA_RINGS_DATA__ = ${JSON.stringify(initialData)};
    ${runtime}
    return window.__AGY_QUOTA_RINGS_INITIALIZED__ ? 'active' : 'failed';
  })()`;
}

export async function startService() {
  const runtime = await readFile(new URL('./widget-runtime.js', import.meta.url), 'utf8');
  const sessions = new Map();
  let verifiedPort = null;
  let status = '';
  let stopping = false;
  let ticking = false;
  let fetching = false;

  let latestData = {
    updatedAt: null,
    refreshing: true,
    error: null,
    pools: {
      gemini: {
        key: 'gemini',
        title: 'Gemini 主池',
        shortLabel: 'Gemini',
        sourceLabel: '额度来源：Gemini 主池',
        fiveHour: { remaining: null, resetTime: null },
        weekly: { remaining: null, resetTime: null },
      },
      thirdParty: {
        key: 'thirdParty',
        title: '第三方池（Claude）',
        shortLabel: 'Claude',
        sourceLabel: '额度来源：第三方池（Claude）',
        fiveHour: { remaining: null, resetTime: null },
        weekly: { remaining: null, resetTime: null },
      },
    },
  };

  const log = next => {
    if (status !== next) console.log(`[quota-rings] ${next}`);
    status = next;
  };

  async function broadcastData() {
    const expr = `window.__AGY_QUOTA_RINGS_UPDATE__?.(${JSON.stringify(latestData)})`;
    for (const connection of sessions.values()) {
      if (connection.closed) continue;
      try {
        await connection.command('Runtime.evaluate', { expression: expr });
      } catch {}
    }
  }

  async function refreshQuota() {
    if (fetching || stopping) return;
    fetching = true;
    try {
      latestData = await fetchUsageViaCli();
    } catch (err) {
      latestData = { ...latestData, refreshing: false, error: err.message };
    } finally {
      fetching = false;
      await broadcastData();
    }
  }

  async function discoverTargets() {
    const port = Number((await readFile(PORT_FILE, 'utf8')).split(/\r?\n/, 1)[0]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid local debugger port');
    if (port !== verifiedPort) {
      const identity = await localJson(port, '/json/version');
      if (!/\bAntigravity\b/i.test(identity['User-Agent'] || '')) {
        throw new Error('Local debugger does not identify itself as Antigravity');
      }
      verifiedPort = port;
    }
    const list = await localJson(port, '/json/list');
    return Array.isArray(list) ? list.map(t => desktopTarget(t, port)).filter(Boolean) : [];
  }

  async function attach(target) {
    const connection = new CdpConnection(target.endpoint, () => void refreshQuota());
    try {
      await connection.open();
      await connection.command('Page.enable');
      await connection.command('Runtime.enable');
      await connection.command('Runtime.addBinding', { name: REFRESH_BINDING });
      const existing = await connection.command('Runtime.evaluate', {
        expression: 'Number(window.__AGY_QUOTA_RINGS_OWNER__ || 0)',
        returnByValue: true,
      });
      if ((existing.result?.value || 0) > OWNER) {
        connection.close();
        return 'superseded';
      }
      const source = makeSource(target.origin, runtime, OWNER, latestData);
      const script = await connection.command('Page.addScriptToEvaluateOnNewDocument', { source });
      connection.scriptId = script.identifier;
      connection.source = source;
      const result = await connection.command('Runtime.evaluate', { expression: source, returnByValue: true });
      if (result.exceptionDetails || result.result?.value === 'failed') {
        throw new Error('Quota rings widget did not initialize');
      }
      return connection;
    } catch (error) {
      try { if (connection.scriptId) await connection.command('Page.removeScriptToEvaluateOnNewDocument', { identifier: connection.scriptId }); } catch {}
      connection.close();
      throw error;
    }
  }

  async function ensureMounted(connection) {
    const probe = await connection.command('Runtime.evaluate', {
      expression: '({ initialized: !!window.__AGY_QUOTA_RINGS_INITIALIZED__, owner: Number(window.__AGY_QUOTA_RINGS_OWNER__ || 0) })',
      returnByValue: true,
    });
    const state = probe.result?.value;
    if ((state?.owner || 0) > OWNER) return 'superseded';
    if (state?.initialized && state?.owner === OWNER) return 'ok';
    const source = makeSource(connection.origin || '', runtime, OWNER, latestData);
    const result = await connection.command('Runtime.evaluate', { expression: connection.source || source, returnByValue: true });
    if (result.exceptionDetails || result.result?.value === 'failed') {
      throw new Error('Quota rings recovery failed');
    }
    await connection.command('Runtime.evaluate', {
      expression: `window.__AGY_QUOTA_RINGS_UPDATE__?.(${JSON.stringify(latestData)})`,
    });
    return 'ok';
  }

  async function detach(connection) {
    try {
      await connection.command('Runtime.evaluate', {
        expression: `if (Number(window.__AGY_QUOTA_RINGS_OWNER__ || 0) === ${OWNER}) window.__AGY_QUOTA_RINGS_DISPOSE__?.()`,
      });
    } catch {}
    try { if (connection.scriptId) await connection.command('Page.removeScriptToEvaluateOnNewDocument', { identifier: connection.scriptId }); } catch {}
    connection.close();
  }

  async function tick() {
    if (stopping || ticking) return;
    ticking = true;
    let superseded = false;
    try {
      const targets = await discoverTargets();
      const active = new Set(targets.map(t => t.endpoint));
      for (const [endpoint, connection] of sessions) {
        if (!active.has(endpoint) || connection.closed) {
          await detach(connection);
          sessions.delete(endpoint);
        }
      }
      for (const target of targets) {
        if (!sessions.has(target.endpoint)) {
          try {
            const attached = await attach(target);
            if (attached === 'superseded') {
              superseded = true;
              break;
            }
            attached.origin = target.origin;
            sessions.set(target.endpoint, attached);
          } catch {}
        }
      }
      if (!superseded) {
        for (const [endpoint, connection] of sessions) {
          try {
            if ((await ensureMounted(connection)) === 'superseded') {
              superseded = true;
              break;
            }
          } catch {
            await detach(connection);
            sessions.delete(endpoint);
          }
        }
      }
      if (sessions.size > 0) log('Quota rings active in Antigravity');
      else log('Waiting for Antigravity desktop window');
    } catch (error) {
      verifiedPort = null;
      log(`Waiting to reconnect: ${error.message}`);
    } finally {
      ticking = false;
      if (superseded) void shutdown();
    }
  }

  const cdpTimer = setInterval(() => void tick(), 3000);
  const pollTimer = setInterval(() => void refreshQuota(), POLL_INTERVAL_MS);
  void tick();
  void refreshQuota();

  async function shutdown() {
    if (stopping) return;
    stopping = true;
    clearInterval(cdpTimer);
    clearInterval(pollTimer);
    for (const connection of sessions.values()) await detach(connection);
    sessions.clear();
    process.exit(0);
  }

  process.once('SIGTERM', () => void shutdown());
  process.once('SIGINT', () => void shutdown());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void startService();
}
