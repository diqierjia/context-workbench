// 上下文工作台（Context Workbench）信息视图 v4 — 浅色纸感编辑风（DeepSeek Harness Web / Desktop UI）
window.__ModuleLoader__.load({
  id: 'context-workbench-dsh',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement

    const API_BASE = '/api/context-workbench'
    const STYLE_ID = 'cw-dsh-styles-v4'

    const SEGMENTS = [
      { key: 'systemTokens', label: '系统提示', color: '#6366f1' },
      { key: 'pinTokens', label: '常驻固定', color: '#e11d48' },
      { key: 'activeTurnTokens', label: '指令回复', color: '#2563eb' },
      { key: 'toolResultTokens', label: '工具结果', color: '#d97706' },
      { key: 'noteTokens', label: '语义便条', color: '#0d9488' },
      { key: 'retrievedTokens', label: '取回原文', color: '#0284c7' },
      { key: 'usageLineTokens', label: '用量行', color: '#a8a29e' },
    ]

    function fmtK(n) {
      const val = Number(n || 0)
      if (val >= 1000) return (val / 1000).toFixed(val >= 10000 ? 0 : 1) + 'K'
      return String(val)
    }

    function fmtUsd(n) {
      const val = Number(n || 0)
      if (val === 0) return '$0.00'
      if (val < 0.001) return '$' + val.toFixed(5)
      if (val < 0.1) return '$' + val.toFixed(4)
      if (val < 10) return '$' + val.toFixed(3)
      return '$' + val.toFixed(2)
    }

    function polylinePath(points) {
      if (points.length === 0) return ''
      return points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`)
        .join(' ')
    }

    function ensureStyles() {
      if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = `
        .cw-page {
          min-height: 100%;
          padding: 32px 36px 52px;
          background: #faf9f6;
          color: #1c1917;
          font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Helvetica Neue", sans-serif;
          -webkit-font-smoothing: antialiased;
          line-height: 1.6;
        }
        .cw-wrap { max-width: 980px; margin: 0 auto; }
        .cw-header {
          display: flex; justify-content: space-between; align-items: flex-end;
          gap: 16px; padding-bottom: 22px; margin-bottom: 24px;
          border-bottom: 1px solid #e7e5e0; flex-wrap: wrap;
        }
        .cw-eyebrow { font-size: 11.5px; letter-spacing: 0.06em; color: #78716c; margin-bottom: 4px; }
        .cw-title { margin: 0; font-size: 24px; font-weight: 600; letter-spacing: -0.025em; color: #1c1917; }
        .cw-actions { display: flex; gap: 8px; align-items: center; }
        .cw-btn {
          border: 1px solid #e2dfd9; background: #ffffff; color: #44403c;
          border-radius: 999px; padding: 6px 14px; font-size: 12.5px; font-weight: 500;
          cursor: pointer; text-decoration: none; transition: all 0.15s ease;
        }
        .cw-btn:hover { border-color: #c7c2b8; color: #1c1917; background: #f5f4f0; }
        .cw-btn-dark { background: #1c1917; color: #faf9f6; border-color: #1c1917; }
        .cw-btn-dark:hover { background: #292524; color: #ffffff; }
        .cw-metrics {
          display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px 22px;
          margin-bottom: 14px;
        }
        @media (max-width: 760px) { .cw-metrics { grid-template-columns: repeat(2, 1fr); } }
        .cw-metric { padding: 4px 0; }
        .cw-metric-k { font-size: 12px; color: #78716c; }
        .cw-metric-v {
          font-size: 26px; font-weight: 600; letter-spacing: -0.03em; color: #1c1917;
          margin-top: 2px; line-height: 1.2; font-variant-numeric: tabular-nums;
        }
        .cw-metric-s { font-size: 12px; color: #78716c; margin-top: 3px; }
        .cw-save-chip {
          display: inline-block; margin-left: 6px; padding: 1px 8px; border-radius: 999px;
          font-size: 11.5px; font-weight: 500; background: #ecfdf5; color: #047857;
          vertical-align: 3px;
        }
        .cw-warn-chip {
          display: inline-block; margin-left: 6px; padding: 1px 8px; border-radius: 999px;
          font-size: 11.5px; font-weight: 500; background: #fef3c7; color: #92400e;
          vertical-align: 3px;
        }
        .cw-cost-note {
          font-size: 11.5px; color: #a8a29e; margin-bottom: 20px; line-height: 1.5;
        }
        .cw-card {
          background: #ffffff;
          border: 1px solid #eceae4;
          border-radius: 16px;
          padding: 22px 26px;
          margin-bottom: 20px;
          box-shadow: 0 1px 2px rgba(28,25,23,0.03);
        }
        .cw-card-head {
          display: flex; justify-content: space-between; align-items: baseline;
          gap: 12px; margin-bottom: 16px; flex-wrap: wrap;
        }
        .cw-card-title { margin: 0; font-size: 15px; font-weight: 600; color: #1c1917; }
        .cw-card-sub { font-size: 12px; color: #78716c; }
        .cw-curve-svg { width: 100%; height: auto; display: block; }
        .cw-divider { height: 1px; background: #f2f0eb; margin: 18px 0 16px; }
        .cw-bar {
          display: flex; gap: 3px; height: 10px; border-radius: 99px;
          overflow: hidden; margin-bottom: 12px; background: #f5f4f0;
        }
        .cw-seg { height: 100%; border-radius: 99px; min-width: 4px; transition: width 0.25s ease; }
        .cw-legend { display: flex; flex-wrap: wrap; gap: 14px 18px; font-size: 12px; color: #57534e; }
        .cw-dot { width: 8px; height: 8px; border-radius: 99px; display: inline-block; margin-right: 6px; vertical-align: middle; }
        .cw-cols { display: grid; grid-template-columns: 1.15fr 0.85fr; gap: 20px; margin-bottom: 20px; }
        @media (max-width: 820px) { .cw-cols { grid-template-columns: 1fr; } }
        .cw-note-card {
          background: #fffdf7; border: 1px solid #f0e8d5;
          border-radius: 12px; padding: 15px 17px; margin-bottom: 12px;
        }
        .cw-note-card:last-child { margin-bottom: 0; }
        .cw-pin-card {
          background: #fafaf9; border: 1px solid #eceae4;
          border-radius: 12px; padding: 15px 17px; margin-bottom: 12px;
        }
        .cw-pin-card:last-child { margin-bottom: 0; }
        .cw-item-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
        .cw-item-name { font-size: 14px; font-weight: 600; color: #1c1917; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .cw-pill-amber { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #fef3c7; color: #92400e; font-weight: 500; }
        .cw-pill-rose { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #ffe4e6; color: #9f1239; font-weight: 500; }
        .cw-link-btn {
          border: none; background: transparent; color: #78716c; font-size: 12px;
          cursor: pointer; padding: 3px 6px; border-radius: 6px; transition: all 0.15s ease;
        }
        .cw-link-btn:hover { background: rgba(28,25,23,0.06); color: #1c1917; }
        .cw-body { font-size: 13px; color: #44403c; margin: 8px 0 10px; line-height: 1.65; white-space: pre-wrap; }
        .cw-quote {
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: 11.5px; line-height: 1.6; color: #44403c;
          background: #ffffff; border: 1px solid #eceae4; border-radius: 8px;
          padding: 10px 12px; margin: 9px 0 10px; white-space: pre-wrap;
        }
        .cw-foot { display: flex; justify-content: space-between; font-size: 11.5px; color: #a8a29e; flex-wrap: wrap; gap: 6px; }
        .cw-row {
          display: flex; justify-content: space-between; align-items: center; gap: 12px;
          padding: 11px 0; border-bottom: 1px solid #f2f0eb;
        }
        .cw-row:last-child { border-bottom: none; padding-bottom: 0; }
        .cw-row-main { min-width: 0; }
        .cw-row-title { font-size: 13.5px; font-weight: 500; color: #1c1917; }
        .cw-row-preview { font-size: 12px; color: #78716c; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 680px; margin-top: 2px; }
      `
      document.head.appendChild(style)
    }

    function ContextCurve(props) {
      const { snapshots, selectedIdx, onSelect } = props
      if (!snapshots || snapshots.length === 0) {
        return h('div', { className: 'cw-card-sub', style: { padding: '24px 0', textAlign: 'center' } }, '发起对话后，这里将展示上下文长度随步骤的变化趋势。')
      }

      const W = 900
      const H = 205
      const padL = 44
      const padR = 24
      const padT = 28
      const padB = 28
      const plotW = W - padL - padR
      const plotH = H - padT - padB

      const maxVal = Math.max(1000, ...snapshots.map(s => Math.max(s.deskTokens || 0, s.rawTokens || 0)))
      const yMax = Math.ceil((maxVal * 1.2) / 500) * 500
      const xOf = (i) => snapshots.length === 1 ? padL + plotW / 2 : padL + (i / (snapshots.length - 1)) * plotW
      const yOf = (v) => padT + plotH - (Math.min(v, yMax) / yMax) * plotH

      const deskCoords = snapshots.map((s, i) => [xOf(i), yOf(s.deskTokens || 0)])
      const rawCoords = snapshots.map((s, i) => [xOf(i), yOf(s.rawTokens || 0)])
      const deskPath = polylinePath(deskCoords)
      const rawPath = polylinePath(rawCoords)
      const areaPath = snapshots.length > 1
        ? `${deskPath} L ${deskCoords[deskCoords.length - 1][0].toFixed(1)} ${(padT + plotH).toFixed(1)} L ${deskCoords[0][0].toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
        : ''
      const savedRibbon = snapshots.length > 1
        ? `M ${rawCoords.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L ')} L ${[...deskCoords].reverse().map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L ')} Z`
        : ''

      const turnDividers = []
      for (let i = 1; i < snapshots.length; i++) {
        const prevTurn = snapshots[i - 1].conversationTurn || 1
        const currTurn = snapshots[i].conversationTurn || 1
        if (currTurn !== prevTurn) {
          turnDividers.push({
            x: (xOf(i - 1) + xOf(i)) / 2,
            turn: currTurn,
          })
        }
      }

      const activeIdx = Math.min(Math.max(0, selectedIdx), snapshots.length - 1)
      const activeX = xOf(activeIdx)

      return h('svg', { className: 'cw-curve-svg', viewBox: `0 0 ${W} ${H}` },
        h('defs', null,
          h('linearGradient', { id: 'cwPaperFill', x1: '0', y1: '0', x2: '0', y2: '1' },
            h('stop', { offset: '0%', stopColor: '#0f766e', stopOpacity: '0.13' }),
            h('stop', { offset: '100%', stopColor: '#0f766e', stopOpacity: '0.01' }),
          ),
        ),
        [0, 0.33, 0.66, 1].map((r, idx) => {
          const val = Math.round(yMax * r)
          const y = yOf(val)
          return h('g', { key: `g-${idx}` },
            h('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: r === 0 ? '#e7e5e0' : '#f2f0eb', strokeDasharray: r === 0 ? '' : '3 4' }),
            h('text', { x: padL - 10, y: y + 3.5, textAnchor: 'end', fill: '#a8a29e', fontSize: '10.5' }, fmtK(val)),
          )
        }),
        savedRibbon ? h('path', { d: savedRibbon, fill: 'rgba(214,211,209,0.22)' }) : null,
        snapshots.length > 1 ? h('path', { d: rawPath, fill: 'none', stroke: '#a8a29e', strokeWidth: '1.5', strokeDasharray: '4 4' }) : null,
        areaPath ? h('path', { d: areaPath, fill: 'url(#cwPaperFill)' }) : null,
        snapshots.length > 1 ? h('path', { d: deskPath, fill: 'none', stroke: '#0f766e', strokeWidth: '2.3', strokeLinecap: 'round' }) : null,
        turnDividers.map((div, idx) =>
          h('g', { key: `td-${idx}` },
            h('line', {
              x1: div.x,
              y1: padT - 10,
              x2: div.x,
              y2: padT + plotH,
              stroke: '#94a3b8',
              strokeWidth: '1.2',
              strokeDasharray: '4 4',
            }),
            h('text', {
              x: div.x + 4,
              y: padT - 1,
              textAnchor: 'start',
              fill: '#78716c',
              fontSize: '9.5',
              fontWeight: '500',
            }, `第 ${div.turn} 轮`),
          ),
        ),
        h('line', { x1: activeX, y1: padT - 4, x2: activeX, y2: padT + plotH, stroke: '#d6d3d1', strokeDasharray: '2 3' }),
        snapshots.map((s, i) => {
          const [cx, cy] = deskCoords[i]
          const prevEv = i > 0 ? (snapshots[i - 1].evictedRoundsCount || 0) : 0
          const didEvict = (s.evictedRoundsCount || 0) > prevEv
          const isSel = i === activeIdx
          const color = didEvict ? '#d97706' : '#0f766e'
          return h('g', { key: `n-${i}`, style: { cursor: 'pointer' }, onClick: () => onSelect(i) },
            isSel ? h('circle', { cx, cy, r: 9, fill: color, fillOpacity: '0.14' }) : null,
            h('circle', { cx, cy, r: isSel ? 4.8 : (didEvict ? 4.4 : 3.2), fill: color, stroke: '#ffffff', strokeWidth: '2' }),
            didEvict ? h('g', null,
              h('rect', { x: cx - 19, y: Math.max(2, cy - 26), width: 38, height: 17, rx: 8.5, fill: '#fef3c7', stroke: '#fde68a', strokeWidth: 0.9 }),
              h('text', { x: cx, y: Math.max(13.5, cy - 14.5), textAnchor: 'middle', fill: '#92400e', fontSize: '9.5', fontWeight: '600' }, '收走'),
            ) : null,
            h('text', { x: cx, y: H - 7, textAnchor: 'middle', fill: isSel ? '#1c1917' : '#a8a29e', fontSize: '10.5', fontWeight: isSel ? '600' : '400' }, `第 ${s.turn} 步`),
          )
        }),
      )
    }

    function WorkbenchPanel(props) {
      const propSessionId = props?.sessionId || props?.session?.id || props?.conversationId || null
      const [resolvedSessionId, setResolvedSessionId] = React.useState(propSessionId || 'default')
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [selectedTurnIdx, setSelectedTurnIdx] = React.useState(null)

      React.useEffect(() => {
        if (propSessionId) {
          setResolvedSessionId(propSessionId)
          return
        }
        let cancelled = false
        fetch(`${API_BASE}/sessions`)
          .then(r => r.json())
          .then(j => {
            if (!cancelled && j?.ok && j.activeSessionId) {
              setResolvedSessionId(j.activeSessionId)
            }
          })
          .catch(() => {})
        return () => { cancelled = true }
      }, [propSessionId])

      const sessionId = propSessionId || resolvedSessionId || 'default'

      const load = React.useCallback(async () => {
        try {
          const resp = await fetch(`${API_BASE}/session/${encodeURIComponent(sessionId)}`)
          const json = await resp.json()
          if (!json.ok) throw new Error(json.error || '加载失败')
          setData(json)
          setError(null)
        } catch (err) {
          setError(String(err?.message || err))
        }
      }, [sessionId])

      React.useEffect(() => {
        ensureStyles()
        load()
        const timer = setInterval(load, 4000)
        return () => clearInterval(timer)
      }, [load])

      const postAction = async (path, payload) => {
        setBusy(true)
        try {
          await fetch(`${API_BASE}/session/${encodeURIComponent(sessionId)}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
          await load()
        } finally {
          setBusy(false)
        }
      }

      if (error) return h('div', { className: 'cw-page' }, `加载失败：${error}`)
      if (!data) return h('div', { className: 'cw-page' }, '正在加载上下文信息…')

      const state = data.state
      const costSummary = data.costSummary || null
      const snaps = state.snapshots || []
      const activeIdx = selectedTurnIdx == null ? Math.max(0, snaps.length - 1) : Math.min(selectedTurnIdx, Math.max(0, snaps.length - 1))
      const activeSnap = snaps[activeIdx]
      const activeUsage = activeSnap?.usage || null
      const breakdown = activeSnap?.breakdown
      const deskTokens = activeSnap?.deskTokens || 0
      const rawTokens = activeSnap?.rawTokens || 0
      const pct = Math.round(((breakdown?.occupancyRatio || 0) * 100))
      const savedRatio = rawTokens > 0 ? Math.round(((rawTokens - deskTokens) / rawTokens) * 100) : 0
      const replayUrl = `${API_BASE}/session/${encodeURIComponent(sessionId)}/replay.html`

      const overallHitPct = costSummary ? Math.round((costSummary.overallCacheHitRate || 0) * 100) : 0
      const stepHitPct = activeUsage ? Math.round((activeUsage.cacheHitRate || 0) * 100) : null
      const actualCost = costSummary?.actualTotalCostUsd || 0
      const baselineCost = costSummary?.baselineTotalCostUsd || 0
      const costDiff = baselineCost - actualCost
      const costDiffPct = baselineCost > 0 ? Math.round((Math.abs(costDiff) / baselineCost) * 100) : 0

      return h('div', { className: 'cw-page', 'data-context-workbench': 'true' },
        h('div', { className: 'cw-wrap' },
          h('div', { className: 'cw-header' },
            h('div', null,
              h('div', { className: 'cw-eyebrow' }, `会话上下文记录 · 窗口预算 ${fmtK(data.contextWindowTokens)}`),
              h('h2', { className: 'cw-title' }, '上下文工作台'),
            ),
            h('div', { className: 'cw-actions' },
              h('button', { className: 'cw-btn', disabled: busy, onClick: load }, '刷新'),
              h('a', { className: 'cw-btn cw-btn-dark', href: replayUrl, target: '_blank', rel: 'noreferrer' }, '导出回放页'),
            ),
          ),

          h('div', { className: 'cw-metrics' },
            h('div', { className: 'cw-metric' },
              h('div', { className: 'cw-metric-k' }, activeSnap ? `第 ${activeSnap.turn} 步上下文` : '当前上下文'),
              h('div', { className: 'cw-metric-v' },
                fmtK(deskTokens),
                savedRatio > 0 ? h('span', { className: 'cw-save-chip' }, `省 ${savedRatio}%`) : null,
              ),
              h('div', { className: 'cw-metric-s' }, `占窗口 ${pct}%`),
            ),
            h('div', { className: 'cw-metric' },
              h('div', { className: 'cw-metric-k' }, '原始累加体积'),
              h('div', { className: 'cw-metric-v' }, fmtK(rawTokens)),
              h('div', { className: 'cw-metric-s' }, '不整理时的长度'),
            ),
            h('div', { className: 'cw-metric' },
              h('div', { className: 'cw-metric-k' }, '累计收走 / 固定取回'),
              h('div', { className: 'cw-metric-v' }, `${state.stats.evictCount} 次`),
              h('div', { className: 'cw-metric-s' }, `释放 ${fmtK(state.stats.evictTokensSaved)} · ${state.pins.length} 固定 · ${state.stats.retrieveCount} 取回`),
            ),
            h('div', { className: 'cw-metric' },
              h('div', { className: 'cw-metric-k' }, '缓存命中率'),
              h('div', { className: 'cw-metric-v' }, `${overallHitPct}%`),
              h('div', { className: 'cw-metric-s' },
                costSummary && costSummary.totalPromptTokens > 0
                  ? `命中 ${fmtK(costSummary.totalCacheReadTokens)} / ${fmtK(costSummary.totalPromptTokens)}${stepHitPct !== null ? ` · 本步 ${stepHitPct}%` : ''}`
                  : '暂无输入统计',
              ),
            ),
            h('div', { className: 'cw-metric' },
              h('div', { className: 'cw-metric-k' }, '实际累计花费'),
              h('div', { className: 'cw-metric-v' }, fmtUsd(actualCost)),
              h('div', { className: 'cw-metric-s' },
                activeUsage
                  ? `本步 ${fmtUsd(activeUsage.actualCostUsd)} · ${costSummary?.pricingLabel || '估算'}`
                  : (costSummary?.pricingLabel || '估算'),
              ),
            ),
            h('div', { className: 'cw-metric' },
              h('div', { className: 'cw-metric-k' }, '不用工作台理论花费'),
              h('div', { className: 'cw-metric-v' },
                fmtUsd(baselineCost),
                costDiffPct > 0
                  ? h('span', { className: costDiff >= 0 ? 'cw-save-chip' : 'cw-warn-chip' },
                      costDiff >= 0 ? `实省 ${costDiffPct}%` : `多花 ${costDiffPct}%`,
                    )
                  : null,
              ),
              h('div', { className: 'cw-metric-s' },
                activeUsage
                  ? `本步理论 ${fmtUsd(activeUsage.baselineCostUsd)} · 纯累加保前缀缓存`
                  : '按纯累加保前缀缓存推算',
              ),
            ),
          ),

          costSummary
            ? h('div', { className: 'cw-cost-note' },
                `计费口径（${costSummary.model ? `${costSummary.model} · ` : ''}${costSummary.pricingLabel}）：输入 $${costSummary.inputPerMillion} / 缓存读 $${costSummary.cacheReadPerMillion} / 输出 $${costSummary.outputPerMillion}（每百万 Token）· ${costSummary.apiMeasuredSteps}/${costSummary.totalSteps} 步来自真实 API 用量；理论花费按“不收走、连续步骤全量命中前缀缓存、空闲超 TTL 重算”推算。`,
              )
            : null,

          h('div', { className: 'cw-card' },
            h('div', { className: 'cw-card-head' },
              h('h3', { className: 'cw-card-title' }, '上下文长度变化'),
              h('div', { className: 'cw-legend' },
                h('span', null, h('i', { className: 'cw-dot', style: { background: '#0f766e' } }), '实际上下文长度'),
                h('span', null, h('i', { className: 'cw-dot', style: { background: '#a8a29e' } }), '原始累加对照（虚线）'),
                h('span', null, h('i', { className: 'cw-dot', style: { background: '#d97706' } }), '收走节点'),
                h('span', null, h('i', { className: 'cw-dot', style: { background: '#94a3b8' } }), '轮次分割（竖虚线）'),
              ),
            ),
            h(ContextCurve, {
              snapshots: snaps,
              selectedIdx: activeIdx,
              onSelect: (idx) => setSelectedTurnIdx(idx),
            }),
            h('div', { className: 'cw-divider' }),
            h('div', { className: 'cw-card-head', style: { marginBottom: '10px' } },
              h('span', { className: 'cw-card-title', style: { fontSize: '13.5px' } }, activeSnap ? `第 ${activeSnap.turn} 步内容构成` : '内容构成'),
              h('span', { className: 'cw-card-sub' },
                `点击折线节点切换步骤 · 合计 ${fmtK(deskTokens)} Token${activeUsage ? ` · 缓存命中 ${Math.round((activeUsage.cacheHitRate || 0) * 100)}% · 实际 ${fmtUsd(activeUsage.actualCostUsd)} / 理论 ${fmtUsd(activeUsage.baselineCostUsd)}` : ''}`,
              ),
            ),
            h('div', { className: 'cw-bar' },
              breakdown && deskTokens > 0
                ? SEGMENTS.map(seg => {
                    const val = breakdown[seg.key] || 0
                    if (val <= 0) return null
                    return h('div', {
                      key: seg.key,
                      className: 'cw-seg',
                      title: `${seg.label}：${fmtK(val)} Token`,
                      style: { width: `${(val / deskTokens) * 100}%`, background: seg.color },
                    })
                  })
                : null,
            ),
            h('div', { className: 'cw-legend' },
              SEGMENTS.map(seg => {
                const val = breakdown ? (breakdown[seg.key] || 0) : 0
                const ratio = deskTokens > 0 ? Math.round((val / deskTokens) * 100) : 0
                return h('span', { key: seg.key },
                  h('i', { className: 'cw-dot', style: { background: seg.color } }),
                  `${seg.label} ${fmtK(val)}${val > 0 ? ` (${ratio}%)` : ''}`,
                )
              }),
            ),
          ),

          h('div', { className: 'cw-cols' },
            h('div', { className: 'cw-card', style: { marginBottom: 0 } },
              h('div', { className: 'cw-card-head' },
                h('h3', { className: 'cw-card-title' }, `留存便条 (${state.evictions.length})`),
                h('span', { className: 'cw-card-sub' }, '原文已归档，随时可取回'),
              ),
              state.evictions.length === 0
                ? h('div', { className: 'cw-card-sub' }, '暂无已收走的步骤便条。')
                : state.evictions.map(ev => {
                    const pctSaved = ev.originalTokens > 0 ? Math.round(((ev.originalTokens - ev.noteTokens) / ev.originalTokens) * 100) : 0
                    return h('div', { key: ev.id, className: 'cw-note-card' },
                      h('div', { className: 'cw-item-top' },
                        h('div', { className: 'cw-item-name' },
                          h('span', null, ev.title),
                          h('span', { className: 'cw-pill-amber' }, `第 ${ev.fromRound}–${ev.toRound} 步 · 省 ${pctSaved}%${ev.compacted ? ' · 已随兜底压缩' : ''}`),
                        ),
                      ),
                      h('div', { className: 'cw-body' }, ev.note),
                      h('div', { className: 'cw-foot' },
                        h('span', null, `${fmtK(ev.originalTokens)} → ${fmtK(ev.noteTokens)} Token`),
                        h('span', null, `归档：${ev.archiveFiles.join('、')}`),
                      ),
                    )
                  }),
            ),

            h('div', { className: 'cw-card', style: { marginBottom: 0 } },
              h('div', { className: 'cw-card-head' },
                h('h3', { className: 'cw-card-title' }, `常驻固定 (${state.pins.length})`),
                h('span', { className: 'cw-card-sub' }, '始终保留，不受压缩影响'),
              ),
              state.pins.length === 0
                ? h('div', { className: 'cw-card-sub' }, '暂无固定内容。')
                : state.pins.map(pin =>
                    h('div', { key: pin.id, className: 'cw-pin-card' },
                      h('div', { className: 'cw-item-top' },
                        h('div', { className: 'cw-item-name' },
                          h('span', null, pin.label),
                          h('span', { className: 'cw-pill-rose' }, `第 ${pin.round} 步${pin.lines ? ` · L${pin.lines}` : ''}`),
                        ),
                        h('button', {
                          className: 'cw-link-btn',
                          disabled: busy,
                          onClick: () => postAction('/unpin', { pin_id: pin.id }),
                        }, '取消固定'),
                      ),
                      h('div', { className: 'cw-quote' }, pin.content.slice(0, 260) + (pin.content.length > 260 ? '…' : '')),
                      h('div', { className: 'cw-foot' },
                        h('span', null, `${fmtK(pin.tokens)} Token`),
                        h('span', null, `归档：${pin.archiveFile}`),
                      ),
                    ),
                  ),
            ),
          ),

          h('div', { className: 'cw-card' },
            h('div', { className: 'cw-card-head', style: { marginBottom: '6px' } },
              h('h3', { className: 'cw-card-title' }, '占用较大的活跃步骤'),
              h('span', { className: 'cw-card-sub' }, '按 Token 数从高到低'),
            ),
            (data.largestRounds || []).length === 0
              ? h('div', { className: 'cw-card-sub' }, '暂无活跃步骤。')
              : data.largestRounds.map(r =>
                  h('div', { key: r.round, className: 'cw-row' },
                    h('div', { className: 'cw-row-main' },
                      h('div', { className: 'cw-row-title' }, `第 ${r.round} 步 · ${fmtK(r.tokens)} Token`),
                      h('div', { className: 'cw-row-preview' }, r.preview),
                    ),
                    h('button', {
                      className: 'cw-btn',
                      disabled: busy,
                      onClick: () => postAction('/pin', { round: r.round, label: `固定第 ${r.round} 步` }),
                    }, '固定此步'),
                  ),
                ),
          ),
        ),
      )
    }

    function apply(ctx) {
      const slots = ctx.get?.('slots') || ctx.slots
      if (!slots || typeof slots.register !== 'function') return
      const registerView = () => slots.register({
        name: 'conversation.view',
        id: 'context-workbench',
        order: 25,
        label: () => '上下文工作台',
      }, props => h(WorkbenchPanel, props))
      try {
        if (typeof slots.inject === 'function') {
          slots.inject('conversation.view', registerView)
        } else {
          registerView()
        }
      } catch (err) {
        console.warn('[context-workbench-dsh] 注册视图失败：', err)
      }
    }

    exports.name = 'context-workbench-dsh'
    exports.inject = ['slots', 'uiConversation']
    exports.apply = apply
    return module.exports
  },
})
