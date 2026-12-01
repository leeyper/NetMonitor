'use strict';
/** 配置读写：位于 %APPDATA%\NetMonitor\config.json */

const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  displayName: '',          // 空 = 自动读取当前订阅名
  autoStart: false,
  alwaysOnTop: true,
  dotOnly: false,
  pos: null,                // { x, y }
  heartbeatSec: 10,
  egressSec: 60,
  staleSec: 45,
  startupGraceSec: 90,      // 开机宽限期
  envNoticeMin: 3,          // 换网提醒持续分钟数，到期自动重建基线
  baseline: '',             // 网络环境基线签名
  logLevel: 'info',
};

function createStore(dir) {
  const file = path.join(dir, 'config.json');
  let data = Object.assign({}, DEFAULTS);

  function load() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      data = Object.assign({}, DEFAULTS, raw);
    } catch (e) { /* 首次运行或损坏，用默认值 */ }
    return data;
  }

  function save(patch) {
    if (patch) Object.assign(data, patch);
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
    } catch (e) { /* 忽略写盘失败，不阻断主流程 */ }
    return data;
  }

  return { load, save, get: () => data, file, DEFAULTS };
}

module.exports = { createStore, DEFAULTS };
