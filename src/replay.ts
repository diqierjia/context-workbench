import type { SessionCostSummary, StepDetail, WorkbenchSessionState } from './types.js'
import { formatTokensK } from './tokens.js'

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatRmb(val: number): string {
  if (!Number.isFinite(val) || val === 0) return '¥0.00'
  if (val < 0.01) return `¥${val.toFixed(4)}`
  if (val < 1) return `¥${val.toFixed(3)}`
  return `¥${val.toFixed(2)}`
}

/**
 * 生成自包含单文件中文 HTML 会话回放页（v4 浅色纸感编辑风，直线折线 + 缓存与花费对比）。
 */
export function renderWorkbenchReplayHtml(
  state: WorkbenchSessionState,
  contextWindowTokens: number,
  costSummary?: SessionCostSummary,
  stepDetails?: Record<number, StepDetail>,
): string {
  const safeJson = JSON.stringify({
    sessionId: state.sessionId,
    contextWindowTokens,
    updatedAt: state.updatedAt,
    stats: state.stats,
    evictions: state.evictions,
    pins: state.pins,
    rounds: state.rounds,
    snapshots: state.snapshots,
    costSummary: costSummary ?? null,
    stepDetails: stepDetails ?? {},
  }).replace(/</g, '\\u003c')

  const overallHitPct = costSummary ? Math.round((costSummary.overallCacheHitRate || 0) * 100) : 0
  const actualCost = costSummary?.actualTotalCostCny ?? 0
  const baselineCost = costSummary?.baselineTotalCostCny ?? 0
  const costDiff = baselineCost - actualCost
  const costDiffPct = baselineCost > 0 ? Math.round((Math.abs(costDiff) / baselineCost) * 100) : 0

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>上下文工作台 · 会话回放 — ${escapeHtml(state.sessionId)}</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    padding: 36px 36px 56px;
    background: #faf9f6;
    color: #1c1917;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Helvetica Neue", sans-serif;
    -webkit-font-smoothing: antialiased;
    line-height: 1.6;
  }
  .wrap { max-width: 980px; margin: 0 auto; }
  .header {
    display: flex; justify-content: space-between; align-items: flex-end;
    gap: 16px; padding-bottom: 22px; margin-bottom: 24px;
    border-bottom: 1px solid #e7e5e0; flex-wrap: wrap;
  }
  .eyebrow { font-size: 11.5px; letter-spacing: 0.06em; color: #78716c; margin-bottom: 4px; }
  h1 { margin: 0; font-size: 26px; font-weight: 600; letter-spacing: -0.025em; color: #1c1917; }
  .meta-pill {
    font-size: 12px; padding: 5px 12px; border-radius: 999px;
    background: #ffffff; border: 1px solid #e7e5e0; color: #57534e;
  }
  .metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px 22px; margin-bottom: 14px; }
  @media (max-width: 760px) { .metrics { grid-template-columns: repeat(2, 1fr); } }
  .metric-k { font-size: 12px; color: #78716c; }
  .metric-v {
    font-size: 26px; font-weight: 600; letter-spacing: -0.03em; color: #1c1917;
    margin-top: 2px; line-height: 1.2; font-variant-numeric: tabular-nums;
  }
  .metric-s { font-size: 12px; color: #78716c; margin-top: 3px; }
  .save-chip {
    display: inline-block; margin-left: 6px; padding: 1px 8px; border-radius: 999px;
    font-size: 11.5px; font-weight: 500; background: #ecfdf5; color: #047857; vertical-align: 3px;
  }
  .warn-chip {
    display: inline-block; margin-left: 6px; padding: 1px 8px; border-radius: 999px;
    font-size: 11.5px; font-weight: 500; background: #fef3c7; color: #92400e; vertical-align: 3px;
  }
  .cost-note { font-size: 11.5px; color: #a8a29e; margin-bottom: 20px; line-height: 1.5; }
  .card {
    background: #ffffff; border: 1px solid #eceae4; border-radius: 16px;
    padding: 22px 26px; margin-bottom: 20px; box-shadow: 0 1px 2px rgba(28,25,23,0.03);
  }
  .card-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin-bottom: 16px; flex-wrap: wrap; }
  .card h2 { margin: 0; font-size: 15px; font-weight: 600; color: #1c1917; }
  .card-sub { font-size: 12px; color: #78716c; }
  svg.curve { width: 100%; height: auto; display: block; }
  .divider { height: 1px; background: #f2f0eb; margin: 18px 0 16px; }
  .scrubber {
    display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
    margin-top: 14px; padding: 8px 12px;
    background: #faf9f6; border: 1px solid #eceae4; border-radius: 10px;
  }
  .scrubber input[type=range] { flex: 1; min-width: 120px; accent-color: #0f766e; cursor: pointer; }
  .play-btn {
    border: 1px solid #1c1917; background: #1c1917; color: #faf9f6;
    border-radius: 999px; padding: 4px 12px; font-size: 12px; font-weight: 500; cursor: pointer;
  }
  .play-btn:hover { background: #292524; }
  .step-btn {
    border: 1px solid #e2dfd9; background: #ffffff; color: #44403c;
    border-radius: 7px; padding: 3px 9px; font-size: 12px; font-weight: 500; cursor: pointer;
  }
  .step-btn:hover { border-color: #c7c2b8; color: #1c1917; background: #f5f4f0; }
  .play-meta { font-size: 12px; color: #57534e; font-variant-numeric: tabular-nums; }
  .bar-wrap { margin-bottom: 12px; }
  .bar {
    display: flex; height: 18px; border-radius: 6px; overflow: hidden; background: #f2f0eb;
    background-image: linear-gradient(to right, rgba(28,25,23,0.06) 1px, transparent 1px);
    background-size: 25% 100%;
  }
  .seg { height: 100%; flex-shrink: 0; min-width: 4px; cursor: pointer; border-right: 1px solid #ffffff; transition: width 0.28s ease, opacity 0.15s ease, filter 0.15s ease; }
  .bar-scale { display: flex; justify-content: space-between; margin-top: 5px; font-size: 11px; color: #a8a29e; font-variant-numeric: tabular-nums; }
  .seg:last-child { border-right: none; }
  .seg:hover { filter: brightness(1.08); }
  .seg.is-dim { opacity: 0.38; }
  .legend { display: flex; flex-wrap: wrap; gap: 14px 18px; font-size: 12px; color: #57534e; }
  .seg-pills { display: flex; flex-wrap: wrap; gap: 8px; }
  .seg-btn {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 5px 11px; border-radius: 8px;
    border: 1px solid #e7e5e0; background: #ffffff;
    font-size: 12px; color: #44403c; cursor: pointer; transition: all 0.15s ease;
  }
  .seg-btn:hover { border-color: #c7c2b8; background: #faf9f6; color: #1c1917; }
  .seg-btn.is-active { border-color: #1c1917; background: #f5f4f0; color: #1c1917; font-weight: 600; }
  .seg-btn.is-empty { color: #a8a29e; border-color: #f2f0eb; background: #fafaf9; cursor: default; }
  .swatch { width: 9px; height: 9px; border-radius: 2.5px; display: inline-block; flex-shrink: 0; }
  .dot { width: 8px; height: 8px; border-radius: 99px; display: inline-block; margin-right: 6px; vertical-align: middle; }
  .detail-drawer { margin-top: 14px; padding: 14px 16px; background: #faf9f6; border: 1px solid #e7e5e0; border-radius: 12px; }
  .detail-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
  .detail-title { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; color: #1c1917; }
  .detail-close { border: none; background: transparent; color: #78716c; font-size: 12px; cursor: pointer; padding: 3px 8px; border-radius: 6px; }
  .detail-close:hover { background: rgba(28,25,23,0.06); color: #1c1917; }
  .detail-item { background: #ffffff; border: 1px solid #eceae4; border-radius: 10px; padding: 12px 14px; margin-bottom: 10px; }
  .detail-item:last-child { margin-bottom: 0; }
  .detail-item-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; font-size: 12.5px; font-weight: 600; color: #1c1917; }
  .detail-tag { font-size: 10.5px; padding: 1px 7px; border-radius: 999px; background: #f2f0eb; color: #57534e; font-weight: 500; margin-left: 6px; }
  .detail-sub { font-size: 11.5px; color: #78716c; font-weight: 400; margin-left: 6px; }
  .detail-pre {
    margin: 0; padding: 10px 12px; border-radius: 8px;
    background: #fafaf9; border: 1px solid #f0eee9;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px; line-height: 1.6; color: #292524;
    white-space: pre-wrap; word-break: break-word; max-height: 300px; overflow: auto;
  }
  .cols { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr); gap: 20px; }
  .cols > * { min-width: 0; }
  @media (max-width: 960px) { .cols { grid-template-columns: minmax(0, 1fr); } }
  .note-card { background: #fffdf7; border: 1px solid #f0e8d5; border-radius: 12px; padding: 15px 17px; margin-bottom: 12px; min-width: 0; overflow-wrap: anywhere; }
  .note-card:last-child { margin-bottom: 0; }
  .pin-card { background: #fafaf9; border: 1px solid #eceae4; border-radius: 12px; padding: 15px 17px; margin-bottom: 12px; min-width: 0; overflow-wrap: anywhere; }
  .pin-card:last-child { margin-bottom: 0; }
  .item-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; font-size: 14px; font-weight: 600; color: #1c1917; flex-wrap: wrap; min-width: 0; }
  .pill-amber { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #fef3c7; color: #92400e; font-weight: 500; }
  .pill-rose { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #ffe4e6; color: #9f1239; font-weight: 500; }
  .body { font-size: 13px; color: #44403c; margin: 8px 0 10px; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; }
  .quote {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px; line-height: 1.6; color: #44403c;
    background: #ffffff; border: 1px solid #eceae4; border-radius: 8px;
    padding: 10px 12px; margin: 9px 0 10px; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word;
  }
  .foot { display: flex; justify-content: space-between; font-size: 11.5px; color: #a8a29e; flex-wrap: wrap; gap: 6px; overflow-wrap: anywhere; word-break: break-word; }
</style>
</head>
<body>
<div class="wrap">
  <div class="header">
    <div>
      <div class="eyebrow">上下文工作台 · 会话回放 · ${escapeHtml(state.sessionId)}</div>
      <h1>上下文演变记录</h1>
    </div>
    <span class="meta-pill">窗口预算 ${formatTokensK(contextWindowTokens)} · 更新于 ${escapeHtml(state.updatedAt.slice(0, 16).replace('T', ' '))}</span>
  </div>

  <div class="metrics">
    <div>
      <div class="metric-k">缓存命中率</div>
      <div class="metric-v">${overallHitPct}%</div>
      <div class="metric-s">${costSummary && costSummary.totalPromptTokens > 0 ? `命中 ${formatTokensK(costSummary.totalCacheReadTokens)} / ${formatTokensK(costSummary.totalPromptTokens)}` : '暂无输入统计'}</div>
    </div>
    <div>
      <div class="metric-k">实际累计花费</div>
      <div class="metric-v">${formatRmb(actualCost)}</div>
      <div class="metric-s">${escapeHtml(costSummary?.pricingLabel || '估算')}</div>
    </div>
    <div>
      <div class="metric-k">不用工作台理论花费</div>
      <div class="metric-v">${formatRmb(baselineCost)}${costDiffPct > 0 ? `<span class="${costDiff >= 0 ? 'save-chip' : 'warn-chip'}">${costDiff >= 0 ? `实省 ${costDiffPct}%` : `多花 ${costDiffPct}%`}</span>` : ''}</div>
      <div class="metric-s">跳过纯整理步 · 扣工作台开销 · 纯累加保缓存</div>
    </div>
  </div>
  ${costSummary ? `<div class="cost-note">计费口径（${escapeHtml(costSummary.displayModel || costSummary.model || costSummary.pricingLabel)} · ${costSummary.pricingSource === 'custom' ? '自定义单价' : costSummary.pricingSource === 'catalog' ? 'models.dev' : costSummary.pricingSource === 'builtin' ? '内置参考' : '默认估算'}）：输入 ¥${Number(costSummary.inputPerMillion.toFixed(4))} / 缓存读 ¥${Number(costSummary.cacheReadPerMillion.toFixed(4))} / 输出 ¥${Number(costSummary.outputPerMillion.toFixed(4))}（元/百万 Token）· ${costSummary.apiMeasuredSteps}/${costSummary.totalSteps} 步逐帧实测${costSummary.dshTotalsSynced ? ' · 已对齐 DSH 原生累计用量' : ''}。</div>` : ''}

  <div class="card">
    <div class="card-head">
      <h2>上下文长度变化</h2>
      <div class="legend">
        <span><i class="dot" style="background:#0f766e"></i>实际上下文长度</span>
        <span><i class="dot" style="background:#a8a29e"></i>原始累加对照（虚线）</span>
        <span><i class="dot" style="background:#d97706"></i>收走节点</span>
        <span><i class="dot" style="background:#94a3b8"></i>轮次分割（竖虚线）</span>
      </div>
    </div>
    <svg class="curve" id="curveSvg" viewBox="0 0 900 205"></svg>
    <div class="divider"></div>
    <div class="card-head" style="margin-bottom:10px">
      <h2 id="turnTitle" style="font-size:13.5px">内容构成</h2>
      <span class="card-sub" id="turnMeta"></span>
    </div>
    <div class="bar-wrap">
      <div class="bar" id="deskBar"></div>
      <div class="bar-scale" id="deskBarScale"></div>
    </div>
    <div class="seg-pills" id="deskLegend"></div>
    <div class="scrubber" data-playback-bar="true">
      <button type="button" class="play-btn" id="playBtn">▶ 播放回放</button>
      <button type="button" class="step-btn" id="prevBtn" title="上一步">‹</button>
      <button type="button" class="step-btn" id="nextBtn" title="下一步">›</button>
      <input id="turnSlider" type="range" min="0" max="${Math.max(0, state.snapshots.length - 1)}" value="${Math.max(0, state.snapshots.length - 1)}" />
      <button type="button" class="step-btn" id="speedBtn" title="切换倍速">1x</button>
      <span class="play-meta" id="playMeta"></span>
    </div>
    <div id="detailDrawerHost"></div>
  </div>

  <div class="cols">
    <div class="card" style="margin-bottom:0">
      <div class="card-head"><h2>留存便条 (${state.evictions.filter(e => !e.mergedInto).length})</h2><span class="card-sub">原文已归档，随时可取回</span></div>
      <div id="evictionsList"></div>
    </div>
    <div class="card" style="margin-bottom:0">
      <div class="card-head"><h2>常驻固定 (${state.pins.length})</h2><span class="card-sub">始终保留，不受压缩影响</span></div>
      <div id="pinsList"></div>
    </div>
  </div>
</div>
<script>
const DATA = ${safeJson};
const COLORS = [
  { key: 'system', name: '系统提示', color: '#475569', sum: b => b.systemTokens || 0 },
  { key: 'pin', name: '常驻固定', color: '#e11d48', sum: b => b.pinTokens || 0 },
  { key: 'dialog', name: '对话内容', color: '#2563eb', sum: b => b.activeTurnTokens || 0 },
  { key: 'tool', name: '工具输出', color: '#d97706', sum: b => (b.toolResultTokens || 0) + (b.retrievedTokens || 0) },
  { key: 'note', name: '工作台便条', color: '#059669', sum: b => (b.noteTokens || 0) + (b.usageLineTokens || 0) },
];
let activeSegKey = null;
function escHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function fmtK(n) { return n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'K' : String(n); }
function fmtRmb(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v === 0) return '¥0.00';
  if (v < 0.01) return '¥' + v.toFixed(4);
  if (v < 1) return '¥' + v.toFixed(3);
  return '¥' + v.toFixed(2);
}
function polylinePath(pts) {
  if (!pts.length) return '';
  return pts.map((p, i) => (i === 0 ? 'M ' : 'L ') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
}

function drawCurve(activeIdx) {
  const svg = document.getElementById('curveSvg');
  const snaps = DATA.snapshots || [];
  if (!snaps.length) { svg.innerHTML = ''; return; }
  const W = 900, H = 212, padL = 46, padR = 24, padT = 30, padB = 30;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const dense = snaps.length > 36;
  const maxVal = Math.max(1000, ...snaps.map(s => Math.max(s.deskTokens || 0, s.rawTokens || 0)));
  const yMax = Math.ceil((maxVal * 1.2) / 500) * 500;
  const xOf = i => snaps.length === 1 ? padL + plotW / 2 : padL + (i / (snaps.length - 1)) * plotW;
  const yOf = v => padT + plotH - (Math.min(v, yMax) / yMax) * plotH;
  const deskPts = snaps.map((s, i) => [xOf(i), yOf(s.deskTokens || 0)]);
  const rawPts = snaps.map((s, i) => [xOf(i), yOf(s.rawTokens || 0)]);
  const deskD = polylinePath(deskPts), rawD = polylinePath(rawPts);

  let out = '<defs><linearGradient id="pFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#0f766e" stop-opacity="0.13"/><stop offset="100%" stop-color="#0f766e" stop-opacity="0.01"/></linearGradient></defs>';
  [0, 0.33, 0.66, 1].forEach(r => {
    const val = Math.round(yMax * r), y = yOf(val);
    out += '<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="' + (r === 0 ? '#e7e5e0' : '#f2f0eb') + '" ' + (r === 0 ? '' : 'stroke-dasharray="3 4"') + '/>';
    out += '<text x="' + (padL - 10) + '" y="' + (y + 3.5) + '" text-anchor="end" fill="#a8a29e" font-size="10.5">' + fmtK(val) + '</text>';
  });
  if (snaps.length > 1) {
    const ribbon = 'M ' + rawPts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L ') + ' L ' + [...deskPts].reverse().map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L ') + ' Z';
    const areaD = deskD + ' L ' + deskPts[deskPts.length - 1][0].toFixed(1) + ' ' + (padT + plotH).toFixed(1) + ' L ' + deskPts[0][0].toFixed(1) + ' ' + (padT + plotH).toFixed(1) + ' Z';
    out += '<path d="' + ribbon + '" fill="rgba(214,211,209,0.22)"/>';
    out += '<path d="' + rawD + '" fill="none" stroke="#a8a29e" stroke-width="1.5" stroke-dasharray="4 4"/>';
    out += '<path d="' + areaD + '" fill="url(#pFill)"/>';
    out += '<path d="' + deskD + '" fill="none" stroke="#0f766e" stroke-width="' + (dense ? '1.9' : '2.3') + '" stroke-linecap="round"/>';
  }
  const dividers = [];
  let lastTurnLabelX = -Infinity;
  for (let i = 1; i < snaps.length; i++) {
    const prevTurn = snaps[i - 1].conversationTurn || 1;
    const currTurn = snaps[i].conversationTurn || 1;
    if (currTurn !== prevTurn) {
      const dx = (xOf(i - 1) + xOf(i)) / 2;
      const showLabel = dx - lastTurnLabelX >= 52 && dx <= W - padR - 36;
      if (showLabel) lastTurnLabelX = dx;
      dividers.push({ dx, currTurn, showLabel });
    }
  }
  dividers.forEach(d => {
    out += '<line x1="' + d.dx.toFixed(1) + '" y1="' + (padT - 10) + '" x2="' + d.dx.toFixed(1) + '" y2="' + (padT + plotH) + '" stroke="' + (dividers.length > 12 ? '#cbd5e1' : '#94a3b8') + '" stroke-width="' + (dividers.length > 12 ? '1' : '1.2') + '" stroke-dasharray="4 4"/>';
    if (d.showLabel) {
      out += '<text x="' + (d.dx + 4).toFixed(1) + '" y="' + (padT - 2) + '" text-anchor="start" fill="#78716c" font-size="9.5" font-weight="500">第 ' + d.currTurn + ' 轮</text>';
    }
  });
  const ax = xOf(activeIdx);
  out += '<line x1="' + ax + '" y1="' + (padT - 4) + '" x2="' + ax + '" y2="' + (padT + plotH) + '" stroke="#d6d3d1" stroke-dasharray="2 3"/>';
  const evictFlags = snaps.map((s, i) => (s.evictedRoundsCount || 0) > (i > 0 ? (snaps[i - 1].evictedRoundsCount || 0) : 0));
  const showAllPills = evictFlags.filter(Boolean).length <= 6;
  let lastPillX = -Infinity;
  const visibleTicks = new Set();
  if (snaps.length <= 12) {
    for (let i = 0; i < snaps.length; i++) visibleTicks.add(i);
  } else {
    const stride = Math.max(1, Math.round((snaps.length - 1) / 8));
    visibleTicks.add(0);
    for (let i = stride; i < snaps.length - 1; i += stride) {
      if (xOf(snaps.length - 1) - xOf(i) >= 54) visibleTicks.add(i);
    }
    visibleTicks.add(snaps.length - 1);
    for (const idx of [...visibleTicks]) {
      if (idx !== activeIdx && Math.abs(xOf(idx) - ax) < 52) visibleTicks.delete(idx);
    }
    visibleTicks.add(activeIdx);
  }
  const hitW = Math.max(8, plotW / Math.max(1, snaps.length));
  snaps.forEach((s, i) => {
    const [cx, cy] = deskPts[i];
    const didEvict = evictFlags[i];
    const isSel = i === activeIdx;
    const fill = didEvict ? '#d97706' : '#0f766e';
    const r = isSel ? 4.8 : (didEvict ? (dense ? 3.2 : 4.2) : (dense ? 2.1 : 3.2));
    let showPill = false;
    if (didEvict) {
      if (isSel) showPill = true;
      else if (showAllPills && cx - lastPillX >= 44) { showPill = true; lastPillX = cx; }
    }
    const tip = '第 ' + s.turn + ' 步' + (s.conversationTurn ? '（第 ' + s.conversationTurn + ' 轮）' : '') + ' · 桌面 ' + fmtK(s.deskTokens) + ' / 原始 ' + fmtK(s.rawTokens);
    out += '<g data-turn-idx="' + i + '" style="cursor:pointer"><title>' + tip + '</title>';
    out += '<rect x="' + (cx - hitW / 2).toFixed(1) + '" y="' + (padT - 4) + '" width="' + hitW.toFixed(1) + '" height="' + (plotH + padB) + '" fill="transparent"/>';
    if (isSel) out += '<circle cx="' + cx + '" cy="' + cy + '" r="9" fill="' + fill + '" fill-opacity="0.14"/>';
    out += '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="' + fill + '" stroke="#ffffff" stroke-width="' + (dense && !isSel ? '1.3' : '2') + '"/>';
    if (showPill) {
      out += '<rect x="' + (cx - 19) + '" y="' + Math.max(2, cy - 26) + '" width="38" height="17" rx="8.5" fill="#fef3c7" stroke="#fde68a" stroke-width="0.9"/>';
      out += '<text x="' + cx + '" y="' + Math.max(13.5, cy - 14.5) + '" text-anchor="middle" fill="#92400e" font-size="9.5" font-weight="600">收走</text>';
    }
    if (visibleTicks.has(i)) {
      const anchor = i === 0 ? 'start' : (i === snaps.length - 1 ? 'end' : 'middle');
      out += '<text x="' + cx + '" y="' + (H - 8) + '" text-anchor="' + anchor + '" fill="' + (isSel ? '#1c1917' : '#a8a29e') + '" font-size="10.5" font-weight="' + (isSel ? '600' : '400') + '">第 ' + s.turn + ' 步</text>';
    }
    out += '</g>';
  });
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  svg.innerHTML = out;
  svg.querySelectorAll('[data-turn-idx]').forEach(g => {
    g.addEventListener('click', () => {
      stopPlay();
      const idx = Number(g.getAttribute('data-turn-idx'));
      slider.value = String(idx);
      renderTurn(idx);
    });
  });
}

function renderDetailDrawer(snap) {
  const host = document.getElementById('detailDrawerHost');
  if (!snap || !activeSegKey) { host.innerHTML = ''; return; }
  const seg = COLORS.find(c => c.key === activeSegKey);
  if (!seg) { host.innerHTML = ''; return; }
  const detail = (DATA.stepDetails || {})[snap.turn];
  const items = (detail && detail.segments && detail.segments[activeSegKey]) ? detail.segments[activeSegKey] : [];
  const segTok = seg.sum(snap.breakdown || {});
  const bodyHtml = items.length
    ? items.map(it =>
        '<div class="detail-item">' +
        '<div class="detail-item-head"><span>' + escHtml(it.title) +
        (it.tag ? '<span class="detail-tag">' + escHtml(it.tag) + '</span>' : '') +
        (it.subtitle ? '<span class="detail-sub">' + escHtml(it.subtitle) + '</span>' : '') +
        '</span><span class="detail-sub">' + fmtK(it.tokens || 0) + ' Token</span></div>' +
        '<pre class="detail-pre">' + escHtml(it.content || '') + '</pre></div>'
      ).join('')
    : '<div class="card-sub">本步该分类下无具体内容。</div>';
  host.innerHTML = '<div class="detail-drawer">' +
    '<div class="detail-head">' +
      '<div class="detail-title"><i class="swatch" style="background:' + seg.color + '"></i>第 ' + snap.turn + ' 步 · ' + seg.name + '<span class="detail-sub">' + items.length + ' 条 · ' + fmtK(segTok) + ' Token</span></div>' +
      '<button type="button" class="detail-close" id="closeDetailBtn">收起</button>' +
    '</div>' + bodyHtml + '</div>';
  const closeBtn = document.getElementById('closeDetailBtn');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => { activeSegKey = null; renderTurn(Number(slider.value)); });
  }
}

const peakDeskTokens = Math.max(1000, ...(DATA.snapshots || []).map(s => s.deskTokens || 0));
const barScaleMax = Math.ceil((peakDeskTokens * 1.08) / 1000) * 1000;
let playTimer = null;
let playSpeed = 1;
const playBtn = document.getElementById('playBtn');
const prevBtn = document.getElementById('prevBtn');
const nextBtn = document.getElementById('nextBtn');
const speedBtn = document.getElementById('speedBtn');
const playMeta = document.getElementById('playMeta');

function stopPlay() {
  if (playTimer) { clearInterval(playTimer); playTimer = null; }
  if (playBtn) playBtn.textContent = '▶ 播放回放';
}
function startPlay() {
  const snaps = DATA.snapshots || [];
  if (snaps.length <= 1) return;
  activeSegKey = null;
  if (Number(slider.value) >= snaps.length - 1) slider.value = '0';
  renderTurn(Number(slider.value));
  if (playBtn) playBtn.textContent = '⏸ 暂停';
  if (playTimer) clearInterval(playTimer);
  playTimer = setInterval(() => {
    const cur = Number(slider.value);
    if (cur >= snaps.length - 1) { stopPlay(); return; }
    slider.value = String(cur + 1);
    renderTurn(cur + 1);
  }, Math.max(120, Math.round(650 / playSpeed)));
}

function renderTurn(idx) {
  const snaps = DATA.snapshots || [];
  const snap = snaps[idx];
  const bar = document.getElementById('deskBar');
  const scaleEl = document.getElementById('deskBarScale');
  const legend = document.getElementById('deskLegend');
  const title = document.getElementById('turnTitle');
  const meta = document.getElementById('turnMeta');
  drawCurve(idx);
  if (!snap) { title.textContent = '暂无快照'; bar.innerHTML = ''; scaleEl.innerHTML = ''; legend.innerHTML = ''; document.getElementById('detailDrawerHost').innerHTML = ''; return; }
  const prevEv = idx > 0 ? (snaps[idx - 1].evictedRoundsCount || 0) : 0;
  const didEvict = (snap.evictedRoundsCount || 0) > prevEv;
  title.innerHTML = '第 ' + snap.turn + ' 步内容构成' + (didEvict ? ' <span class="pill-amber">本步收走</span>' : '');
  const u = snap.usage;
  meta.textContent = '按实际长度比例展示 · 合计 ' + fmtK(snap.deskTokens) + ' / 峰值 ' + fmtK(peakDeskTokens) + (u ? ' · 缓存命中 ' + Math.round((u.cacheHitRate || 0) * 100) + '% · 实际 ' + fmtRmb(u.actualCostCny) + ' / 理论 ' + fmtRmb(u.baselineCostCny) : '');
  if (playMeta) playMeta.textContent = '第 ' + snap.turn + ' / ' + (snaps[snaps.length - 1]?.turn || snaps.length) + ' 步';
  const denom = Math.max(1, snap.deskTokens);
  bar.innerHTML = COLORS.map(c => {
    const v = c.sum(snap.breakdown || {});
    const dim = activeSegKey && activeSegKey !== c.key ? ' is-dim' : '';
    return v > 0 ? '<div class="seg' + dim + '" data-seg-key="' + c.key + '" title="' + c.name + '：' + fmtK(v) + ' Token（占当前 ' + Math.round((v / denom) * 100) + '%，点击查看详情）" style="width:' + Math.min(100, (v / barScaleMax) * 100).toFixed(2) + '%;background:' + c.color + '"></div>' : '';
  }).join('');
  scaleEl.innerHTML = '<span>0</span><span>' + fmtK(Math.round(barScaleMax * 0.25)) + '</span><span>' + fmtK(Math.round(barScaleMax * 0.5)) + '</span><span>' + fmtK(Math.round(barScaleMax * 0.75)) + '</span><span>标尺 ' + fmtK(barScaleMax) + '</span>';
  legend.innerHTML = COLORS.map(c => {
    const v = c.sum(snap.breakdown || {});
    const ratio = Math.round((v / denom) * 100);
    const active = activeSegKey === c.key ? ' is-active' : '';
    const empty = v <= 0 ? ' is-empty' : '';
    return '<button type="button" class="seg-btn' + active + empty + '" data-seg-key="' + c.key + '" data-has-val="' + (v > 0 ? '1' : '0') + '">' +
      '<i class="swatch" style="background:' + c.color + '"></i>' +
      c.name + ' ' + fmtK(v) + (v > 0 ? ' (' + ratio + '%)' : '') +
      (v > 0 ? ' <span style="font-size:10px;color:#78716c">' + (active ? '▴' : '▾') + '</span>' : '') +
    '</button>';
  }).join('');
  [...bar.querySelectorAll('[data-seg-key]'), ...legend.querySelectorAll('[data-seg-key]')].forEach(el => {
    el.addEventListener('click', () => {
      stopPlay();
      const k = el.getAttribute('data-seg-key');
      const hasVal = el.getAttribute('data-has-val') !== '0';
      if (!hasVal && activeSegKey !== k) return;
      activeSegKey = activeSegKey === k ? null : k;
      renderTurn(idx);
    });
  });
  renderDetailDrawer(snap);
}
const slider = document.getElementById('turnSlider');
slider.addEventListener('input', () => { stopPlay(); renderTurn(Number(slider.value)); });
if (playBtn) playBtn.addEventListener('click', () => { if (playTimer) stopPlay(); else startPlay(); });
if (prevBtn) prevBtn.addEventListener('click', () => { stopPlay(); const n = Math.max(0, Number(slider.value) - 1); slider.value = String(n); renderTurn(n); });
if (nextBtn) nextBtn.addEventListener('click', () => { stopPlay(); const n = Math.min(Math.max(0, (DATA.snapshots || []).length - 1), Number(slider.value) + 1); slider.value = String(n); renderTurn(n); });
if (speedBtn) speedBtn.addEventListener('click', () => {
  playSpeed = playSpeed === 1 ? 2 : (playSpeed === 2 ? 4 : 1);
  speedBtn.textContent = playSpeed + 'x';
  if (playTimer) startPlay();
});
renderTurn(Number(slider.value));

const evEl = document.getElementById('evictionsList');
const visibleEvs = (DATA.evictions || []).filter(ev => !ev.mergedInto);
evEl.innerHTML = visibleEvs.length ? visibleEvs.map(ev => {
  const pct = ev.originalTokens > 0 ? Math.round(((ev.originalTokens - ev.noteTokens) / ev.originalTokens) * 100) : 0;
  return '<div class="note-card"><div class="item-top"><span>' + escHtml(ev.title) + '</span><span class="pill-amber">第 ' + ev.fromRound + '–' + ev.toRound + ' 步 · 省 ' + pct + '%' + (ev.compacted ? ' · 已随兜底压缩' : '') + '</span></div>' +
  '<div class="body">' + escHtml(ev.note) + '</div>' +
  '<div class="foot"><span>' + fmtK(ev.originalTokens) + ' → ' + fmtK(ev.noteTokens) + ' Token</span><span>归档：' + escHtml(ev.archiveFiles.join('、')) + '</span></div></div>';
}).join('') : '<div class="card-sub">暂无已收走的步骤便条。</div>';

const pinEl = document.getElementById('pinsList');
pinEl.innerHTML = DATA.pins.length ? DATA.pins.map(p =>
  '<div class="pin-card"><div class="item-top"><span>' + escHtml(p.label) + '</span><span class="pill-rose">第 ' + p.round + ' 步' + (p.lines ? ' · L' + escHtml(p.lines) : '') + '</span></div>' +
  '<div class="quote">' + escHtml(p.content.slice(0, 420)) + (p.content.length > 420 ? '…' : '') + '</div>' +
  '<div class="foot"><span>' + fmtK(p.tokens) + ' Token</span><span>归档：' + escHtml(p.archiveFile) + '</span></div></div>'
).join('') : '<div class="card-sub">暂无固定内容。</div>';
</script>
</body>
</html>`
}
