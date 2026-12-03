'use strict';
/**
 * 探测层 —— 所有与系统 / Clash 交互的代码集中于此
 *
 * 实现决策（均由实机验证得出，改动前请先复测）：
 * 1. Clash Verge Rev 默认关闭 TCP 控制器，Windows 下改用命名管道
 *    \\.\pipe\verge-mihomo-production-<hash>；配置文件里记录的名字可能过期，
 *    因此必须"枚举管道"，不能只读配置。
 * 2. mixed-port 不是默认 7897（实测 37150），必须从 /configs 读取。
 * 3. 出口探测走本地 mixed-port 的 CONNECT 隧道，验证"程序实际体验到的链路"，
 *    而不是 mihomo 内部的节点测速。
 * 4. 系统代理状态由 Electron session.resolveProxy 提供（三平台通用），TUN 网卡由
 *    os.networkInterfaces 判定——心跳周期内零子进程。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const tls = require('tls');
const { execFile, spawn } = require('child_process');

const PLATFORM = process.platform;

/**
 * 出口探测目标（按顺序尝试，任一通过即视为出口正常）
 *
 * 选型依据是同一节点下的实测数据：
 *   www.google.com       ~500ms，稳定
 *   cp.cloudflare.com    2000–2900ms，偏慢；6s 超时下余量不足，网络抖动时易被误判
 *
 * 目标必须"确定会被规则代理出去"的境外域名。国内域名（如 connect.rom.miui.com）
 * 虽然只有 100ms，但很可能命中 DIRECT 规则，测到的是直连而非代理出口，属假通过。
 */
const EGRESS_TARGETS = [
  { host: 'www.google.com', path: '/generate_204' },
  { host: 'cp.cloudflare.com', path: '/generate_204' },
];
const TCP_PORTS = [9097, 9090, 9091];
const TUN_SUBNET_PREFIX = '198.18.';

/** Clash Verge Rev 的配置目录（三平台） */
function vergeConfigDir() {
  if (PLATFORM === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'io.github.clash-verge-rev.clash-verge-rev');
  }
  if (PLATFORM === 'linux') {
    const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    return path.join(base, 'io.github.clash-verge-rev.clash-verge-rev');
  }
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'io.github.clash-verge-rev.clash-verge-rev');
}

const VERGE_DIR = vergeConfigDir();
const VERGE_CONFIG = path.join(VERGE_DIR, 'config.yaml');
const VERGE_PROFILES = path.join(VERGE_DIR, 'profiles.yaml');

/** 外部命令仅用于取默认路由与定位面板，失败一律降级，不阻断判定 */
function run(cmd, args, timeout) {
  return new Promise(resolve => {
    let settled = false;
    const done = r => { if (!settled) { settled = true; resolve(r); } };
    try {
      const cp = execFile(cmd, args, { timeout: timeout || 3000, windowsHide: true, encoding: 'buffer' },
        (err, stdout) => done({ ok: !err, out: stdout ? stdout.toString('utf8') : '', error: err && err.message }));
      cp.on('error', e => done({ ok: false, out: '', error: e.message }));
    } catch (e) {
      done({ ok: false, out: '', error: e.message });
    }
  });
}

// ---------------------------------------------------------------- 配置读取

function readVergeRuntime() {
  const res = { secret: '', mixedPort: 0, tunEnabled: false, mode: '', pipeFromConfig: '', sockFromConfig: '' };
  let txt;
  try { txt = fs.readFileSync(VERGE_CONFIG, 'utf8'); } catch (e) { return res; }
  const lines = txt.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('secret:')) {
      res.secret = line.slice(7).trim().replace(/^["']|["']$/g, '');
    } else if (line.startsWith('mixed-port:')) {
      res.mixedPort = parseInt(line.slice(11).trim(), 10) || 0;
    } else if (line.startsWith('mode:')) {
      res.mode = line.slice(5).trim();
    } else if (line.startsWith('external-controller-pipe:')) {
      res.pipeFromConfig = line.slice(24).trim().replace(/^["']|["']$/g, '');
    } else if (line.startsWith('external-controller-unix:')) {
      res.sockFromConfig = line.slice(24).trim().replace(/^["']|["']$/g, '');
    } else if (line === 'tun:') {
      for (let j = i + 1; j < Math.min(i + 14, lines.length); j++) {
        const raw = lines[j];
        const sub = raw.trim();
        if (!sub) continue;
        if (!/^\s/.test(raw)) break;
        if (sub.startsWith('enable:')) {
          res.tunEnabled = /true/i.test(sub.slice(7));
          break;
        }
      }
    }
  }
  return res;
}

/** 当前订阅（配置档）名称，用于状态文案前缀 */
function readProfileName() {
  try {
    const lines = fs.readFileSync(VERGE_PROFILES, 'utf8').split(/\r?\n/);
    let current = '';
    for (const l of lines) {
      const m = l.match(/^current:\s*(\S+)/);
      if (m) { current = m[1]; break; }
    }
    if (!current) return '';
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (t === '- uid: ' + current || t === 'uid: ' + current) {
        for (let j = i; j < Math.min(i + 12, lines.length); j++) {
          const m = lines[j].match(/^\s*name:\s*(.+?)\s*$/);
          if (m && m[1] !== 'null') return m[1].replace(/^["']|["']$/g, '');
        }
      }
    }
  } catch (e) { /* 忽略 */ }
  return '';
}

// ---------------------------------------------------------------- 控制器通信

let cachedController = null;

function listMihomoPipes() {
  try {
    return fs.readdirSync('\\\\.\\pipe\\').filter(n => /^verge-mihomo-/i.test(n));
  } catch (e) {
    return [];
  }
}

/** 常见 unix socket 位置（macOS / Linux 兜底） */
function listUnixSockets() {
  const dirs = ['/tmp', '/var/run', os.tmpdir()];
  const out = [];
  for (const d of dirs) {
    try {
      for (const n of fs.readdirSync(d)) {
        if (/verge-mihomo|mihomo|clash/i.test(n)) out.push(path.join(d, n));
      }
    } catch (e) { /* 目录不可读，跳过 */ }
  }
  return out;
}

async function discoverController(force) {
  if (cachedController && !force) return cachedController;
  const rt = readVergeRuntime();

  if (PLATFORM === 'win32') {
    const pipes = listMihomoPipes();
    if (pipes.length) {
      const pick = pipes.find(p => /production/i.test(p)) || pipes[0];
      cachedController = { type: 'pipe', socketPath: '\\\\.\\pipe\\' + pick };
      return cachedController;
    }
  }

  if (rt.sockFromConfig && fs.existsSync(rt.sockFromConfig)) {
    cachedController = { type: 'unix', socketPath: rt.sockFromConfig };
    return cachedController;
  }
  if (PLATFORM !== 'win32') {
    const socks = listUnixSockets();
    if (socks.length) {
      cachedController = { type: 'unix', socketPath: socks[0] };
      return cachedController;
    }
  }

  for (const port of TCP_PORTS) {
    if (await checkPort(port, 300)) {
      cachedController = { type: 'tcp', host: '127.0.0.1', port };
      return cachedController;
    }
  }
  cachedController = null;
  return null;
}

function apiGet(p, timeoutMs) {
  return new Promise(resolve => {
    const c = cachedController;
    if (!c) return resolve({ ok: false, error: 'no-controller' });
    const opts = {
      path: p, method: 'GET',
      headers: { Authorization: 'Bearer ' + (c.secret || '') },
      timeout: timeoutMs || 1500,
    };
    if (c.type === 'pipe' || c.type === 'unix') opts.socketPath = c.socketPath;
    else { opts.host = c.host; opts.port = c.port; }

    const req = http.request(opts, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', d => body += d);
      res.on('end', () => {
        if (res.statusCode !== 200) return resolve({ ok: false, error: 'HTTP ' + res.statusCode });
        try { resolve({ ok: true, data: JSON.parse(body) }); }
        catch (e) { resolve({ ok: false, error: '响应无法解析' }); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', e => resolve({ ok: false, error: e.code || e.message }));
    req.end();
  });
}

// ---------------------------------------------------------------- 单项探测

function checkPort(port, timeoutMs) {
  return new Promise(resolve => {
    if (!port) return resolve(false);
    const sock = new net.Socket();
    let done = false;
    const finish = v => { if (!done) { done = true; sock.destroy(); resolve(v); } };
    sock.setTimeout(timeoutMs || 500);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    sock.connect(port, '127.0.0.1');
  });
}

/**
 * 系统代理状态：由 Electron 注入的 resolver 提供（session.resolveProxy，三平台可用）
 * 返回形如 "PROXY 127.0.0.1:37150" / "DIRECT"
 */
let sysProxyResolver = null;
function setSysProxyResolver(fn) { sysProxyResolver = fn; }

async function checkSystemProxy(expectPort) {
  const res = { enabled: false, server: '', pointsToPort: false, unknown: false };
  if (!sysProxyResolver) { res.unknown = true; return res; }
  let raw = '';
  try { raw = await sysProxyResolver(); } catch (e) { res.unknown = true; return res; }
  raw = String(raw || '').trim();
  const m = raw.match(/(?:PROXY|HTTPS)\s+([^\s;]+)/i);
  if (m) {
    res.enabled = true;
    res.server = m[1];
    if (expectPort) {
      const pm = res.server.match(/:(\d+)$/);
      res.pointsToPort = !!pm && parseInt(pm[1], 10) === expectPort;
    }
  }
  return res;
}

/**
 * TUN 网卡是否真实 Up：零子进程，枚举本机网卡
 * mihomo 的 TUN 接口名通常含 mihomo/clash/wintun（Windows）；
 * macOS 的 utun 接口靠 198.18.0.0/16 地址识别
 */
function checkTunAdapter() {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const a of ifaces[name] || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/mihomo|clash|wintun|tun/i.test(name)) return true;
      if (a.address.startsWith(TUN_SUBNET_PREFIX)) return true;
    }
  }
  return false;
}

/**
 * 出口探测：经本地 mixed-port 建立 CONNECT 隧道，验证真实链路
 * 只验证可达性，不校验证书链（节点可能做 MITM）
 */
function checkEgress(port, timeoutMs, target) {
  const tgt = target || EGRESS_TARGETS[0];
  const host = tgt.host;
  const reqPath = tgt.path;
  const limit = timeoutMs || 8000;

  return new Promise(resolve => {
    const t0 = Date.now();
    let done = false;
    let stage = 'connect';
    const finish = (ok, error) => {
      if (done) return;
      done = true;
      resolve({ ok, error: error || '', ms: Date.now() - t0, stage, host });
    };
    if (!port) return finish(false, '端口未知');

    const req = http.request({
      host: '127.0.0.1', port, method: 'CONNECT',
      path: host + ':443',
      headers: { Host: host + ':443' },
      timeout: limit,
    });

    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        stage = 'tunnel';
        return finish(false, '隧道拒绝 HTTP ' + res.statusCode);
      }
      stage = 'tls';
      const t = tls.connect({ socket, servername: host, rejectUnauthorized: false }, () => {
        stage = 'http';
        t.write('GET ' + reqPath + ' HTTP/1.1\r\nHost: ' + host +
          '\r\nUser-Agent: NetMonitor/0.1\r\nConnection: close\r\n\r\n');
      });
      let buf = '';
      t.on('data', d => { buf += d.toString('latin1'); });
      t.on('end', () => {
        const m = buf.match(/^HTTP\/1\.[01]\s+(\d{3})/);
        if (!m) return finish(false, '无响应（收到 ' + buf.length + ' 字节）');
        const code = parseInt(m[1], 10);
        finish(code === 204 || code === 200, code === 204 || code === 200 ? '' : 'HTTP ' + code);
      });
      t.on('error', e => finish(false, e.code || 'tls-error'));
      t.setTimeout(limit, () => { t.destroy(); finish(false, '超时'); });
    });
    req.on('timeout', () => { req.destroy(); finish(false, '超时'); });
    req.on('error', e => finish(false, e.code || 'connect-fail'));
    req.end();
  });
}

/**
 * 网络环境签名：本机 IPv4 网段集合（排除 TUN 网段）+ 默认网关
 * 用于识别"换了网络"
 */
async function readNetworkBaseline() {
  const prefixes = [];
  const seen = new Set();
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const a of ifaces[name] || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (a.address.startsWith('198.18.') || a.address.startsWith('169.254.')) continue;
      const o = a.address.split('.');
      if (o.length !== 4) continue;
      const p = o.slice(0, 3).join('.') + '.0/24';
      if (!seen.has(p)) { seen.add(p); prefixes.push(p); }
    }
  }
  prefixes.sort();

  let gateway = '';
  if (PLATFORM === 'darwin') {
    const r = await run('route', ['-n', 'get', 'default'], 3000);
    const m = r.out.match(/gateway:\s*(\S+)/);
    if (m) gateway = m[1];
  } else if (PLATFORM === 'linux') {
    const r = await run('ip', ['route', 'show', 'default'], 3000);
    const m = r.out.match(/via\s+(\S+)/);
    if (m) gateway = m[1];
  } else {
    const r = await run('route', ['print', '-4'], 3000);
    if (r.ok) {
      for (const line of r.out.split(/\r?\n/)) {
        const f = line.trim().split(/\s+/);
        if (f.length >= 5 && f[0] === '0.0.0.0' && f[1] === '0.0.0.0') { gateway = f[2]; break; }
      }
    }
  }

  return {
    gateway,
    subnet: prefixes[0] || '',
    prefixes,
    signature: (gateway || '?') + '|' + prefixes.join(','),
  };
}

// ---------------------------------------------------------------- 面板唤起

const WIN_GUESSES = [
  'C:\\Program Files\\Clash Verge\\Clash Verge.exe',
  'C:\\Program Files\\Clash Verge\\clash-verge.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Clash Verge', 'Clash Verge.exe'),
  path.join(process.env.LOCALAPPDATA || '', 'Clash Verge', 'Clash Verge.exe'),
];

const MAC_APPS = [
  '/Applications/Clash Verge.app',
  path.join(os.homedir(), 'Applications', 'Clash Verge.app'),
];

let vergeExeCache = '';

async function findVergeExe() {
  if (vergeExeCache && fs.existsSync(vergeExeCache)) return vergeExeCache;

  if (PLATFORM === 'darwin') {
    for (const p of MAC_APPS) if (fs.existsSync(p)) { vergeExeCache = p; return p; }
    return '';
  }
  if (PLATFORM === 'linux') {
    const r = await run('which', ['clash-verge'], 2000);
    const p = r.out.trim();
    if (p && fs.existsSync(p)) { vergeExeCache = p; return p; }
    return '';
  }

  for (const g of WIN_GUESSES) if (fs.existsSync(g)) { vergeExeCache = g; return g; }
  const ps = "(Get-Process clash-verge -ErrorAction SilentlyContinue | Select-Object -First 1).Path";
  const r = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], 5000);
  const p = r.out.trim();
  if (p && /\.exe$/i.test(p) && fs.existsSync(p)) { vergeExeCache = p; return p; }
  return '';
}

/** 唤起面板：三平台各自的"激活已运行实例"方式 */
async function openVergePanel() {
  const target = await findVergeExe();
  try {
    if (PLATFORM === 'darwin') {
      // .app 用 open 唤起；找不到具体路径时交给 LaunchServices 按名称解析
      spawn('open', target ? [target] : ['-a', 'Clash Verge'], { detached: true, stdio: 'ignore' }).unref();
      return true;
    }
    if (!target) return false;
    // Windows/Linux：Verge 为单实例应用，再次启动即唤出已有窗口
    spawn(target, [], { detached: true, stdio: 'ignore' }).unref();
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = {
  PLATFORM,
  EGRESS_TARGETS,
  vergeDir: VERGE_DIR,
  readVergeRuntime,
  readProfileName,
  discoverController,
  apiGet,
  checkPort,
  checkSystemProxy,
  checkTunAdapter,
  checkEgress,
  readNetworkBaseline,
  findVergeExe,
  openVergePanel,
  setSysProxyResolver,
  invalidateController: () => { cachedController = null; },
  get controller() { return cachedController; },
  setSecret: s => { if (cachedController) cachedController.secret = s; },
};
