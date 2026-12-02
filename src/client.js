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
    const STYLE_ID = 'cw-dsh-styles-v11'

    const PRICING_SOURCE_LABELS = {
      custom: '自定义单价',
      catalog: 'models.dev',
      builtin: '内置参考',
      fallback: '默认估算',
    }

    const SEGMENTS = [
      { key: 'system', label: '系统提示', color: '#475569', sum: b => b.systemTokens || 0 },
      { key: 'pin', label: '常驻固定', color: '#e11d48', sum: b => b.pinTokens || 0 },
      { key: 'dialog', label: '对话内容', color: '#2563eb', sum: b => b.activeTurnTokens || 0 },
      { key: 'tool', label: '工具输出', color: '#d97706', sum: b => (b.toolResultTokens || 0) + (b.retrievedTokens || 0) },
      { key: 'note', label: '工作台便条', color: '#059669', sum: b => (b.noteTokens || 0) + (b.usageLineTokens || 0) },
    ]

    function fmtK(n) {
      const val = Number(n || 0)
      if (val >= 1000) return (val / 1000).toFixed(val >= 10000 ? 0 : 1) + 'K'
      return String(val)
    }

    function fmtRmb(n) {
      const val = Number(n || 0)
      if (!Number.isFinite(val) || val === 0) return '¥0.00'
      if (val < 0.01) return '¥' + val.toFixed(4)
      if (val < 1) return '¥' + val.toFixed(3)
      return '¥' + val.toFixed(2)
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
          box-sizing: border-box;
          width: 100%;
          min-height: 100%;
          padding: 32px 36px 150px;
          background: #faf9f6;
          color: #1c1917;
          overflow-x: hidden;
          font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Helvetica Neue", sans-serif;
          -webkit-font-smoothing: antialiased;
          line-height: 1.6;
        }
        .cw-page *, .cw-page *::before, .cw-page *::after { box-sizing: border-box; }
        .cw-wrap { max-width: 980px; width: 100%; margin: 0 auto; }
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
          display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap;
          font-size: 11.5px; color: #78716c; margin-bottom: 16px; line-height: 1.55;
        }
        .cw-cost-src {
          display: inline-block; margin: 0 4px; padding: 0 6px; border-radius: 999px;
          background: #f2f0eb; color: #57534e; font-size: 10.5px; font-weight: 500;
        }
        .cw-price-editor {
          margin: -6px 0 18px; padding: 14px 16px;
          background: #ffffff; border: 1px solid #e7e5e0; border-radius: 12px;
          box-shadow: 0 1px 2px rgba(28,25,23,0.03);
        }
        .cw-price-editor-head {
          display: flex; justify-content: space-between; align-items: center; gap: 10px;
          margin-bottom: 10px; flex-wrap: wrap; font-size: 12.5px; font-weight: 600; color: #1c1917;
        }
        .cw-price-grid {
          display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 12px;
        }
        @media (max-width: 720px) { .cw-price-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
        .cw-price-field label { display: block; font-size: 11px; color: #78716c; margin-bottom: 4px; }
        .cw-price-field input {
          width: 100%; padding: 6px 9px; border: 1px solid #e2dfd9; border-radius: 8px;
          font-size: 12.5px; color: #1c1917; background: #faf9f6; outline: none;
          font-variant-numeric: tabular-nums;
        }
        .cw-price-field input:focus { border-color: #0f766e; background: #ffffff; }
        .cw-price-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .cw-price-err { font-size: 11.5px; color: #b91c1c; }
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
        .cw-playbar {
          display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
          margin-top: 14px; padding: 8px 12px;
          background: #faf9f6; border: 1px solid #eceae4; border-radius: 10px;
        }
        .cw-play-btn {
          display: inline-flex; align-items: center; gap: 5px;
          border: 1px solid #1c1917; background: #1c1917; color: #faf9f6;
          border-radius: 999px; padding: 4px 12px; font-size: 12px; font-weight: 500;
          cursor: pointer; transition: all 0.15s ease;
        }
        .cw-play-btn:hover { background: #292524; }
        .cw-play-btn:disabled { opacity: 0.45; cursor: default; }
        .cw-step-btn {
          border: 1px solid #e2dfd9; background: #ffffff; color: #44403c;
          border-radius: 7px; padding: 3px 9px; font-size: 12px; font-weight: 500;
          cursor: pointer; transition: all 0.15s ease;
        }
        .cw-step-btn:hover:not(:disabled) { border-color: #c7c2b8; color: #1c1917; background: #f5f4f0; }
        .cw-step-btn:disabled { opacity: 0.4; cursor: default; }
        .cw-play-slider { flex: 1; min-width: 120px; accent-color: #0f766e; cursor: pointer; }
        .cw-play-meta {
          font-size: 12px; color: #57534e; font-variant-numeric: tabular-nums;
          display: inline-flex; align-items: center; gap: 6px;
        }
        .cw-bar-wrap { margin-bottom: 12px; }
        .cw-bar {
          position: relative; display: flex; height: 18px; border-radius: 6px;
          overflow: hidden; background: #f2f0eb;
          background-image: linear-gradient(to right, rgba(28,25,23,0.06) 1px, transparent 1px);
          background-size: 25% 100%;
        }
        .cw-seg {
          height: 100%; flex-shrink: 0; min-width: 4px; cursor: pointer;
          border-right: 1px solid #ffffff;
          transition: width 0.28s ease, opacity 0.15s ease, filter 0.15s ease;
        }
        .cw-seg:last-child { border-right: none; }
        .cw-seg:hover { filter: brightness(1.08); }
        .cw-seg.is-dim { opacity: 0.38; }
        .cw-bar-scale {
          display: flex; justify-content: space-between; align-items: center;
          margin-top: 5px; font-size: 11px; color: #a8a29e; font-variant-numeric: tabular-nums;
        }
        .cw-legend { display: flex; flex-wrap: wrap; gap: 14px 18px; font-size: 12px; color: #57534e; }
        .cw-seg-pills { display: flex; flex-wrap: wrap; gap: 8px; }
        .cw-seg-btn {
          display: inline-flex; align-items: center; gap: 6px;
          padding: 5px 11px; border-radius: 8px;
          border: 1px solid #e7e5e0; background: #ffffff;
          font-size: 12px; color: #44403c; cursor: pointer;
          transition: all 0.15s ease; line-height: 1.3;
        }
        .cw-seg-btn:hover { border-color: #c7c2b8; background: #faf9f6; color: #1c1917; }
        .cw-seg-btn.is-active {
          border-color: #1c1917; background: #f5f4f0; color: #1c1917; font-weight: 600;
          box-shadow: 0 1px 2px rgba(28,25,23,0.06);
        }
        .cw-seg-btn.is-empty { color: #a8a29e; border-color: #f2f0eb; background: #fafaf9; cursor: default; }
        .cw-seg-btn.is-empty:hover { border-color: #f2f0eb; background: #fafaf9; color: #a8a29e; }
        .cw-swatch { width: 9px; height: 9px; border-radius: 2.5px; display: inline-block; flex-shrink: 0; }
        .cw-dot { width: 8px; height: 8px; border-radius: 99px; display: inline-block; margin-right: 6px; vertical-align: middle; }
        .cw-detail-drawer {
          margin-top: 14px; padding: 14px 16px;
          background: #faf9f6; border: 1px solid #e7e5e0; border-radius: 12px;
        }
        .cw-detail-head {
          display: flex; justify-content: space-between; align-items: center; gap: 10px;
          margin-bottom: 12px; flex-wrap: wrap;
        }
        .cw-detail-title {
          display: inline-flex; align-items: center; gap: 8px;
          font-size: 13px; font-weight: 600; color: #1c1917;
        }
        .cw-detail-item {
          background: #ffffff; border: 1px solid #eceae4; border-radius: 10px;
          padding: 12px 14px; margin-bottom: 10px;
        }
        .cw-detail-item:last-child { margin-bottom: 0; }
        .cw-detail-item-head {
          display: flex; justify-content: space-between; align-items: center;
          gap: 8px; margin-bottom: 8px; flex-wrap: wrap;
        }
        .cw-detail-item-title {
          display: inline-flex; align-items: center; gap: 7px; flex-wrap: wrap;
          font-size: 12.5px; font-weight: 600; color: #1c1917;
        }
        .cw-detail-tag {
          font-size: 10.5px; padding: 1px 7px; border-radius: 999px;
          background: #f2f0eb; color: #57534e; font-weight: 500;
        }
        .cw-detail-sub { font-size: 11.5px; color: #78716c; font-weight: 400; }
        .cw-detail-pre {
          margin: 0; padding: 10px 12px; border-radius: 8px;
          background: #fafaf9; border: 1px solid #f0eee9;
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: 11.5px; line-height: 1.6; color: #292524;
          white-space: pre-wrap; word-break: break-word;
          max-height: 300px; overflow: auto;
        }
        .cw-detail-pre.is-expanded { max-height: none; }
        .cw-cols { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr); gap: 20px; margin-bottom: 20px; }
        .cw-cols > * { min-width: 0; }
        @media (max-width: 1020px) { .cw-cols { grid-template-columns: minmax(0, 1fr); } }
        .cw-note-card {
          background: #fffdf7; border: 1px solid #f0e8d5;
          border-radius: 12px; padding: 15px 17px; margin-bottom: 12px;
          min-width: 0; overflow-wrap: anywhere;
        }
        .cw-note-card:last-child { margin-bottom: 0; }
        .cw-pin-card {
          background: #fafaf9; border: 1px solid #eceae4;
          border-radius: 12px; padding: 15px 17px; margin-bottom: 12px;
          min-width: 0; overflow-wrap: anywhere;
        }
        .cw-pin-card:last-child { margin-bottom: 0; }
        .cw-item-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; min-width: 0; flex-wrap: wrap; }
        .cw-item-name { font-size: 14px; font-weight: 600; color: #1c1917; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; overflow-wrap: anywhere; }
        .cw-pill-amber { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #fef3c7; color: #92400e; font-weight: 500; }
        .cw-pill-rose { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #ffe4e6; color: #9f1239; font-weight: 500; }
        .cw-link-btn {
          border: none; background: transparent; color: #78716c; font-size: 12px;
          cursor: pointer; padding: 3px 6px; border-radius: 6px; transition: all 0.15s ease;
        }
        .cw-link-btn:hover { background: rgba(28,25,23,0.06); color: #1c1917; }
        .cw-body {
          font-size: 13px; color: #44403c; margin: 8px 0 10px; line-height: 1.65;
          white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word;
        }
        .cw-quote {
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: 11.5px; line-height: 1.6; color: #44403c;
          background: #ffffff; border: 1px solid #eceae4; border-radius: 8px;
          padding: 10px 12px; margin: 9px 0 10px;
          white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word;
        }
        .cw-foot {
          display: flex; justify-content: space-between; font-size: 11.5px; color: #a8a29e;
          flex-wrap: wrap; gap: 6px; overflow-wrap: anywhere; word-break: break-word;
        }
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
      const [hoverIdx, setHoverIdx] = React.useState(null)
      if (!snapshots || snapshots.length === 0) {
        return h('div', { className: 'cw-card-sub', style: { padding: '24px 0', textAlign: 'center' } }, '发起对话后，这里将展示上下文长度随步骤的变化趋势。')
      }

      const W = 900
      const H = 212
      const padL = 46
      const padR = 24
      const padT = 30
      const padB = 30
      const plotW = W - padL - padR
      const plotH = H - padT - padB
      const dense = snapshots.length > 36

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

      // Vertical turn dividers with automatic label collision avoidance
      const turnDividers = []
      let lastTurnLabelX = -Infinity
      for (let i = 1; i < snapshots.length; i++) {
        const prevTurn = snapshots[i - 1].conversationTurn || 1
        const currTurn = snapshots[i].conversationTurn || 1
        if (currTurn !== prevTurn) {
          const x = (xOf(i - 1) + xOf(i)) / 2
          const showLabel = x - lastTurnLabelX >= 52 && x <= W - padR - 36
          if (showLabel) lastTurnLabelX = x
          turnDividers.push({ x, turn: currTurn, showLabel })
        }
      }

      const activeIdx = Math.min(Math.max(0, selectedIdx), snapshots.length - 1)
      const activeX = xOf(activeIdx)
      const focusIdx = hoverIdx !== null && hoverIdx < snapshots.length ? hoverIdx : activeIdx

      // Detect eviction steps (either evictedRoundsCount grew OR note count/tokens jumped via consolidation)
      const evictFlags = snapshots.map((s, i) => {
        const prevEv = i > 0 ? (snapshots[i - 1].evictedRoundsCount || 0) : 0
        return (s.evictedRoundsCount || 0) > prevEv
      })
      const totalEvicts = evictFlags.filter(Boolean).length
      const showAllEvictPills = totalEvicts <= 6
      let lastEvictPillX = -Infinity
      const evictPillFlags = snapshots.map((_, i) => {
        if (!evictFlags[i]) return false
        if (i === activeIdx || i === hoverIdx) return true
        if (!showAllEvictPills) return false
        const cx = deskCoords[i][0]
        if (cx - lastEvictPillX >= 44) {
          lastEvictPillX = cx
          return true
        }
        return false
      })

      // Auto-thin X-axis tick labels so dense charts (e.g. 87 steps) stay crisp and legible
      const visibleTicks = new Set()
      if (snapshots.length <= 12) {
        for (let i = 0; i < snapshots.length; i++) visibleTicks.add(i)
      } else {
        const desiredTicks = 9
        const stride = Math.max(1, Math.round((snapshots.length - 1) / (desiredTicks - 1)))
        visibleTicks.add(0)
        for (let i = stride; i < snapshots.length - 1; i += stride) {
          if (xOf(snapshots.length - 1) - xOf(i) >= 54) visibleTicks.add(i)
        }
        visibleTicks.add(snapshots.length - 1)
        // Always show selected step, clearing any nearby regular tick that would collide with it
        for (const idx of [...visibleTicks]) {
          if (idx !== activeIdx && Math.abs(xOf(idx) - activeX) < 52) {
            visibleTicks.delete(idx)
          }
        }
        visibleTicks.add(activeIdx)
      }

      const hitWidth = Math.max(8, plotW / Math.max(1, snapshots.length))
      const hoverSnap = hoverIdx !== null ? snapshots[hoverIdx] : null
      const hoverX = hoverIdx !== null ? deskCoords[hoverIdx][0] : 0
      const hoverY = hoverIdx !== null ? deskCoords[hoverIdx][1] : 0
      const hoverTip = hoverSnap
        ? (() => {
            const u = hoverSnap.usage
            const line1 = `第 ${hoverSnap.turn} 步${hoverSnap.conversationTurn ? ` · 第 ${hoverSnap.conversationTurn} 轮` : ''}${evictFlags[hoverIdx] ? ' · 收走' : ''}`
            const line2 = `桌面 ${fmtK(hoverSnap.deskTokens)} / 原始 ${fmtK(hoverSnap.rawTokens)}${u ? ` · 命中 ${Math.round((u.cacheHitRate || 0) * 100)}% · ${fmtRmb(u.actualCostCny)}` : ''}`
            const boxW = Math.max(168, Math.min(280, Math.max(line1.length, line2.length) * 6.8 + 20))
            const boxH = 40
            const bx = Math.min(Math.max(padL + 4, hoverX - boxW / 2), W - padR - boxW - 2)
            const by = hoverY > padT + 56 ? Math.max(padT + 2, hoverY - boxH - 14) : Math.min(padT + plotH - boxH - 4, hoverY + 14)
            return { line1, line2, boxW, boxH, bx, by }
          })()
        : null

      return h('svg', {
        className: 'cw-curve-svg',
        viewBox: `0 0 ${W} ${H}`,
        onMouseLeave: () => setHoverIdx(null),
      },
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
        snapshots.length > 1 ? h('path', { d: deskPath, fill: 'none', stroke: '#0f766e', strokeWidth: dense ? '1.9' : '2.3', strokeLinecap: 'round' }) : null,
        turnDividers.map((div, idx) =>
          h('g', { key: `td-${idx}` },
            h('line', {
              x1: div.x,
              y1: padT - 10,
              x2: div.x,
              y2: padT + plotH,
              stroke: turnDividers.length > 12 ? '#cbd5e1' : '#94a3b8',
              strokeWidth: turnDividers.length > 12 ? '1' : '1.2',
              strokeDasharray: '4 4',
            }),
            div.showLabel
              ? h('text', {
                  x: div.x + 4,
                  y: padT - 2,
                  textAnchor: 'start',
                  fill: '#78716c',
                  fontSize: '9.5',
                  fontWeight: '500',
                }, `第 ${div.turn} 轮`)
              : null,
          ),
        ),
        h('line', { x1: activeX, y1: padT - 4, x2: activeX, y2: padT + plotH, stroke: '#d6d3d1', strokeDasharray: '2 3' }),
        hoverIdx !== null && hoverIdx !== activeIdx
          ? h('line', { x1: hoverX, y1: padT - 4, x2: hoverX, y2: padT + plotH, stroke: '#94a3b8', strokeDasharray: '2 2', strokeOpacity: '0.7' })
          : null,
        snapshots.map((s, i) => {
          const [cx, cy] = deskCoords[i]
          const didEvict = evictFlags[i]
          const isSel = i === activeIdx
          const isHover = i === hoverIdx
          const color = didEvict ? '#d97706' : '#0f766e'
          const dotR = isSel ? 4.8 : (isHover ? 4.4 : (didEvict ? (dense ? 3.2 : 4.2) : (dense ? 2.1 : 3.2)))
          return h('g', {
            key: `n-${i}`,
            style: { cursor: 'pointer' },
            onClick: () => onSelect(i),
            onMouseEnter: () => setHoverIdx(i),
          },
            h('rect', {
              x: cx - hitWidth / 2,
              y: padT - 4,
              width: hitWidth,
              height: plotH + padB,
              fill: 'transparent',
            }),
            isSel || isHover ? h('circle', { cx, cy, r: isSel ? 9 : 7.5, fill: color, fillOpacity: '0.15' }) : null,
            h('circle', { cx, cy, r: dotR, fill: color, stroke: '#ffffff', strokeWidth: dense && !isSel && !isHover ? '1.3' : '2' }),
            evictPillFlags[i] && !hoverTip ? h('g', null,
              h('rect', { x: cx - 19, y: Math.max(2, cy - 26), width: 38, height: 17, rx: 8.5, fill: '#fef3c7', stroke: '#fde68a', strokeWidth: 0.9 }),
              h('text', { x: cx, y: Math.max(13.5, cy - 14.5), textAnchor: 'middle', fill: '#92400e', fontSize: '9.5', fontWeight: '600' }, '收走'),
            ) : null,
            visibleTicks.has(i)
              ? h('text', {
                  x: cx,
                  y: H - 8,
                  textAnchor: i === 0 ? 'start' : (i === snapshots.length - 1 ? 'end' : 'middle'),
                  fill: isSel ? '#1c1917' : '#a8a29e',
                  fontSize: '10.5',
                  fontWeight: isSel ? '600' : '400',
                }, `第 ${s.turn} 步`)
              : null,
          )
        }),
        hoverTip
          ? h('g', { style: { pointerEvents: 'none' } },
              h('rect', {
                x: hoverTip.bx,
                y: hoverTip.by,
                width: hoverTip.boxW,
                height: hoverTip.boxH,
                rx: 8,
                fill: '#1c1917',
                fillOpacity: '0.92',
              }),
              h('text', {
                x: hoverTip.bx + 10,
                y: hoverTip.by + 16,
                fill: '#faf9f6',
                fontSize: '10.5',
                fontWeight: '600',
              }, hoverTip.line1),
              h('text', {
                x: hoverTip.bx + 10,
                y: hoverTip.by + 31,
                fill: '#d6d3d1',
                fontSize: '10',
              }, hoverTip.line2),
            )
          : null,
      )
    }

    function WorkbenchPanel(props) {
      const propSessionId = props?.sessionId || props?.session?.id || props?.conversationId || null
      const [resolvedSessionId, setResolvedSessionId] = React.useState(propSessionId || 'default')
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [selectedTurnIdx, setSelectedTurnIdx] = React.useState(null)
      const [isPlaying, setIsPlaying] = React.useState(false)
      const [playSpeed, setPlaySpeed] = React.useState(1)
      const [selectedSeg, setSelectedSeg] = React.useState(null)
      const [stepDetail, setStepDetail] = React.useState(null)
      const [stepDetailLoading, setStepDetailLoading] = React.useState(false)
      const [expandedItems, setExpandedItems] = React.useState({})
      const [editingPricing, setEditingPricing] = React.useState(false)
      const [priceDraft, setPriceDraft] = React.useState({ input: '', read: '', write: '', output: '' })
      const [priceSaving, setPriceSaving] = React.useState(false)
      const [priceErr, setPriceErr] = React.useState(null)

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

      const snapsPre = data?.state?.snapshots || []
      const activeIdxPre = selectedTurnIdx == null
        ? Math.max(0, snapsPre.length - 1)
        : Math.min(selectedTurnIdx, Math.max(0, snapsPre.length - 1))
      const activeSnapTurn = snapsPre[activeIdxPre]?.turn ?? null

      React.useEffect(() => {
        if (!isPlaying || snapsPre.length <= 1) return
        const delayMs = Math.max(120, Math.round(650 / playSpeed))
        const timer = setInterval(() => {
          setSelectedTurnIdx(prev => {
            const curr = prev == null ? 0 : prev
            if (curr >= snapsPre.length - 1) {
              setIsPlaying(false)
              return snapsPre.length - 1
            }
            return curr + 1
          })
        }, delayMs)
        return () => clearInterval(timer)
      }, [isPlaying, playSpeed, snapsPre.length])

      React.useEffect(() => {
        if (!selectedSeg || activeSnapTurn == null || isPlaying) return
        let cancelled = false
        setStepDetailLoading(true)
        setExpandedItems({})
        fetch(`${API_BASE}/session/${encodeURIComponent(sessionId)}/step/${activeSnapTurn}`)
          .then(r => r.json())
          .then(j => {
            if (!cancelled && j?.ok && j.detail) {
              setStepDetail(j.detail)
            }
          })
          .catch(() => {})
          .finally(() => {
            if (!cancelled) setStepDetailLoading(false)
          })
        return () => { cancelled = true }
      }, [sessionId, activeSnapTurn, selectedSeg, isPlaying])

      const togglePlay = () => {
        if (snapsPre.length <= 1) return
        if (isPlaying) {
          setIsPlaying(false)
          return
        }
        setSelectedSeg(null)
        if (activeIdxPre >= snapsPre.length - 1) {
          setSelectedTurnIdx(0)
        } else {
          setSelectedTurnIdx(activeIdxPre)
        }
        setIsPlaying(true)
      }

      const cycleSpeed = () => {
        setPlaySpeed(prev => (prev === 1 ? 2 : (prev === 2 ? 4 : 1)))
      }

      const jumpToIdx = (idx) => {
        setIsPlaying(false)
        setSelectedTurnIdx(Math.min(Math.max(0, idx), Math.max(0, snapsPre.length - 1)))
      }

      const toggleSeg = (segKey, hasValue) => {
        if (!hasValue && selectedSeg !== segKey) return
        setIsPlaying(false)
        setSelectedSeg(prev => (prev === segKey ? null : segKey))
      }

      const openPriceEditor = (summary) => {
        if (!summary) return
        setPriceDraft({
          input: String(summary.inputPerMillion ?? ''),
          read: String(summary.cacheReadPerMillion ?? ''),
          write: String(summary.cacheWritePerMillion ?? summary.inputPerMillion ?? ''),
          output: String(summary.outputPerMillion ?? ''),
        })
        setPriceErr(null)
        setEditingPricing(true)
      }

      const saveCustomPrice = async (summary) => {
        if (!summary?.pricingKey) return
        const inputPerMillion = Number(priceDraft.input)
        const cacheReadPerMillion = Number(priceDraft.read)
        const cacheWritePerMillion = priceDraft.write === '' ? inputPerMillion : Number(priceDraft.write)
        const outputPerMillion = Number(priceDraft.output)
        if (![inputPerMillion, cacheReadPerMillion, cacheWritePerMillion, outputPerMillion].every(n => Number.isFinite(n) && n >= 0)) {
          setPriceErr('请输入有效的非负数字')
          return
        }
        setPriceSaving(true)
        setPriceErr(null)
        try {
          const resp = await fetch(`${API_BASE}/pricing`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              key: summary.pricingKey,
              label: summary.displayModel || summary.pricingLabel,
              inputPerMillion,
              cacheReadPerMillion,
              cacheWritePerMillion,
              outputPerMillion,
            }),
          })
          const json = await resp.json()
          if (!json.ok) throw new Error(json.error || '保存失败')
          setEditingPricing(false)
          await load()
        } catch (err) {
          setPriceErr(String(err?.message || err))
        } finally {
          setPriceSaving(false)
        }
      }

      const resetCustomPrice = async (summary) => {
        if (!summary?.pricingKey) return
        setPriceSaving(true)
        setPriceErr(null)
        try {
          await fetch(`${API_BASE}/pricing`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key: summary.pricingKey, reset: true }),
          })
          setEditingPricing(false)
          await load()
        } catch (err) {
          setPriceErr(String(err?.message || err))
        } finally {
          setPriceSaving(false)
        }
      }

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
      const replayUrl = `${API_BASE}/session/${encodeURIComponent(sessionId)}/replay.html`

      const overallHitPct = costSummary ? Math.round((costSummary.overallCacheHitRate || 0) * 100) : 0
      const stepHitPct = activeUsage ? Math.round((activeUsage.cacheHitRate || 0) * 100) : null
      const actualCost = costSummary?.actualTotalCostCny || 0
      const baselineCost = costSummary?.baselineTotalCostCny || 0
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
              h('div', { className: 'cw-metric-v' }, fmtRmb(actualCost)),
              h('div', { className: 'cw-metric-s' },
                activeUsage
                  ? `本步 ${fmtRmb(activeUsage.actualCostCny)} · ${costSummary?.pricingLabel || '估算'}`
                  : (costSummary?.pricingLabel || '估算'),
              ),
            ),
            h('div', { className: 'cw-metric' },
              h('div', { className: 'cw-metric-k' }, '不用工作台理论花费'),
              h('div', { className: 'cw-metric-v' },
                fmtRmb(baselineCost),
                costDiffPct > 0
                  ? h('span', { className: costDiff >= 0 ? 'cw-save-chip' : 'cw-warn-chip' },
                      costDiff >= 0 ? `实省 ${costDiffPct}%` : `多花 ${costDiffPct}%`,
                    )
                  : null,
              ),
              h('div', { className: 'cw-metric-s' },
                activeUsage
                  ? `本步理论 ${fmtRmb(activeUsage.baselineCostCny)} · 扣工作台开销 · 纯累加保缓存`
                  : '跳过纯整理步 · 扣工作台开销 · 纯累加保缓存',
              ),
            ),
          ),

          costSummary
            ? h('div', { className: 'cw-cost-note' },
                h('span', null,
                  `计费口径（${costSummary.displayModel || costSummary.model || costSummary.pricingLabel}）`,
                  h('span', { className: 'cw-cost-src' }, PRICING_SOURCE_LABELS[costSummary.pricingSource] || '参考价'),
                  `：输入 ¥${Number(costSummary.inputPerMillion.toFixed(4))} / 缓存读 ¥${Number(costSummary.cacheReadPerMillion.toFixed(4))} / 输出 ¥${Number(costSummary.outputPerMillion.toFixed(4))}（元/百万 Token）· ${costSummary.apiMeasuredSteps}/${costSummary.totalSteps} 步逐帧实测${costSummary.dshTotalsSynced ? ' · 已对齐 DSH 原生累计用量' : ''}；理论花费按“不收走、连续步骤全量命中前缀缓存、服务端缓存失效重算”推算。`,
                ),
                h('button', {
                  type: 'button',
                  className: 'cw-link-btn',
                  onClick: () => (editingPricing ? setEditingPricing(false) : openPriceEditor(costSummary)),
                }, editingPricing ? '收起单价设置' : '调整单价'),
              )
            : null,

          editingPricing && costSummary
            ? h('div', { className: 'cw-price-editor', 'data-pricing-editor': 'true' },
                h('div', { className: 'cw-price-editor-head' },
                  h('span', null, `调整「${costSummary.displayModel || costSummary.pricingKey}」单价（元 / 百万 Token）`),
                  h('span', { className: 'cw-card-sub' }, `匹配键：${costSummary.pricingKey}`),
                ),
                h('div', { className: 'cw-price-grid' },
                  h('div', { className: 'cw-price-field' },
                    h('label', null, '未命中输入 (¥/1M)'),
                    h('input', {
                      type: 'number', step: '0.01', min: '0',
                      value: priceDraft.input,
                      onChange: (e) => setPriceDraft(prev => ({ ...prev, input: e.target.value })),
                    }),
                  ),
                  h('div', { className: 'cw-price-field' },
                    h('label', null, '缓存读取 (¥/1M)'),
                    h('input', {
                      type: 'number', step: '0.01', min: '0',
                      value: priceDraft.read,
                      onChange: (e) => setPriceDraft(prev => ({ ...prev, read: e.target.value })),
                    }),
                  ),
                  h('div', { className: 'cw-price-field' },
                    h('label', null, '缓存写入 (¥/1M)'),
                    h('input', {
                      type: 'number', step: '0.01', min: '0',
                      value: priceDraft.write,
                      onChange: (e) => setPriceDraft(prev => ({ ...prev, write: e.target.value })),
                    }),
                  ),
                  h('div', { className: 'cw-price-field' },
                    h('label', null, '输出 (¥/1M)'),
                    h('input', {
                      type: 'number', step: '0.01', min: '0',
                      value: priceDraft.output,
                      onChange: (e) => setPriceDraft(prev => ({ ...prev, output: e.target.value })),
                    }),
                  ),
                ),
                h('div', { className: 'cw-price-actions' },
                  h('button', {
                    type: 'button',
                    className: 'cw-btn cw-btn-dark',
                    disabled: priceSaving,
                    onClick: () => saveCustomPrice(costSummary),
                  }, priceSaving ? '保存中…' : '保存单价'),
                  costSummary.pricingSource === 'custom'
                    ? h('button', {
                        type: 'button',
                        className: 'cw-btn',
                        disabled: priceSaving,
                        onClick: () => resetCustomPrice(costSummary),
                      }, '恢复自动查价')
                    : null,
                  h('button', {
                    type: 'button',
                    className: 'cw-link-btn',
                    disabled: priceSaving,
                    onClick: () => setEditingPricing(false),
                  }, '取消'),
                  priceErr ? h('span', { className: 'cw-price-err' }, priceErr) : null,
                ),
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
              onSelect: (idx) => jumpToIdx(idx),
            }),
            h('div', { className: 'cw-divider' }),
            (() => {
              const peakDeskTokens = Math.max(1000, ...snaps.map(s => s.deskTokens || 0))
              const barScaleMax = Math.ceil((peakDeskTokens * 1.08) / 1000) * 1000
              const prevEvCount = activeIdx > 0 ? (snaps[activeIdx - 1]?.evictedRoundsCount || 0) : 0
              const didEvictHere = activeSnap && (activeSnap.evictedRoundsCount || 0) > prevEvCount
              return h(React.Fragment, null,
                h('div', { className: 'cw-card-head', style: { marginBottom: '10px' } },
                  h('span', { className: 'cw-card-title', style: { fontSize: '13.5px', display: 'inline-flex', alignItems: 'center', gap: '8px' } },
                    activeSnap ? `第 ${activeSnap.turn} 步内容构成` : '内容构成',
                    didEvictHere ? h('span', { className: 'cw-pill-amber' }, '本步收走') : null,
                  ),
                  h('span', { className: 'cw-card-sub' },
                    `按实际长度比例展示 · 合计 ${fmtK(deskTokens)} / 峰值 ${fmtK(peakDeskTokens)}${activeUsage ? ` · 缓存命中 ${Math.round((activeUsage.cacheHitRate || 0) * 100)}% · 实际 ${fmtRmb(activeUsage.actualCostCny)} / 理论 ${fmtRmb(activeUsage.baselineCostCny)}` : ''}`,
                  ),
                ),
                h('div', { className: 'cw-bar-wrap' },
                  h('div', { className: 'cw-bar', title: `当前 ${fmtK(deskTokens)} Token（满格标尺 ${fmtK(barScaleMax)} Token）` },
                    breakdown && deskTokens > 0
                      ? SEGMENTS.map(seg => {
                          const val = seg.sum(breakdown)
                          if (val <= 0) return null
                          const isDim = selectedSeg && selectedSeg !== seg.key
                          return h('div', {
                            key: seg.key,
                            className: `cw-seg${isDim ? ' is-dim' : ''}`,
                            title: `${seg.label}：${fmtK(val)} Token（占当前 ${Math.round((val / deskTokens) * 100)}%，点击查看详情）`,
                            onClick: () => toggleSeg(seg.key, true),
                            style: { width: `${Math.min(100, (val / barScaleMax) * 100)}%`, background: seg.color },
                          })
                        })
                      : null,
                  ),
                  h('div', { className: 'cw-bar-scale' },
                    h('span', null, '0'),
                    h('span', null, fmtK(Math.round(barScaleMax * 0.25))),
                    h('span', null, fmtK(Math.round(barScaleMax * 0.5))),
                    h('span', null, fmtK(Math.round(barScaleMax * 0.75))),
                    h('span', null, `标尺 ${fmtK(barScaleMax)}`),
                  ),
                ),
                h('div', { className: 'cw-seg-pills' },
                  SEGMENTS.map(seg => {
                    const val = breakdown ? seg.sum(breakdown) : 0
                    const ratio = deskTokens > 0 ? Math.round((val / deskTokens) * 100) : 0
                    const isActive = selectedSeg === seg.key
                    const isEmpty = val <= 0
                    return h('button', {
                      key: seg.key,
                      type: 'button',
                      className: `cw-seg-btn${isActive ? ' is-active' : ''}${isEmpty ? ' is-empty' : ''}`,
                      disabled: isEmpty && !isActive,
                      onClick: () => toggleSeg(seg.key, !isEmpty),
                      title: isEmpty ? `${seg.label}：本步为 0` : `点击查看本步「${seg.label}」具体内容`,
                    },
                      h('i', { className: 'cw-swatch', style: { background: seg.color } }),
                      h('span', null, `${seg.label} ${fmtK(val)}${val > 0 ? ` (${ratio}%)` : ''}`),
                      !isEmpty ? h('span', { style: { fontSize: '10px', color: '#78716c', marginLeft: '2px' } }, isActive ? '▴' : '▾') : null,
                    )
                  }),
                ),
                snaps.length > 1
                  ? h('div', { className: 'cw-playbar', 'data-playback-bar': 'true' },
                      h('button', {
                        type: 'button',
                        className: 'cw-play-btn',
                        onClick: togglePlay,
                      }, isPlaying ? '⏸ 暂停' : '▶ 播放回放'),
                      h('button', {
                        type: 'button',
                        className: 'cw-step-btn',
                        disabled: activeIdx <= 0,
                        onClick: () => jumpToIdx(activeIdx - 1),
                        title: '上一步',
                      }, '‹'),
                      h('button', {
                        type: 'button',
                        className: 'cw-step-btn',
                        disabled: activeIdx >= snaps.length - 1,
                        onClick: () => jumpToIdx(activeIdx + 1),
                        title: '下一步',
                      }, '›'),
                      h('input', {
                        type: 'range',
                        className: 'cw-play-slider',
                        min: 0,
                        max: Math.max(0, snaps.length - 1),
                        value: activeIdx,
                        onChange: (e) => jumpToIdx(Number(e.target.value)),
                      }),
                      h('button', {
                        type: 'button',
                        className: 'cw-step-btn',
                        onClick: cycleSpeed,
                        title: '切换回放倍速',
                      }, `${playSpeed}x`),
                      h('span', { className: 'cw-play-meta' }, `第 ${activeSnap?.turn ?? 0} / ${snaps[snaps.length - 1]?.turn ?? snaps.length} 步`),
                    )
                  : null,
              )
            })(),
            selectedSeg
              ? (() => {
                  const segMeta = SEGMENTS.find(s => s.key === selectedSeg)
                  const detailMatchesTurn = stepDetail && activeSnap && stepDetail.turn === activeSnap.turn
                  const items = detailMatchesTurn ? (stepDetail.segments?.[selectedSeg] || []) : []
                  const segTokens = breakdown && segMeta ? segMeta.sum(breakdown) : 0
                  return h('div', { className: 'cw-detail-drawer', 'data-segment-drawer': selectedSeg },
                    h('div', { className: 'cw-detail-head' },
                      h('div', { className: 'cw-detail-title' },
                        h('i', { className: 'cw-swatch', style: { background: segMeta?.color || '#475569' } }),
                        h('span', null, `${activeSnap ? `第 ${activeSnap.turn} 步 · ` : ''}${segMeta?.label || ''}`),
                        h('span', { className: 'cw-detail-sub' }, `${items.length} 条 · ${fmtK(segTokens)} Token`),
                      ),
                      h('button', {
                        type: 'button',
                        className: 'cw-link-btn',
                        onClick: () => setSelectedSeg(null),
                      }, '收起'),
                    ),
                    stepDetailLoading && !detailMatchesTurn
                      ? h('div', { className: 'cw-card-sub' }, '正在加载该步骤原文…')
                      : items.length === 0
                        ? h('div', { className: 'cw-card-sub' }, '本步该分类下无具体内容。')
                        : items.map((item, idx) => {
                            const itemKey = `${activeSnap?.turn || 0}-${selectedSeg}-${idx}`
                            const isLong = (item.content || '').length > 1200
                            const isExpanded = !!expandedItems[itemKey]
                            return h('div', { key: itemKey, className: 'cw-detail-item' },
                              h('div', { className: 'cw-detail-item-head' },
                                h('div', { className: 'cw-detail-item-title' },
                                  h('span', null, item.title),
                                  item.tag ? h('span', { className: 'cw-detail-tag' }, item.tag) : null,
                                  item.subtitle ? h('span', { className: 'cw-detail-sub' }, item.subtitle) : null,
                                ),
                                h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                                  h('span', { className: 'cw-detail-sub' }, `${fmtK(item.tokens)} Token`),
                                  isLong
                                    ? h('button', {
                                        type: 'button',
                                        className: 'cw-link-btn',
                                        onClick: () => setExpandedItems(prev => ({ ...prev, [itemKey]: !prev[itemKey] })),
                                      }, isExpanded ? '收起长文' : '展开全部')
                                    : null,
                                ),
                              ),
                              h('pre', { className: `cw-detail-pre${isExpanded ? ' is-expanded' : ''}` }, item.content),
                            )
                          }),
                  )
                })()
              : null,
          ),

          h('div', { className: 'cw-cols' },
            (() => {
              const visibleEvictions = state.evictions.filter(ev => !ev.mergedInto)
              const mergedCount = state.evictions.length - visibleEvictions.length
              return h('div', { className: 'cw-card', style: { marginBottom: 0 } },
                h('div', { className: 'cw-card-head' },
                  h('h3', { className: 'cw-card-title' }, `留存便条 (${visibleEvictions.length})`),
                  h('span', { className: 'cw-card-sub' }, `原文已归档，随时可取回${mergedCount > 0 ? ` · 已合并 ${mergedCount} 条旧便条` : ''}`),
                ),
                visibleEvictions.length === 0
                  ? h('div', { className: 'cw-card-sub' }, '暂无已收走的步骤便条。')
                  : visibleEvictions.map(ev => {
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
              )
            })(),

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
