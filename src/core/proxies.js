'use strict';
/**
 * /proxies 数据的纯函数处理：从 mihomo 的代理树里挑出"当前真正承载流量"的节点组。
 *
 * 抽到 core 层的原因：它决定界面上显示的节点名，一旦取错会误导排障方向
 * （例如全局模式下显示规则组的节点），因此需要能脱离 Electron 单测。
 */

/** 节流阀：这些组的 now 往往是"剩余流量/到期时间"之类的广告位，不是真实节点 */
const NOISE = /剩余流量|到期|官网|套餐|有效期/;
const GROUP_TYPE = /Selector|URLTest|Fallback|LoadBalance/i;

/**
 * @param {object} proxies  /proxies 返回的 proxies 字典
 * @param {string} mode     rule | global | direct
 * @returns {object|null}   选中节点所在的组
 */
function pickGroup(proxies, mode) {
  if (!proxies || typeof proxies !== 'object') return null;

  // 全局模式下所有流量都走 GLOBAL 组选中的节点，
  // 若仍按普通规则组取名，显示的节点与实际链路不符。
  if (mode === 'global' && proxies.GLOBAL) {
    const g0 = proxies.GLOBAL;
    if (g0.now && g0.now !== 'DIRECT' && g0.now !== 'REJECT') return g0;
  }

  const groups = Object.values(proxies).filter(p => p && p.type &&
    GROUP_TYPE.test(p.type) && p.name !== 'GLOBAL');

  for (const g of groups) {
    const now = g.now || '';
    if (!now || now === 'DIRECT' || now === 'REJECT') continue;
    if (NOISE.test(now)) continue;
    const target = proxies[now];
    if (target && target.type && GROUP_TYPE.test(target.type)) continue;  // 组中组，跳过
    return g;
  }
  return groups[0] || null;
}

/** 节点名压缩：去掉旗帜表情与"|"后的备注，超长截断 */
function shorten(name) {
  if (!name) return '';
  const s = String(name)
    .replace(/[\u{1F1E6}-\u{1F1FF}]/gu, '')
    .split('|')[0]
    .trim();
  return s.length > 18 ? s.slice(0, 18) + '…' : s;
}

module.exports = { pickGroup, shorten };
