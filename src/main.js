'use strict';
/**
 * 主进程 —— 窗口 / 托盘 / 调度 / 自启 / 诊断
 */

const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen, clipboard, session } = require('electron');
const path = require('path');
const fs = require('fs');

const probe = require('./core/probe');
const { STATE, COLOR, evaluate, label, detail } = require('./core/state');
const { createStore } = require('./core/config');
const { dotPng } = require('./core/tray-icon');

const WIN_W = 258;
const WIN_H = 46;
const DOT_SIZE = 34;

// 单目标探测超时：实测主目标约 500ms，留足抖动余量；
// 原先 6s 配上 2.5s 的慢目标，余量不足会误报黄灯。
const EGRESS_TIMEOUT_MS = 8000;
// 出口失败后的复核间隔：一次抖动不应把黄色钉满整个轮询周期
const EGRESS_RETRY_MS = 15000;

let win = null;
let tray = null;
let store = null;
let cfg = null;

const startedAt = Date.now();
let everSuccess = false;
let lastHeartbeatOk = startedAt;
let failStreak = 0;
let dragOrigin = null;
let dragActive = false;
let expectSize = { w: WIN_W, h: WIN_H };
let lastResizeFix = 0;
let lastGoodPos = null;
let timerHeartbeat = null;
let timerEgress = null;
let lastEgressAt = 0;

const facts = {
  coreAlive: false,
  coreProcess: false,
  inboundOk: false,
  captured: false,
  captureMode: 'none',
  mode: '',
  tunEnabled: false,
  egressOk: false,
  egressChecked: false,
  egressError: '',
  egressStage: '',
  egressHost: '',
  egressMs: 0,
  envChanged: false,
  stale: false,
  grace: true,
  mixedPort: 0,
  node: '',
  delay: 0,
  nodeTotal: 0,
  nodeDead: 0,
};

let current = { state: STATE.UNKNOWN, reason: 'NO_DATA' };
const transitions = [];

// ---------------------------------------------------------------- 日志

let logPath = '';
function log(msg) {
  try {
    const line = new Date().toISOString() + '  ' + msg + '\n';
    if (logPath) fs.appendFileSync(logPath, line);
  } catch (e) { /* 忽略 */ }
}

function initLog() {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    logPath = path.join(dir, 'NetMonitor.log');
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 200 * 1024) {
      const keep = fs.readFileSync(logPath, 'utf8').split('\n').slice(-400).join('\n');
      fs.writeFileSync(logPath, keep);
    }
  } catch (e) { logPath = ''; }
}

// ---------------------------------------------------------------- 探测循环

function graceActive() {
  return !everSuccess && (Date.now() - startedAt) < cfg.startupGraceSec * 1000;
}

let heartbeatBusy = false;

/** 心跳互斥包装：避免连点刷新时多个心跳并发，互相覆盖 facts */
function heartbeat() {
  if (heartbeatBusy) return Promise.resolve();
  heartbeatBusy = true;
  return heartbeatOnce().finally(() => { heartbeatBusy = false; });
}

async function heartbeatOnce() {
  const now = Date.now();
  const rt = probe.readVergeRuntime();

  let ctl = await probe.discoverController();
  if (ctl) probe.setSecret(rt.secret);

  let coreAlive = false;
  let mode = rt.mode;
  let mixedPort = rt.mixedPort;
  let tunEnabled = rt.tunEnabled;
  let node = '';
  let delay = 0;
  let nodeTotal = 0;
  let nodeDead = 0;

  if (ctl) {
    const v = await probe.apiGet('/version', 1500);
    coreAlive = v.ok;
    if (v.ok) {
      const c = await probe.apiGet('/configs', 1500);
      if (c.ok && c.data) {
        mode = c.data.mode || mode;
        mixedPort = c.data['mixed-port'] || mixedPort;
        tunEnabled = !!(c.data.tun && c.data.tun.enable);
      }
      const px = await probe.apiGet('/proxies', 2000);
      if (px.ok && px.data && px.data.proxies) {
        const all = px.data.proxies;
        const g = pickGroup(all);
        if (g) {
          node = shorten(g.now || '');
          const target = all[g.now];
          const hist = (target && target.history && target.history.length)
            ? target.history[target.history.length - 1]
            : (g.history && g.history.length ? g.history[g.history.length - 1] : null);
          if (hist) delay = hist.delay || 0;
          const st = countNodes(all, g);
          nodeTotal = st.total;
          nodeDead = st.dead;
        }
      }
    } else {
      // 控制器可能已随进程重启而换管道/换端口，下一轮重新发现
      probe.invalidateController();
    }
  }

  const inboundOk = coreAlive ? await probe.checkPort(mixedPort, 600) : false;
  const sysProxy = await probe.checkSystemProxy(mixedPort);
  const tunUp = tunEnabled ? probe.checkTunAdapter() : false;

  const tunActive = tunEnabled && tunUp;
  const captured = tunActive || sysProxy.pointsToPort;
  const captureMode = tunActive ? 'tun' : (sysProxy.pointsToPort ? 'sysproxy' : 'none');

  // 网络基线
  const net = await probe.readNetworkBaseline();
  if (net.signature && !cfg.baseline) {
    store.save({ baseline: net.signature });
    cfg = store.get();
  } else if (net.signature && cfg.baseline && net.signature !== cfg.baseline) {
    if (!facts.envChanged) {
      facts.envChangedSince = now;
      log('网络环境变化: ' + cfg.baseline + ' -> ' + net.signature);
    }
    facts.envChanged = true;
  } else {
    facts.envChanged = false;
  }

  Object.assign(facts, {
    coreAlive, coreProcess: !!ctl, inboundOk, captured, captureMode,
    mode, tunEnabled, mixedPort, node, delay, nodeTotal, nodeDead, stale: false,
  });

  const failed = !coreAlive || !inboundOk;
  if (failed) {
    failStreak++;
  } else {
    failStreak = 0;
    lastHeartbeatOk = now;
    everSuccess = true;
  }

  facts.stale = (now - lastHeartbeatOk) > cfg.staleSec * 1000;
  facts.grace = graceActive();

  // 换网提醒到期后重建基线，避免蓝色常驻成为噪音
  if (facts.envChanged && facts.envChangedSince &&
    (now - facts.envChangedSince) > cfg.envNoticeMin * 60000) {
    store.save({ baseline: net.signature });
    cfg = store.get();
    facts.envChanged = false;
    facts.envChangedSince = 0;
    log('换网提醒到期，重建基线');
  }

  recompute();

  // 首轮成功后立即补一次出口探测，避免开局长时间停在"未知"
  if (everSuccess && !facts.egressChecked) runEgress();
}

/** 节点名压缩：去掉国旗表情（Windows 不支持旗帜字形）与 "| 推荐" 后缀 */
function shorten(name) {
  if (!name) return '';
  const s = String(name)
    .replace(/[\u{1F1E6}-\u{1F1FF}]/gu, '')
    .split('|')[0]
    .trim();
  return s.length > 18 ? s.slice(0, 18) + '…' : s;
}

/** 统计所选组内节点健康度：dead = 最近一次测速为 0ms 或失败的节点 */
function countNodes(all, g) {
  const names = ((g && g.all) || []).filter(n => n && n !== 'DIRECT' && n !== 'REJECT');
  let dead = 0;
  let tested = 0;
  for (const n of names) {
    const p = all[n];
    if (!p || !p.history || !p.history.length) continue;
    tested++;
    const last = p.history[p.history.length - 1];
    if (!(last.delay > 0)) dead++;
  }
  return { total: names.length, dead, tested };
}

/** 从全部代理组中挑一个"有真实节点"的组，用于显示当前节点 */
function pickGroup(proxies) {
  const groups = Object.values(proxies).filter(p => p && p.type &&
    /Selector|URLTest|Fallback|LoadBalance/i.test(p.type) && p.name !== 'GLOBAL');
  const bad = /剩余流量|到期|官网|套餐|有效期/;
  for (const g of groups) {
    const now = g.now || '';
    if (!now || now === 'DIRECT' || now === 'REJECT') continue;
    if (bad.test(now)) continue;
    const target = proxies[now];
    if (target && target.type && /Selector|URLTest|Fallback|LoadBalance/i.test(target.type)) continue;
    return g;
  }
  return groups[0] || null;
}

let egressBusy = false;
let egressRetryTimer = null;

/**
 * 出口探测：按顺序尝试多个目标，任一通过即判定出口正常。
 * 失败后 15 秒复核一次——一次网络抖动不应把黄色钉满整个轮询周期。
 */
async function runEgress() {
  if (egressBusy) return;
  egressBusy = true;
  try {
    if (egressRetryTimer) { clearTimeout(egressRetryTimer); egressRetryTimer = null; }
    if (process.env.NETMONITOR_TRACE === '1') log('TRACE egress start');

    const port = facts.mixedPort || probe.readVergeRuntime().mixedPort;
    let last = null;

    for (const target of probe.EGRESS_TARGETS) {
      const r = await probe.checkEgress(port, EGRESS_TIMEOUT_MS, target);
      last = r;
      if (r.ok) {
        facts.egressOk = true;
        facts.egressChecked = true;
        facts.egressError = '';
        facts.egressStage = '';
        facts.egressHost = r.host;
        facts.egressMs = r.ms;
        lastEgressAt = Date.now();
        log('出口探测 OK ' + r.ms + 'ms ' + r.host + ' port=' + port);
        recompute();
        return;
      }
      log('出口探测失败 ' + r.host + ' 阶段=' + r.stage + ' ' + r.error + ' ' + r.ms + 'ms');
    }

    facts.egressOk = false;
    facts.egressChecked = true;
    facts.egressError = last ? last.error : '未知';
    facts.egressStage = last ? last.stage : 'connect';
    facts.egressHost = last ? last.host : '';
    facts.egressMs = last ? last.ms : 0;
    lastEgressAt = Date.now();
    log('出口探测 FAIL 全部目标失败 最后阶段=' + facts.egressStage + ' ' + facts.egressError);
    recompute();

    egressRetryTimer = setTimeout(() => {
      egressRetryTimer = null;
      runEgress();
    }, EGRESS_RETRY_MS);
  } finally {
    egressBusy = false;
  }
}

// ---------------------------------------------------------------- 状态发布

function recompute() {
  const prev = current;
  const next = evaluate(facts);
  const dim = failStreak === 1 && !facts.grace;

  // 单次失败不改变状态，只做降饱和提示（抖动抑制）
  const state = dim && prev.state ? prev.state : next.state;
  const reason = dim && prev.reason ? prev.reason : next.reason;

  if (!dim && (prev.state !== next.state || prev.reason !== next.reason)) {
    transitions.push({
      t: new Date().toISOString(),
      from: prev.state + '/' + prev.reason,
      to: next.state + '/' + next.reason,
    });
    if (transitions.length > 50) transitions.shift();
    log('状态 ' + prev.state + ' -> ' + next.state + ' (' + next.reason + ')');
  }
  current = { state, reason };

  publish(dim);
}

function publish(dim) {
  // 调试：NETMONITOR_DEBUG_STATE=DIRECT 可强制界面显示指定状态，用于验收配色
  const forced = process.env.NETMONITOR_DEBUG_STATE;
  if (forced && COLOR[forced]) current = { state: forced, reason: 'DEBUG' };

  const name = cfg.displayName || facts.profileName || '';
  const title = label(current.state, name);
  const sub = detail(current.state, current.reason, {
    node: facts.node,
    delay: facts.delay,
    port: facts.mixedPort,
    nodeTotal: facts.nodeTotal,
    nodeDead: facts.nodeDead,
    egressStage: facts.egressStage,
    staleSec: Math.round((Date.now() - lastHeartbeatOk) / 1000),
    egressError: facts.egressError,
  });

  if (win && !win.isDestroyed()) {
    win.webContents.send('state', {
      state: current.state,
      color: COLOR[current.state],
      title,
      sub,
      dim: !!dim,
      dotOnly: !!cfg.dotOnly,
    });
  }

  if (tray && !tray.isDestroyed()) {
    const img = nativeImage.createFromBuffer(
      dotPng(COLOR[current.state], 32, current.state === STATE.UNKNOWN)
    );
    tray.setImage(img);
    const tip = [
      title,
      sub,
      facts.coreAlive ? ('Clash 在线 · 端口 ' + (facts.mixedPort || '?') + ' · ' + (facts.mode || '?')) : 'Clash 未响应',
    ].join('\n').slice(0, 120);
    tray.setToolTip(tip);
  }
}

// ---------------------------------------------------------------- 诊断

function diagnosticText() {
  const lines = [];
  lines.push('NetMonitor v' + app.getVersion() + ' 诊断');
  lines.push('时间: ' + new Date().toLocaleString());
  lines.push('状态: ' + current.state + ' / ' + current.reason);
  lines.push('--- 探测项 ---');
  lines.push('核心在线: ' + facts.coreAlive + ' | 核心进程: ' + facts.coreProcess);
  lines.push('入口可连: ' + facts.inboundOk + ' (port ' + (facts.mixedPort || '?') + ')');
  lines.push('流量捕获: ' + facts.captured + ' | 方式: ' + facts.captureMode);
  lines.push('TUN 配置: ' + facts.tunEnabled + ' | 模式: ' + (facts.mode || '?'));
  lines.push('出口探测: ' + (facts.egressChecked
    ? (facts.egressOk
      ? 'OK ' + facts.egressMs + 'ms（' + facts.egressHost + '）'
      : 'FAIL 阶段=' + facts.egressStage + ' ' + facts.egressError + '（' + facts.egressHost + '）')
    : '未执行'));
  lines.push('当前节点: ' + (facts.node || '-') + ' ' + (facts.delay ? facts.delay + 'ms' : ''));
  lines.push('控制器: ' + (probe.controller ? probe.controller.type : '未发现'));
  lines.push('网络基线: ' + (cfg.baseline || '-') + ' | 已变化: ' + facts.envChanged);
  lines.push('--- 最近状态跃迁 ---');
  transitions.slice(-10).forEach(x => lines.push(x.t + '  ' + x.from + ' -> ' + x.to));
  return lines.join('\r\n');
}

// ---------------------------------------------------------------- 窗口

function clampToDisplay(x, y) {
  const displays = screen.getAllDisplays();
  const visible = displays.some(d => {
    const b = d.workArea;
    return x + 40 > b.x && x < b.x + b.width - 20 && y + 20 > b.y && y < b.y + b.height - 20;
  });
  if (visible) return { x, y };
  const b = screen.getPrimaryDisplay().workArea;
  return { x: b.x + b.width - WIN_W - 24, y: b.y + b.height - WIN_H - 24 };
}

/**
 * 锁定窗口尺寸
 *
 * 无边框窗口在 Windows 下仍可能被系统手势（双击、长按拖拽到屏幕边缘）触发最大化；
 * 一旦最大化，`.card` 是 100%×100% 就会铺满整屏，表现为"窗口无限扩大"。
 * 把 min/max 设为同一尺寸是最硬的一道约束：尺寸相同的窗口无法被放大。
 */
function lockSize(w, h) {
  if (!win || win.isDestroyed()) return;
  win.setMinimumSize(w, h);
  win.setMaximumSize(w, h);
  win.setResizable(false);
  win.setMaximizable(false);
  win.setFullScreenable(false);
  // 以系统实际给出的尺寸为准：透明无边框窗口在部分环境下会比请求值多 1–3px，
  // 若强行按请求值还原，会和系统反复拉锯，反而制造出持续的 resize。
  const [aw, ah] = win.getSize();
  expectSize = (Math.abs(aw - w) <= 6 && Math.abs(ah - h) <= 6) ? { w: aw, h: ah } : { w, h };
}

/**
 * 把窗口拉回预期尺寸
 * 关键点：窗口处于最大化/全屏时，setSize/setBounds 会被系统忽略，
 * 必须先退出该状态，再在下一帧改尺寸。
 */
function restoreWindowSize() {
  if (!win || win.isDestroyed()) return;
  if (win.isFullScreen()) win.setFullScreen(false);
  if (win.isMaximized()) win.unmaximize();
  const [cw, ch] = win.getSize();
  if (cw === expectSize.w && ch === expectSize.h) return;
  const [x, y] = win.getPosition();
  const p = lastGoodPos || { x, y };
  win.setBounds({ x: p.x, y: p.y, width: expectSize.w, height: expectSize.h }, false);
}

function createWindow() {
  const b = screen.getPrimaryDisplay().workArea;
  const saved = cfg.pos && typeof cfg.pos.x === 'number' ? cfg.pos : null;
  const pos = clampToDisplay(saved ? saved.x : b.x + b.width - WIN_W - 24,
    saved ? saved.y : b.y + b.height - WIN_H - 24);
  lastGoodPos = { x: pos.x, y: pos.y };

  const w = cfg.dotOnly ? DOT_SIZE : WIN_W;
  const h = cfg.dotOnly ? DOT_SIZE : WIN_H;

  win = new BrowserWindow({
    width: w, height: h, x: pos.x, y: pos.y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: cfg.alwaysOnTop,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.setAlwaysOnTop(cfg.alwaysOnTop, 'screen-saver');
  lockSize(w, h);

  // 四重兜底：即使系统或其它代码改了尺寸，也会立刻回到预期大小
  win.on('maximize', () => setImmediate(restoreWindowSize));
  win.on('enter-full-screen', () => setImmediate(restoreWindowSize));
  win.on('will-resize', e => e.preventDefault());
  win.on('resize', () => {
    if (!win || win.isDestroyed()) return;
    const [cw, ch] = win.getSize();
    // 允许 2px 误差：高 DPI 缩放下 DIP 与物理像素取整会差 1px
    if (Math.abs(cw - expectSize.w) <= 2 && Math.abs(ch - expectSize.h) <= 2) return;
    if (dragActive) return;                  // 拖动中由 drag-move 钉住尺寸，这里不插手
    const now = Date.now();
    if (now - lastResizeFix < 300) return;   // 防止自身 setBounds 触发递归
    lastResizeFix = now;
    log('窗口被异常改变为 ' + cw + 'x' + ch + '，尝试恢复为 ' + expectSize.w + 'x' + expectSize.h);
    setImmediate(restoreWindowSize);
  });

  win.once('ready-to-show', () => {
    win.showInactive();
    publish(false);
  });
  win.on('moved', () => {
    if (!win || win.isDestroyed()) return;
    const [cw, ch] = win.getSize();
    // 尺寸异常时（如被系统最大化后的 0,0）不写入配置，避免下次启动跑到左上角
    if (Math.abs(cw - expectSize.w) > 2 || Math.abs(ch - expectSize.h) > 2) return;
    const [x, y] = win.getPosition();
    lastGoodPos = { x, y };
    store.save({ pos: { x, y } });
    cfg = store.get();
  });
  win.on('closed', () => { win = null; });
}

function applyDotOnly() {
  if (!win || win.isDestroyed()) return;
  const [x, y] = win.getPosition();
  const w = cfg.dotOnly ? DOT_SIZE : WIN_W;
  const h = cfg.dotOnly ? DOT_SIZE : WIN_H;
  lockSize(w, h);
  win.setSize(w, h, false);
  win.setPosition(x, y);
  publish(false);
}

// ---------------------------------------------------------------- 托盘与菜单

function openPanel() {
  probe.openVergePanel().then(ok => {
    if (!ok) log('未能定位 Clash Verge，无法唤起面板');
  });
}

/**
 * 自启参数：打包后 process.execPath 即应用自身，不能再传 app 路径；
 * 开发态才需要把工程目录作为参数传回 electron.exe
 */
function loginItemOptions() {
  return app.isPackaged
    ? { path: process.execPath, args: [] }
    : { path: process.execPath, args: [app.getAppPath()] };
}

function isAutoStartOn() {
  try { return app.getLoginItemSettings(loginItemOptions()).openAtLogin; }
  catch (e) { return false; }
}

function setAutoStart(enabled) {
  try {
    app.setLoginItemSettings(Object.assign({ openAtLogin: enabled }, loginItemOptions()));
    store.save({ autoStart: enabled });
    cfg = store.get();
    log('开机自启: ' + enabled + ' (packaged=' + app.isPackaged + ')');
  } catch (e) { log('设置自启失败: ' + e.message); }
}

function buildMenu() {
  const autoOn = isAutoStartOn();
  return Menu.buildFromTemplate([
    { label: '立即检测', click: () => { lastEgressAt = 0; heartbeat(); runEgress(); } },
    { label: '打开 Clash Verge', click: openPanel },
    { label: '诊断详情（复制）', click: () => clipboard.writeText(diagnosticText()) },
    { type: 'separator' },
    {
      label: '开机自启', type: 'checkbox', checked: autoOn,
      click: item => setAutoStart(item.checked),
    },
    {
      label: '始终置顶', type: 'checkbox', checked: cfg.alwaysOnTop,
      click: item => {
        store.save({ alwaysOnTop: item.checked }); cfg = store.get();
        if (win) win.setAlwaysOnTop(item.checked, 'screen-saver');
      },
    },
    {
      label: '仅显示圆点', type: 'checkbox', checked: cfg.dotOnly,
      click: item => { store.save({ dotOnly: item.checked }); cfg = store.get(); applyDotOnly(); },
    },
    { type: 'separator' },
    { label: '退出', click: () => { app.isQuitting = true; app.quit(); } },
  ]);
}

function createTray() {
  tray = new Tray(nativeImage.createFromBuffer(dotPng(COLOR.UNKNOWN, 32, true)));
  tray.setToolTip('NetMonitor 启动中');
  tray.on('click', () => {
    if (!win) return createWindow();
    if (win.isVisible()) win.hide(); else win.showInactive();
  });
  tray.on('right-click', () => tray.popUpContextMenu(buildMenu()));
}

// ---------------------------------------------------------------- IPC

function registerIpc() {
  ipcMain.on('drag-start', () => {
    dragActive = true;
    if (win && !win.isDestroyed()) dragOrigin = win.getPosition();
  });
  ipcMain.on('drag-move', (e, d) => {
    if (!win || win.isDestroyed() || !dragOrigin) return;
    const x = dragOrigin[0] + Math.round(d.dx);
    const y = dragOrigin[1] + Math.round(d.dy);
    const [cw, ch] = win.getSize();
    const sizeOk = Math.abs(cw - expectSize.w) <= 2 && Math.abs(ch - expectSize.h) <= 2;
    if (sizeOk) {
      win.setPosition(x, y);
    } else {
      // 只调 setPosition 会被 Windows 当成系统级移动，靠近屏幕边缘时触发吸附式
      // 缩放（resizable:false 挡不住）。一旦发现尺寸被改，就每帧连尺寸一起钉住。
      win.setBounds({ x, y, width: expectSize.w, height: expectSize.h }, false);
    }
  });
  ipcMain.on('drag-end', () => {
    dragOrigin = null;
    if (win && !win.isDestroyed()) {
      const [x, y] = win.getPosition();
      const p = clampToDisplay(x, y);
      win.setPosition(p.x, p.y);
      store.save({ pos: p }); cfg = store.get();
      lastGoodPos = { x: p.x, y: p.y };
    }
    // 等系统移动循环收尾后再清标志并强制归位
    setTimeout(() => { dragActive = false; restoreWindowSize(); }, 150);
  });
  ipcMain.on('refresh', () => {
    if (process.env.NETMONITOR_TRACE === '1') log('TRACE ipc refresh');
    heartbeat(); runEgress();
  });
  ipcMain.on('open-panel', openPanel);
  ipcMain.on('menu', () => { if (tray) tray.popUpContextMenu(buildMenu()); });
}

/**
 * 从旧版数据目录迁移配置
 * 早期版本应用名为 netwatch，配置落在 %APPDATA%\netwatch；
 * 更名后目录变为 %APPDATA%\NetMonitor。首次启动时复制一次，
 * 避免窗口位置、自启勾选、网络基线被重置。
 */
function migrateLegacyConfig() {
  try {
    const legacy = path.join(app.getPath('appData'), 'netwatch', 'config.json');
    const target = path.join(app.getPath('userData'), 'config.json');
    if (fs.existsSync(target) || !fs.existsSync(legacy)) return;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(legacy, target);
  } catch (e) { /* 迁移失败不阻断启动 */ }
}

// ---------------------------------------------------------------- 启动

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { win.showInactive(); } });

  app.whenReady().then(async () => {
    migrateLegacyConfig();
    store = createStore(path.join(app.getPath('userData')));
    cfg = store.load();
    initLog();

    // macOS：不占 Dock，只驻菜单栏
    if (process.platform === 'darwin' && app.dock) app.dock.hide();

    // 系统代理状态交给 Chromium 自己的解析器，零子进程、且与浏览器行为一致
    probe.setSysProxyResolver(() => session.defaultSession.resolveProxy('https://www.google.com'));

    const pname = probe.readProfileName();
    if (pname) { facts.profileName = pname; }
    log('启动 NetMonitor v' + app.getVersion() + ' | 订阅: ' + (pname || '未知') + ' | 基线: ' + (cfg.baseline || '未建立'));

    registerIpc();

    // 命令行开关自启：NetMonitor.exe --toggle-autostart（不改界面，写完即退出）
    if (process.argv.includes('--toggle-autostart')) {
      const on = !isAutoStartOn();
      setAutoStart(on);
      log('CLI 切换自启 -> ' + on);
      app.quit();
      return;
    }

    createWindow();
    createTray();

    if (process.env.NETMONITOR_TRACE === '1') {
      setInterval(() => {
        if (win && !win.isDestroyed()) log('TRACE bounds ' + JSON.stringify(win.getBounds()));
      }, 2000);
    }

    // 调试：--shot 截图后退出，用于验证渲染而不依赖桌面截屏
    if (process.argv.includes('--shot')) {
      setTimeout(async () => {
        try {
          const img = await win.capturePage();
          const tag = process.env.NETMONITOR_DEBUG_STATE || 'live';
          // 写入 userData：打包后 app 目录在 asar 内只读
          const shotPath = path.join(app.getPath('userData'), 'shot-' + tag + '.png');
          fs.writeFileSync(shotPath, img.toPNG());
          log('截图已保存 ' + shotPath);
        } catch (e) { log('截图失败 ' + e.message); }
        app.quit();
      }, 6000);
    }

    await heartbeat();

    timerHeartbeat = setInterval(heartbeat, Math.max(3, cfg.heartbeatSec) * 1000);
    timerEgress = setInterval(() => {
      if (!facts.egressChecked || Date.now() - lastEgressAt > cfg.egressSec * 1000) runEgress();
    }, 5000);
  });

  app.on('window-all-closed', e => { e.preventDefault && e.preventDefault(); });
  app.on('before-quit', () => {
    if (timerHeartbeat) clearInterval(timerHeartbeat);
    if (timerEgress) clearInterval(timerEgress);
  });

  // 休眠唤醒后立即全量探测
  const { powerMonitor } = require('electron');
  app.whenReady().then(() => {
    powerMonitor.on('resume', () => {
      log('系统唤醒，立即重新探测');
      lastHeartbeatOk = Date.now();
      failStreak = 0;
      heartbeat();
      runEgress();
    });
  });
}
