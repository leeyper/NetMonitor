'use strict';
/**
 * 无界面全链路探针 —— 与生产运行环境一致（Electron），打印事实与判定
 * 用法: npm run check
 */

const isElectron = !!process.versions.electron;
let app = null;
let session = null;
if (isElectron) ({ app, session } = require('electron'));

const probe = require('../src/core/probe');
const { evaluate, label, detail, COLOR } = require('../src/core/state');

async function main() {
  const rt = probe.readVergeRuntime();
  const profileName = probe.readProfileName();

  console.log('订阅名称        :', profileName || '(未读到)');
  console.log('runtime 配置    : secret=' + (rt.secret ? '已设置(' + rt.secret.length + '位)' : '空')
    + ' | mixed-port=' + rt.mixedPort + ' | tun=' + rt.tunEnabled + ' | mode=' + rt.mode);

  const ctl = await probe.discoverController(true);
  console.log('控制器端点      :', ctl ? (ctl.type + ' ' + (ctl.socketPath || (ctl.host + ':' + ctl.port))) : '未发现');
  probe.setSecret(rt.secret);

  let coreAlive = false, mode = rt.mode, mixedPort = rt.mixedPort, tunEnabled = rt.tunEnabled;
  let node = '', delay = 0;

  if (ctl) {
    const v = await probe.apiGet('/version', 1500);
    coreAlive = v.ok;
    console.log('/version        :', v.ok ? '200 ' + v.data.version : 'FAIL ' + v.error);
    if (v.ok) {
      const c = await probe.apiGet('/configs', 1500);
      if (c.ok) {
        mode = c.data.mode;
        mixedPort = c.data['mixed-port'];
        tunEnabled = !!(c.data.tun && c.data.tun.enable);
      }
      const px = await probe.apiGet('/proxies', 2500);
      if (px.ok) {
        const groups = Object.values(px.data.proxies).filter(p => p.type &&
          /Selector|URLTest|Fallback|LoadBalance/i.test(p.type) && p.name !== 'GLOBAL');
        const bad = /剩余流量|到期|官网|套餐|有效期/;
        let chosen = null;
        for (const g of groups) {
          const now = g.now || '';
          if (now && now !== 'DIRECT' && !bad.test(now)) { chosen = g; break; }
        }
        chosen = chosen || groups[0];
        if (chosen) {
          node = chosen.now || '';
          const h = chosen.history && chosen.history.length ? chosen.history[chosen.history.length - 1] : null;
          delay = h ? h.delay || 0 : 0;
          console.log('代理组/节点     :', chosen.name, '->', node, delay ? delay + 'ms' : '');
        }
      }
    }
  }

  const inboundOk = coreAlive ? await probe.checkPort(mixedPort, 600) : false;
  const sysProxy = await probe.checkSystemProxy(mixedPort);
  const tunUp = tunEnabled ? probe.checkTunAdapter() : false;
  const tunActive = tunEnabled && tunUp;
  const captured = tunActive || sysProxy.pointsToPort;
  const captureMode = tunActive ? 'tun' : (sysProxy.pointsToPort ? 'sysproxy' : 'none');
  const net = await probe.readNetworkBaseline();

  console.log('入口端口        :', mixedPort, inboundOk ? '可连' : '不可连');
  console.log('系统代理        :', sysProxy.unknown ? '无法读取' : (sysProxy.enabled ? '开 ' + sysProxy.server : '关'),
    '| 指向本端口=' + sysProxy.pointsToPort);
  console.log('TUN             : 配置=' + tunEnabled + ' 网卡Up=' + tunUp + ' => 生效=' + tunActive);
  console.log('捕获            :', captured, '(' + captureMode + ')');
  console.log('默认路由        :', net.gateway || '?', '| 网段', net.prefixes.join(' '));

  const egress = inboundOk
    ? await probe.checkEgress(mixedPort, 6000)
    : { ok: false, error: '端口不可用', ms: 0 };
  console.log('出口探测        :', egress.ok ? 'OK ' + egress.ms + 'ms' : 'FAIL ' + egress.error + ' ' + egress.ms + 'ms');

  const facts = {
    grace: false, stale: false, coreAlive, coreProcess: !!ctl, inboundOk,
    captured, captureMode, mode, tunEnabled,
    egressOk: egress.ok, egressChecked: true, envChanged: false,
  };

  const r = evaluate(facts);
  const name = profileName || '本机';
  console.log('');
  console.log('================ 判定结果 ================');
  console.log('状态   :', r.state, COLOR[r.state]);
  console.log('原因码 :', r.reason);
  console.log('主文案 :', label(r.state, name));
  console.log('副文案 :', detail(r.state, r.reason, { node, delay, port: mixedPort, egressError: egress.error }));
  console.log('==========================================');
}

if (isElectron) {
  app.whenReady().then(async () => {
    probe.setSysProxyResolver(() => session.defaultSession.resolveProxy('https://www.google.com'));
    try { await main(); } catch (e) { console.error('探针异常:', e); }
    app.quit();
  });
} else {
  main().then(() => {
    console.log('（当前为纯 Node 环境，系统代理状态不可读；请用 npm run check 在 Electron 下运行）');
  });
}
