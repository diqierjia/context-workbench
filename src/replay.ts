import type { SessionCostSummary, WorkbenchSessionState } from './types.js'
import { formatTokensK } from './tokens.js'

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatUsd(val: number): string {
  if (!Number.isFinite(val) || val === 0) return '$0.00'
  if (val < 0.001) return `$${val.toFixed(5)}`
  if (val < 0.1) return `$${val.toFixed(4)}`
  if (val < 10) return `$${val.toFixed(3)}`
  return `$${val.toFixed(2)}`
}

/**
 * 生成自包含单文件中文 HTML 会话回放页（v4 浅色纸感编辑风，直线折线 + 缓存与花费对比）。
 */
export function renderWorkbenchReplayHtml(
  state: WorkbenchSessionState,
  contextWindowTokens: number,
  costSummary?: SessionCostSummary,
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
  }).replace(/</g, '\\u003c')

  const latest = state.snapshots[state.snapshots.length - 1]
  const latestDesk = latest?.deskTokens ?? 0
  const latestRaw = latest?.rawTokens ?? 0
  const latestPct = latest ? Math.round((latest.breakdown.occupancyRatio || 0) * 100) : 0
  const savedRatio = latestRaw > 0 ? Math.round(((latestRaw - latestDesk) / latestRaw) * 100) : 0

  const overallHitPct = costSummary ? Math.round((costSummary.overallCacheHitRate || 0) * 100) : 0
  const actualCost = costSummary?.actualTotalCostUsd ?? 0
  const baselineCost = costSummary?.baselineTotalCostUsd ?? 0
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
  .scrubber { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
  .scrubber input[type=range] { flex: 1; accent-color: #0f766e; }
  .bar { display: flex; gap: 3px; height: 10px; border-radius: 99px; overflow: hidden; margin-bottom: 12px; background: #f5f4f0; }
  .seg { height: 100%; border-radius: 99px; min-width: 4px; transition: width 0.25s ease; }
  .legend { display: flex; flex-wrap: wrap; gap: 14px 18px; font-size: 12px; color: #57534e; }
  .dot { width: 8px; height: 8px; border-radius: 99px; display: inline-block; margin-right: 6px; vertical-align: middle; }
  .cols { display: grid; grid-template-columns: 1.15fr 0.85fr; gap: 20px; }
  @media (max-width: 820px) { .cols { grid-template-columns: 1fr; } }
  .note-card { background: #fffdf7; border: 1px solid #f0e8d5; border-radius: 12px; padding: 15px 17px; margin-bottom: 12px; }
  .note-card:last-child { margin-bottom: 0; }
  .pin-card { background: #fafaf9; border: 1px solid #eceae4; border-radius: 12px; padding: 15px 17px; margin-bottom: 12px; }
  .pin-card:last-child { margin-bottom: 0; }
  .item-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; font-size: 14px; font-weight: 600; color: #1c1917; }
  .pill-amber { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #fef3c7; color: #92400e; font-weight: 500; }
  .pill-rose { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #ffe4e6; color: #9f1239; font-weight: 500; }
  .body { font-size: 13px; color: #44403c; margin: 8px 0 10px; line-height: 1.65; white-space: pre-wrap; }
  .quote {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px; line-height: 1.6; color: #44403c;
    background: #ffffff; border: 1px solid #eceae4; border-radius: 8px;
    padding: 10px 12px; margin: 9px 0 10px; white-space: pre-wrap;
  }
  .foot { display: flex; justify-content: space-between; font-size: 11.5px; color: #a8a29e; flex-wrap: wrap; gap: 6px; }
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
      <div class="metric-k">最终上下文</div>
      <div class="metric-v">${formatTokensK(latestDesk)}${savedRatio > 0 ? `<span class="save-chip">省 ${savedRatio}%</span>` : ''}</div>
      <div class="metric-s">占窗口 ${latestPct}%</div>
    </div>
    <div>
      <div class="metric-k">原始累加体积</div>
      <div class="metric-v">${formatTokensK(latestRaw)}</div>
      <div class="metric-s">不整理时的长度</div>
    </div>
    <div>
      <div class="metric-k">累计收走 / 固定取回</div>
      <div class="metric-v">${state.stats.evictCount} 次</div>
      <div class="metric-s">释放 ${formatTokensK(state.stats.evictTokensSaved)} · ${state.pins.length} 固定 · ${state.stats.retrieveCount} 取回</div>
    </div>
    <div>
      <div class="metric-k">缓存命中率</div>
      <div class="metric-v">${overallHitPct}%</div>
      <div class="metric-s">${costSummary && costSummary.totalPromptTokens > 0 ? `命中 ${formatTokensK(costSummary.totalCacheReadTokens)} / ${formatTokensK(costSummary.totalPromptTokens)}` : '暂无输入统计'}</div>
    </div>
    <div>
      <div class="metric-k">实际累计花费</div>
      <div class="metric-v">${formatUsd(actualCost)}</div>
      <div class="metric-s">${escapeHtml(costSummary?.pricingLabel || '估算')}</div>
    </div>
    <div>
      <div class="metric-k">不用工作台理论花费</div>
      <div class="metric-v">${formatUsd(baselineCost)}${costDiffPct > 0 ? `<span class="${costDiff >= 0 ? 'save-chip' : 'warn-chip'}">${costDiff >= 0 ? `实省 ${costDiffPct}%` : `多花 ${costDiffPct}%`}</span>` : ''}</div>
      <div class="metric-s">按纯累加保前缀缓存推算</div>
    </div>
  </div>
  ${costSummary ? `<div class="cost-note">计费口径（${costSummary.model ? `${escapeHtml(costSummary.model)} · ` : ''}${escapeHtml(costSummary.pricingLabel)}）：输入 $${costSummary.inputPerMillion} / 缓存读 $${costSummary.cacheReadPerMillion} / 输出 $${costSummary.outputPerMillion}（每百万 Token）· ${costSummary.apiMeasuredSteps}/${costSummary.totalSteps} 步来自真实 API 用量。</div>` : ''}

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
    <div class="scrubber">
      <input id="turnSlider" type="range" min="0" max="${Math.max(0, state.snapshots.length - 1)}" value="${Math.max(0, state.snapshots.length - 1)}" />
    </div>
    <div class="bar" id="deskBar"></div>
    <div class="legend" id="deskLegend"></div>
  </div>

  <div class="cols">
    <div class="card" style="margin-bottom:0">
      <div class="card-head"><h2>留存便条 (${state.evictions.length})</h2><span class="card-sub">原文已归档，随时可取回</span></div>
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
  ['systemTokens', '系统提示', '#6366f1'],
  ['pinTokens', '常驻固定', '#e11d48'],
  ['activeTurnTokens', '指令回复', '#2563eb'],
  ['toolResultTokens', '工具结果', '#d97706'],
  ['noteTokens', '语义便条', '#0d9488'],
  ['retrievedTokens', '取回原文', '#0284c7'],
  ['usageLineTokens', '用量行', '#a8a29e'],
];
function fmtK(n) { return n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'K' : String(n); }
function fmtUsd(n) {
  const v = Number(n || 0);
  if (v === 0) return '$0.00';
  if (v < 0.001) return '$' + v.toFixed(5);
  if (v < 0.1) return '$' + v.toFixed(4);
  if (v < 10) return '$' + v.toFixed(3);
  return '$' + v.toFixed(2);
}
function polylinePath(pts) {
  if (!pts.length) return '';
  return pts.map((p, i) => (i === 0 ? 'M ' : 'L ') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
}

function drawCurve(activeIdx) {
  const svg = document.getElementById('curveSvg');
  const snaps = DATA.snapshots || [];
  if (!snaps.length) { svg.innerHTML = ''; return; }
  const W = 900, H = 205, padL = 44, padR = 24, padT = 28, padB = 28;
  const plotW = W - padL - padR, plotH = H - padT - padB;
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
    out += '<path d="' + deskD + '" fill="none" stroke="#0f766e" stroke-width="2.3" stroke-linecap="round"/>';
  }
  for (let i = 1; i < snaps.length; i++) {
    const prevTurn = snaps[i - 1].conversationTurn || 1;
    const currTurn = snaps[i].conversationTurn || 1;
    if (currTurn !== prevTurn) {
      const dx = (xOf(i - 1) + xOf(i)) / 2;
      out += '<line x1="' + dx.toFixed(1) + '" y1="' + (padT - 10) + '" x2="' + dx.toFixed(1) + '" y2="' + (padT + plotH) + '" stroke="#94a3b8" stroke-width="1.2" stroke-dasharray="4 4"/>';
      out += '<text x="' + (dx + 4).toFixed(1) + '" y="' + (padT - 1) + '" text-anchor="start" fill="#78716c" font-size="9.5" font-weight="500">第 ' + currTurn + ' 轮</text>';
    }
  }
  const ax = xOf(activeIdx);
  out += '<line x1="' + ax + '" y1="' + (padT - 4) + '" x2="' + ax + '" y2="' + (padT + plotH) + '" stroke="#d6d3d1" stroke-dasharray="2 3"/>';
  snaps.forEach((s, i) => {
    const [cx, cy] = deskPts[i];
    const prevEv = i > 0 ? (snaps[i - 1].evictedRoundsCount || 0) : 0;
    const didEvict = (s.evictedRoundsCount || 0) > prevEv;
    const isSel = i === activeIdx;
    const fill = didEvict ? '#d97706' : '#0f766e';
    out += '<g data-turn-idx="' + i + '" style="cursor:pointer">';
    if (isSel) out += '<circle cx="' + cx + '" cy="' + cy + '" r="9" fill="' + fill + '" fill-opacity="0.14"/>';
    out += '<circle cx="' + cx + '" cy="' + cy + '" r="' + (isSel ? 4.8 : (didEvict ? 4.4 : 3.2)) + '" fill="' + fill + '" stroke="#ffffff" stroke-width="2"/>';
    if (didEvict) {
      out += '<rect x="' + (cx - 19) + '" y="' + Math.max(2, cy - 26) + '" width="38" height="17" rx="8.5" fill="#fef3c7" stroke="#fde68a" stroke-width="0.9"/>';
      out += '<text x="' + cx + '" y="' + Math.max(13.5, cy - 14.5) + '" text-anchor="middle" fill="#92400e" font-size="9.5" font-weight="600">收走</text>';
    }
    out += '<text x="' + cx + '" y="' + (H - 7) + '" text-anchor="middle" fill="' + (isSel ? '#1c1917' : '#a8a29e') + '" font-size="10.5" font-weight="' + (isSel ? '600' : '400') + '">第 ' + s.turn + ' 步</text>';
    out += '</g>';
  });
  svg.innerHTML = out;
  svg.querySelectorAll('[data-turn-idx]').forEach(g => {
    g.addEventListener('click', () => {
      const idx = Number(g.getAttribute('data-turn-idx'));
      slider.value = String(idx);
      renderTurn(idx);
    });
  });
}

function renderTurn(idx) {
  const snap = DATA.snapshots[idx];
  const bar = document.getElementById('deskBar');
  const legend = document.getElementById('deskLegend');
  const title = document.getElementById('turnTitle');
  const meta = document.getElementById('turnMeta');
  drawCurve(idx);
  if (!snap) { title.textContent = '暂无快照'; bar.innerHTML = ''; legend.innerHTML = ''; return; }
  const pct = Math.round((snap.breakdown.occupancyRatio || 0) * 100);
  title.textContent = '第 ' + snap.turn + ' 步内容构成';
  const u = snap.usage;
  meta.textContent = '合计 ' + fmtK(snap.deskTokens) + ' Token (' + pct + '%)' + (u ? ' · 缓存命中 ' + Math.round((u.cacheHitRate || 0) * 100) + '% · 实际 ' + fmtUsd(u.actualCostUsd) + ' / 理论 ' + fmtUsd(u.baselineCostUsd) : '') + ' · 拖动滑块或点击折线节点切换';
  const denom = Math.max(1, snap.deskTokens);
  bar.innerHTML = COLORS.map(([k, name, color]) => {
    const v = snap.breakdown[k] || 0;
    return v > 0 ? '<div class="seg" title="' + name + '：' + fmtK(v) + '" style="width:' + (v / denom * 100).toFixed(2) + '%;background:' + color + '"></div>' : '';
  }).join('');
  legend.innerHTML = COLORS.map(([k, name, color]) => {
    const v = snap.breakdown[k] || 0;
    const ratio = Math.round((v / denom) * 100);
    return '<span><i class="dot" style="background:' + color + '"></i>' + name + ' ' + fmtK(v) + (v > 0 ? ' (' + ratio + '%)' : '') + '</span>';
  }).join('');
}
const slider = document.getElementById('turnSlider');
slider.addEventListener('input', () => renderTurn(Number(slider.value)));
renderTurn(Number(slider.value));

const evEl = document.getElementById('evictionsList');
evEl.innerHTML = DATA.evictions.length ? DATA.evictions.map(ev => {
  const pct = ev.originalTokens > 0 ? Math.round(((ev.originalTokens - ev.noteTokens) / ev.originalTokens) * 100) : 0;
  return '<div class="note-card"><div class="item-top"><span>' + ev.title + '</span><span class="pill-amber">第 ' + ev.fromRound + '–' + ev.toRound + ' 步 · 省 ' + pct + '%' + (ev.compacted ? ' · 已随兜底压缩' : '') + '</span></div>' +
  '<div class="body">' + ev.note.replace(/</g, '&lt;') + '</div>' +
  '<div class="foot"><span>' + fmtK(ev.originalTokens) + ' → ' + fmtK(ev.noteTokens) + ' Token</span><span>归档：' + ev.archiveFiles.join('、') + '</span></div></div>';
}).join('') : '<div class="card-sub">暂无已收走的步骤便条。</div>';

const pinEl = document.getElementById('pinsList');
pinEl.innerHTML = DATA.pins.length ? DATA.pins.map(p =>
  '<div class="pin-card"><div class="item-top"><span>' + p.label + '</span><span class="pill-rose">第 ' + p.round + ' 步' + (p.lines ? ' · L' + p.lines : '') + '</span></div>' +
  '<div class="quote">' + p.content.slice(0, 420).replace(/</g, '&lt;') + (p.content.length > 420 ? '…' : '') + '</div>' +
  '<div class="foot"><span>' + fmtK(p.tokens) + ' Token</span><span>归档：' + p.archiveFile + '</span></div></div>'
).join('') : '<div class="card-sub">暂无固定内容。</div>';
</script>
</body>
</html>`
}
