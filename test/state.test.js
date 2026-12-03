'use strict';
/** 状态机单元测试 —— 覆盖 7 个判定闸门与优先级 */

const { evaluate, STATE, REASON, label, detail } = require('../src/core/state');

const base = {
  grace: false, stale: false, coreAlive: true, coreProcess: true,
  inboundOk: true, captured: true, captureMode: 'sysproxy',
  mode: 'rule', tunEnabled: false, egressOk: true, egressChecked: true,
  envChanged: false,
};

const cases = [
  ['启动宽限期不报警', { grace: true }, STATE.UNKNOWN, REASON.WAITING_START],
  ['核心未运行 → 红', { coreAlive: false, coreProcess: false }, STATE.DIRECT, REASON.R1_CORE_DOWN],
  ['核心在跑但控制器读不到 → 灰', { coreAlive: false, coreProcess: true }, STATE.UNKNOWN, REASON.CONTROLLER_UNREACHABLE],
  ['数据过期 → 灰', { stale: true }, STATE.UNKNOWN, REASON.NO_DATA],
  ['入口端口不通 → 红', { inboundOk: false }, STATE.DIRECT, REASON.R2_INBOUND_DEAD],
  ['未捕获流量 → 红', { captured: false }, STATE.DIRECT, REASON.R3_NOT_CAPTURED],
  ['DIRECT 模式 → 红', { mode: 'direct' }, STATE.DIRECT, REASON.R4_MODE_DIRECT],
  ['出口不通 → 黄', { egressOk: false }, STATE.BLOCKED, REASON.EGRESS_FAIL],
  ['换网+未开TUN+仅系统代理 → 蓝', { envChanged: true }, STATE.DEGRADED, REASON.ENV_CHANGED],
  ['换网但 TUN 生效 → 绿（不报蓝）', { envChanged: true, tunEnabled: true, captureMode: 'tun' }, STATE.OK, REASON.HEALTHY],
  ['换网但仅系统代理而 TUN 已开 → 绿', { envChanged: true, tunEnabled: true, captureMode: 'sysproxy' }, STATE.OK, REASON.HEALTHY],
  ['全部通过 → 绿', {}, STATE.OK, REASON.HEALTHY],
  ['出口尚无结论 → 灰（不给假绿）', { egressChecked: false }, STATE.UNKNOWN, REASON.NO_DATA],
  ['红灯优先于黄灯', { captured: false, egressOk: false }, STATE.DIRECT, REASON.R3_NOT_CAPTURED],
  ['灰灯优先于红灯', { stale: true, captured: false }, STATE.UNKNOWN, STATE.UNKNOWN === STATE.UNKNOWN ? REASON.NO_DATA : ''],
];

let pass = 0;
const fails = [];
for (const [name, patch, expState, expReason] of cases) {
  const r = evaluate(Object.assign({}, base, patch));
  if (r.state === expState && r.reason === expReason) {
    pass++;
    console.log('  PASS  ' + name + '  ->  ' + r.state + '/' + r.reason);
  } else {
    fails.push(name + ' 期望 ' + expState + '/' + expReason + '，实际 ' + r.state + '/' + r.reason);
    console.log('  FAIL  ' + name + '  ->  ' + r.state + '/' + r.reason);
  }
}

console.log('');
console.log(label(STATE.OK, '示例订阅'));
console.log(label(STATE.DIRECT, '示例订阅'));
console.log(label(STATE.BLOCKED, '示例订阅'));
console.log(label(STATE.DEGRADED, '示例订阅'));
console.log(label(STATE.UNKNOWN, '示例订阅'));
console.log('');

// 模式感知：全局模式下文案与副标题需要区分
const lRule = label(STATE.BLOCKED, '示例订阅', { mode: 'rule' });
const lGlobal = label(STATE.BLOCKED, '示例订阅', { mode: 'global' });
const dGlobalOk = detail(STATE.OK, 'HEALTHY', { node: '日本节点', delay: 120, mode: 'global' });
const dRuleOk = detail(STATE.OK, 'HEALTHY', { node: '日本节点', delay: 120, mode: 'rule' });
console.log('黄灯(规则): ' + lRule);
console.log('黄灯(全局): ' + lGlobal);
console.log('绿灯(全局): ' + dGlobalOk);
console.log('绿灯(规则): ' + dRuleOk);
if (lRule === lGlobal) {
  console.log('  ! 全局/规则模式的黄灯文案应不同');
  process.exit(1);
}
if (!dGlobalOk.startsWith('全局 · ') || dRuleOk.startsWith('全局')) {
  console.log('  ! 全局模式的副标题标注不符合预期');
  process.exit(1);
}
console.log('');

// 选组逻辑：全局模式必须读 GLOBAL 组，否则显示的节点与实际链路不符
const { pickGroup } = require('../src/core/proxies');
const px = {
  GLOBAL: { name: 'GLOBAL', type: 'Selector', now: '全局节点', all: ['全局节点', '规则节点'] },
  '规则选择': { name: '规则选择', type: 'Selector', now: '规则节点', all: ['规则节点'] },
  '全局节点': { name: '全局节点', type: 'Shadowsocks' },
  '规则节点': { name: '规则节点', type: 'Shadowsocks' },
};
const gRule = pickGroup(px, 'rule');
const gGlobal = pickGroup(px, 'global');
console.log('选组(规则): ' + (gRule && gRule.name));
console.log('选组(全局): ' + (gGlobal && gGlobal.name));
if (!gRule || gRule.name !== '规则选择') {
  console.log('  ! 规则模式选组不符合预期');
  process.exit(1);
}
if (!gGlobal || gGlobal.name !== 'GLOBAL') {
  console.log('  ! 全局模式应取 GLOBAL 组');
  process.exit(1);
}
console.log('');

// 失败计数文案
const d1 = detail(STATE.BLOCKED, REASON.EGRESS_FAIL, { nodeTotal: 12, nodeDead: 12 });
const d2 = detail(STATE.BLOCKED, REASON.EGRESS_FAIL, { nodeTotal: 12, nodeDead: 5 });
const d3 = detail(STATE.BLOCKED, REASON.EGRESS_FAIL, { nodeTotal: 0, nodeDead: 0, egressStage: 'http', egressError: '超时' });
const d4 = detail(STATE.BLOCKED, REASON.EGRESS_FAIL, { nodeTotal: 0, nodeDead: 0, egressStage: 'tunnel', egressError: '隧道拒绝 HTTP 502' });
console.log('副文案(全部超时): ' + d1);
console.log('副文案(部分超时): ' + d2);
console.log('副文案(目标无响应): ' + d3);
console.log('副文案(隧道失败):   ' + d4);
if (d1 !== '全部 12 个节点超时' || d2 !== '5/12 节点超时') {
  console.log('  ! 失败计数文案不符合预期');
  process.exit(1);
}
if (!d3.includes('目标无响应') || !d4.includes('无法建立代理隧道')) {
  console.log('  ! 分阶段文案不符合预期');
  process.exit(1);
}
console.log('');
console.log(pass + '/' + cases.length + ' 通过');
if (fails.length) {
  fails.forEach(f => console.log('  ! ' + f));
  process.exit(1);
}
