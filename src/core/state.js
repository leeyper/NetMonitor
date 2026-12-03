'use strict';
/**
 * 状态机 —— 纯函数，不依赖 Electron / 网络，便于单元测试
 *
 * 判定优先级：UNKNOWN > DIRECT > BLOCKED > DEGRADED > OK
 * 依据《网络监控小组件-需求规格 v0.1》第 3.2 节
 */

const STATE = {
  UNKNOWN: 'UNKNOWN',
  DIRECT: 'DIRECT',
  BLOCKED: 'BLOCKED',
  DEGRADED: 'DEGRADED',
  OK: 'OK',
};

const COLOR = {
  UNKNOWN: '#5F6368',
  DIRECT: '#C5221F',
  BLOCKED: '#8A6100',
  DEGRADED: '#1A56DB',
  OK: '#1E7B45',
};

const REASON = {
  NO_DATA: 'NO_DATA',
  WAITING_START: 'WAITING_START',
  CONTROLLER_UNREACHABLE: 'CONTROLLER_UNREACHABLE',
  R1_CORE_DOWN: 'R1_CORE_DOWN',
  R2_INBOUND_DEAD: 'R2_INBOUND_DEAD',
  R3_NOT_CAPTURED: 'R3_NOT_CAPTURED',
  R4_MODE_DIRECT: 'R4_MODE_DIRECT',
  EGRESS_FAIL: 'EGRESS_FAIL',
  ENV_CHANGED: 'ENV_CHANGED',
  HEALTHY: 'HEALTHY',
};

/**
 * @param {object}  f
 * @param {boolean} f.grace             是否处于启动宽限期
 * @param {boolean} f.stale             最近一次成功心跳是否超过 staleSec
 * @param {boolean} f.coreAlive         控制器 /version 是否可达
 * @param {boolean} f.coreProcess       核心进程是否存在
 * @param {boolean} f.inboundOk         本地入口端口是否可连
 * @param {boolean} f.captured          流量是否被捕获
 * @param {string}  f.captureMode       'tun' | 'sysproxy' | 'none'
 * @param {string}  f.mode              rule | global | direct
 * @param {boolean} f.tunEnabled        配置中 TUN 是否开启
 * @param {boolean} f.egressOk          出口探测是否通过
 * @param {boolean} f.egressChecked     出口探测是否已有结果
 * @param {boolean} f.envChanged        网络环境是否相对基线发生变化
 */
function evaluate(f) {
  // ① 启动宽限期：不报警
  if (f.grace) {
    return { state: STATE.UNKNOWN, reason: REASON.WAITING_START };
  }

  // ② 核心明确未运行 → 红（确定性失败，不是"未知"）
  if (!f.coreAlive && !f.coreProcess) {
    return { state: STATE.DIRECT, reason: REASON.R1_CORE_DOWN };
  }

  // ③ 核心在跑但控制器读不到 → 灰（无法判断，不冒充红也不冒充绿）
  if (!f.coreAlive) {
    return { state: STATE.UNKNOWN, reason: REASON.CONTROLLER_UNREACHABLE };
  }

  // ④ 数据过期 → 灰
  if (f.stale) {
    return { state: STATE.UNKNOWN, reason: REASON.NO_DATA };
  }

  // ⑤ 入口可用性
  if (!f.inboundOk) {
    return { state: STATE.DIRECT, reason: REASON.R2_INBOUND_DEAD };
  }

  // ⑥ 路径捕获
  if (!f.captured) {
    return { state: STATE.DIRECT, reason: REASON.R3_NOT_CAPTURED };
  }

  // ⑦ 模式陷阱
  if (f.mode === 'direct') {
    return { state: STATE.DIRECT, reason: REASON.R4_MODE_DIRECT };
  }

  // ⑧ 出口连通
  if (f.egressChecked && !f.egressOk) {
    return { state: STATE.BLOCKED, reason: REASON.EGRESS_FAIL };
  }
  if (!f.egressChecked) {
    return { state: STATE.UNKNOWN, reason: REASON.NO_DATA };
  }

  // ⑨ 换网降级：仅"换了网络 + TUN 未开 + 仅靠系统代理"才报
  if (f.envChanged && !f.tunEnabled && f.captureMode === 'sysproxy') {
    return { state: STATE.DEGRADED, reason: REASON.ENV_CHANGED };
  }

  return { state: STATE.OK, reason: REASON.HEALTHY };
}

function label(state, name, ctx) {
  const n = name || '本机';
  const mode = (ctx && ctx.mode) || '';
  switch (state) {
    case STATE.OK: return n + ' · 代理正常';
    case STATE.DIRECT: return '可能直连 / 入口不通 · 看面板';
    case STATE.BLOCKED:
      // 全局模式下所有流量都走代理，出口失败等于全断；
      // 规则模式下国内站点仍可直连，说法要区分开
      return mode === 'global'
        ? '代理不通 · 全流量受影响'
        : '代理不通 · 国内直连可能仍可用';
    case STATE.DEGRADED: return '换网 · 仅系统代理（未开 TUN）';
    default: return '未知 · 数据已过期';
  }
}

function detail(state, reason, ctx) {
  ctx = ctx || {};
  if (state === STATE.OK) {
    const node = ctx.node || '未知节点';
    const delay = ctx.delay > 0 ? ctx.delay + 'ms' : '—';
    // 规则模式是默认态，不加标注；切到全局时给出显式提示，
    // 让"模式已改变"这件事在组件上可见
    const tag = ctx.mode === 'global' ? '全局 · ' : '';
    return tag + node + ' · ' + delay;
  }
  if (state === STATE.DEGRADED) {
    return '网络环境已变化，部分程序会绕过代理直连';
  }
  switch (reason) {
    case REASON.WAITING_START: return '等待代理启动（宽限期）';
    case REASON.CONTROLLER_UNREACHABLE: return '核心在运行，但控制器读不到';
    case REASON.NO_DATA: return ctx.staleSec ? '最近一次有效探测 ' + ctx.staleSec + ' 秒前' : '暂无有效探测结果';
    case REASON.R1_CORE_DOWN: return 'Clash 核心未运行';
    case REASON.R2_INBOUND_DEAD: return '本地端口 ' + (ctx.port || '?') + ' 无响应';
    case REASON.R3_NOT_CAPTURED: return '系统代理与 TUN 均未开启';
    case REASON.R4_MODE_DIRECT: return '当前模式为 DIRECT，全部直连';
    case REASON.EGRESS_FAIL: {
      const total = ctx.nodeTotal || 0;
      const dead = ctx.nodeDead || 0;
      if (dead > 0 && total > 0) {
        return dead >= total ? '全部 ' + total + ' 个节点超时' : dead + '/' + total + ' 节点超时';
      }
      // 分阶段给结论：隧道都建不起来是代理问题，隧道通了但目标不回包是目标问题
      const stage = ctx.egressStage;
      if (stage === 'connect' || stage === 'tunnel') {
        return '无法建立代理隧道：' + (ctx.egressError || '失败');
      }
      return '隧道已建立但目标无响应：' + (ctx.egressError || '超时');
    }
    default: return '';
  }
}

module.exports = { STATE, COLOR, REASON, evaluate, label, detail };
