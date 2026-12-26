'use strict'
;(() => {
  const SVG_NS = 'http://www.w3.org/2000/svg'
  const THEME_ORDER = ['auto', 'light', 'dark']
  const THEME_LABELS = { auto: '自动', light: '浅色', dark: '深色' }
  const PROJ_ICONS = [
    'M3 7l9-4 9 4-9 4z M3 12l9 4 9-4 M3 17l9 4 9-4',
    'M3 6h7l2 3h9v11H3z',
    'M3 4h18v16H3z M3 17l6-6 4 4 3-3 5 5 M15 8h1',
    'M4 19V9 M12 19V4 M20 19v-7',
    'M12 2L2 7l10 5 10-5-10-5z M2 17l10 5 10-5 M2 12l10 5 10-5',
    'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'
  ]

  const state = {
    distTab: 'projects', // projects | models
    modelSortMode: 'tokens', // tokens | cost
    range: 'today', // today | 7d | 30d | all
    trendRange: '7d', // 7d | 30d | all
    trendNetMode: true, // 默认净消耗放大
    theme: 'auto',
    highlightedProject: null,
    projectsExpanded: false,
    privacyHideAccounts: false,
    selectedSessionKey: null,
    followFocused: true,
    activeProjectId: null,
    projectDetail: null,
    projectDetailLoading: false,
    projectDetailError: null,
    hoveredTrendIdx: -1,
    toast: null,
    toastTimer: null,
    loading: true,
    offline: false,
    error: null,
    data: null,
    refreshTimer: null,
    ttlTimer: null
  }

  function el(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined && text !== null) node.textContent = String(text)
    return node
  }

  function svgEl(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag)
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, String(v))
      }
    }
    return node
  }

  function append(parent, ...children) {
    for (const c of children) {
      if (c !== null && c !== undefined && c !== false) parent.append(c)
    }
    return parent
  }

  function colorIdxClass(idx) {
    return `c-${idx % 8}`
  }

  function svgColorClass(idx) {
    return `svg-c-${idx % 8}`
  }

  function colorClassForProject(projectKey, projectList) {
    if (projectKey === '__unattributed__') return { css: 'c-slate', svg: 'svg-c-slate' }
    const idx = projectList.findIndex((p) => p.projectKey === projectKey)
    if (idx >= 0) return { css: colorIdxClass(idx), svg: svgColorClass(idx) }
    let hash = 0
    for (let i = 0; i < projectKey.length; i++) hash = (hash * 31 + projectKey.charCodeAt(i)) | 0
    const slot = Math.abs(hash) % 8
    return { css: `c-${slot}`, svg: `svg-c-${slot}` }
  }

  function fmtTokens(n) {
    const v = Math.max(0, Number(n) || 0)
    if (v >= 1_000_000_000) return (v / 1_000_000_000).toFixed(2) + 'B'
    if (v >= 1_000_000) return (v / 1_000_000).toFixed(2) + 'M'
    if (v >= 1_000) return Math.round(v / 1_000) + 'K'
    return Math.round(v).toLocaleString('zh-CN')
  }

  function fmtHeroTokens(n) {
    const v = Math.max(0, Number(n) || 0)
    if (v >= 1_000_000_000) return { num: (v / 1_000_000_000).toFixed(2), unit: 'B' }
    if (v >= 1_000_000) return { num: (v / 1_000_000).toFixed(2), unit: 'M' }
    if (v >= 1_000) return { num: String(Math.round(v / 1_000)), unit: 'K' }
    return { num: String(Math.round(v)), unit: '' }
  }

  function fmtUsd(n) {
    const v = Math.max(0, Number(n) || 0)
    if (v >= 100) return '$' + v.toFixed(1)
    if (v >= 0.01) return '$' + v.toFixed(2)
    if (v > 0) return '$' + v.toFixed(3)
    return '$0.00'
  }

  function fmtPct(n) {
    return (Number(n) || 0).toFixed(1) + '%'
  }

  function fmtTimeShort(ms) {
    if (!ms) return '--'
    const d = new Date(ms)
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }

  function fmtDateTimeShort(ms) {
    if (!ms) return '--'
    const d = new Date(ms)
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }

  function fmtCountdown(resetInMs, resetPassed) {
    if (resetInMs === null || resetInMs === undefined) return '无重置时间'
    if (resetPassed || resetInMs <= 0) return '待刷新'
    const totalSec = Math.ceil(resetInMs / 1000)
    const h = Math.floor(totalSec / 3600)
    const m = Math.floor((totalSec % 3600) / 60)
    const s = totalSec % 60
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')} 后重置`
  }

  function shortProjectLabel(name) {
    const clean = String(name || '').split('（')[0].trim()
    return clean.length > 6 ? clean.slice(0, 6) : clean
  }

  function createIcon(name, size = 14) {
    const s = svgEl('svg', {
      viewBox: '0 0 24 24',
      width: size,
      height: size,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.9',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true'
    })
    if (name === 'refresh') {
      s.append(svgEl('path', { d: 'M21 12a9 9 0 1 1-2.64-6.36' }))
      s.append(svgEl('path', { d: 'M21 3v6h-6' }))
    } else if (name === 'sun') {
      s.append(svgEl('circle', { cx: 12, cy: 12, r: 4 }))
      s.append(svgEl('path', { d: 'M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41-1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41' }))
    } else if (name === 'moon') {
      s.append(svgEl('path', { d: 'M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z' }))
    } else if (name === 'auto') {
      s.append(svgEl('circle', { cx: 12, cy: 12, r: 9 }))
      s.append(svgEl('path', { d: 'M12 3a9 9 0 0 0 0 18z', fill: 'currentColor', stroke: 'none' }))
    } else if (name === 'proj') {
      s.append(svgEl('path', { d: PROJ_ICONS[size % PROJ_ICONS.length] }))
    }
    return s
  }

  function createProjGlyph(idx) {
    const s = svgEl('svg', {
      viewBox: '0 0 24 24',
      width: 16,
      height: 16,
      fill: 'none',
      stroke: '#ffffff',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true'
    })
    s.append(svgEl('path', { d: PROJ_ICONS[idx % PROJ_ICONS.length] }))
    return s
  }

  /**
   * 纯 SVG 分段比例条（使用 x/y/width/height 几何属性，零 inline style，100% 通过 style-src 'self'）
   */
  function createSvgRail(segments, opts = {}) {
    const height = opts.height || 10
    const cls = opts.className || 'rail-svg'
    const viewW = 1000
    const wrap = el('div', opts.compact ? 'rail-svg-wrap compact' : 'rail-svg-wrap')
    const svg = svgEl('svg', {
      viewBox: `0 0 ${viewW} ${height}`,
      width: viewW,
      height,
      preserveAspectRatio: 'none',
      class: cls,
      'aria-hidden': 'true'
    })
    svg.append(svgEl('rect', { x: 0, y: 0, width: viewW, height, rx: Math.min(5, height / 2), class: 'svg-c-track' }))

    const total = Math.max(0, opts.total || segments.reduce((a, s) => a + Math.max(0, s.value), 0))
    if (total > 0) {
      const gap = segments.length > 1 ? 6 : 0
      const avail = Math.max(10, viewW - gap * (segments.length - 1))
      let cursor = 0
      segments.forEach((seg, idx) => {
        const val = Math.max(0, Number(seg.value) || 0)
        if (val <= 0) return
        const w = Math.max(8, (val / total) * avail)
        const drawW = Math.min(w, viewW - cursor)
        if (drawW <= 0) return
        const rectClasses = [seg.svgClass || svgColorClass(idx)]
        if (seg.dim) rectClasses.push('svg-seg-dim')
        if (seg.active) rectClasses.push('svg-seg-active')
        if (seg.estimated) rectClasses.push('svg-seg-est')
        if (seg.onClick) rectClasses.push('svg-hit-btn')

        const rect = svgEl('rect', {
          x: cursor.toFixed(1),
          y: 0,
          width: drawW.toFixed(1),
          height,
          rx: Math.min(3, height / 2),
          class: rectClasses.join(' ')
        })
        if (seg.title) {
          const t = svgEl('title')
          t.textContent = seg.title
          rect.append(t)
        }
        if (seg.onClick) {
          rect.setAttribute('role', 'button')
          rect.setAttribute('tabindex', '0')
          if (seg.title) rect.setAttribute('aria-label', seg.title)
          rect.addEventListener('click', seg.onClick)
          rect.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              seg.onClick()
            }
          })
        }
        svg.append(rect)
        cursor += drawW + gap
      })
    }
    wrap.append(svg)
    return wrap
  }

  function createHeroWavesSvg() {
    const svg = svgEl('svg', {
      viewBox: '0 0 220 120',
      width: 220,
      height: 120,
      preserveAspectRatio: 'none',
      class: 'hero-wave-svg',
      'aria-hidden': 'true'
    })
    const defs = svgEl('defs')
    const grad = svgEl('linearGradient', { id: 'tmp-hero-wave', x1: 0, y1: 0, x2: 1, y2: 0.25 })
    grad.append(svgEl('stop', { offset: 0, 'stop-color': '#8885ff', 'stop-opacity': 0 }))
    grad.append(svgEl('stop', { offset: 0.5, 'stop-color': '#a99aff', 'stop-opacity': 0.85 }))
    grad.append(svgEl('stop', { offset: 1, 'stop-color': '#6effdf', 'stop-opacity': 0.95 }))
    defs.append(grad)
    svg.append(defs)

    const g = svgEl('g', { stroke: 'url(#tmp-hero-wave)', fill: 'none', 'stroke-width': 1 })
    for (let i = 0; i < 18; i++) {
      const d = `M0 ${62 + i * 2.5} C85 ${118 - i * 3.2} 97 ${128 + i * 1.1} 145 ${66 + i * 1.6} S210 ${30 + i * 4.2} 240 ${36 + i * 3.2}`
      g.append(svgEl('path', { d, opacity: (0.72 - i * 0.028).toFixed(3) }))
    }
    svg.append(g)
    svg.append(svgEl('path', { fill: '#c9fff5', d: 'M161 19q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9' }))
    svg.append(svgEl('circle', { cx: 119, cy: 41, r: 1.6, fill: '#b7aaff' }))
    return svg
  }

  function applyTheme(theme) {
    const val = THEME_ORDER.includes(theme) ? theme : 'auto'
    state.theme = val
    document.documentElement.dataset.theme = val
    try {
      localStorage.setItem('tmp:theme', val)
    } catch {}
  }

  function showToast(msg) {
    if (state.toastTimer) clearTimeout(state.toastTimer)
    state.toast = String(msg || '')
    render()
    state.toastTimer = setTimeout(() => {
      state.toast = null
      render()
    }, 3600)
  }

  function toggleHighlight(projectKey) {
    state.highlightedProject = state.highlightedProject === projectKey ? null : projectKey
    render()
  }

  async function callRpc(method, input) {
    const req = window.orca && window.orca.plugin && window.orca.plugin.request
    if (typeof req !== 'function') {
      state.offline = true
      state.loading = false
      render()
      return null
    }
    const resp = await req.call(window.orca.plugin, method, input || {}, { timeoutMs: 25_000 })
    if (!resp || resp.ok !== true) {
      throw new Error((resp && resp.error) || 'RPC_FAILED')
    }
    return resp.data
  }

  async function loadDashboard(force = false) {
    state.loading = !state.data
    state.error = null
    try {
      const data = await callRpc('tmp.getDashboard', {
        range: state.range,
        selectedSessionKey: state.followFocused ? null : state.selectedSessionKey,
        force
      })
      if (!data) return
      state.offline = false
      state.data = data
      const fallbackKey = data.defaultSessionKey || data.selectedSessionKey
      if (state.followFocused) {
        state.selectedSessionKey = fallbackKey
      } else {
        state.selectedSessionKey = data.selectedSessionKey || fallbackKey
      }
      if (state.highlightedProject && !data.projects.some((p) => p.projectKey === state.highlightedProject)) {
        state.highlightedProject = null
      }
    } catch (err) {
      state.error = err && err.message ? String(err.message) : '读取本地数据失败'
    } finally {
      state.loading = false
      render()
    }
  }

  async function openProjectDetail(projectId) {
    state.activeProjectId = projectId
    state.highlightedProject = projectId
    state.projectDetail = null
    state.projectDetailError = null
    state.projectDetailLoading = true
    render()
    try {
      const detail = await callRpc('tmp.getProjectDetail', {
        projectId,
        range: state.range
      })
      if (state.activeProjectId !== projectId) return
      if (!detail || detail.error) {
        state.projectDetailError = (detail && detail.error) || '读取项目详情失败'
      } else {
        state.projectDetail = detail
      }
    } catch (err) {
      if (state.activeProjectId !== projectId) return
      state.projectDetailError = err && err.message ? String(err.message) : '读取项目详情失败'
    } finally {
      if (state.activeProjectId === projectId) {
        state.projectDetailLoading = false
        render()
      }
    }
  }

  function closeProjectDetail() {
    state.activeProjectId = null
    state.projectDetail = null
    state.projectDetailError = null
    state.projectDetailLoading = false
    render()
  }

  async function jumpToSession(sessionKey, btnEl) {
    if (btnEl) btnEl.disabled = true
    try {
      const res = await callRpc('tmp.openSession', { sessionKey })
      showToast((res && res.message) || '已发送跳转指令')
    } catch (err) {
      showToast('跳转失败：' + (err && err.message ? String(err.message) : '未知错误'))
    } finally {
      if (btnEl) btnEl.disabled = false
    }
  }

  async function jumpToProject(projectId, btnEl) {
    if (btnEl) btnEl.disabled = true
    try {
      const res = await callRpc('tmp.openProject', { projectId })
      showToast((res && res.message) || '已发送打开工作区指令')
    } catch (err) {
      showToast('打开工作区失败：' + (err && err.message ? String(err.message) : '未知错误'))
    } finally {
      if (btnEl) btnEl.disabled = false
    }
  }

  /* ---------- 顶部栏 ---------- */
  function renderTopbar() {
    const header = el('header', 'topbar')
    const left = el('div', 'flex-row')
    const mark = el('span', 'brand-mark')
    mark.setAttribute('aria-hidden', 'true')
    append(mark, el('i'), el('i'), el('i'))
    append(
      left,
      mark,
      el('h1', 'brand-title', '额度与项目看板'),
      el('span', 'brand-meta', state.data ? `已更新 ${fmtTimeShort(state.data.generatedAtMs)}` : '本地只读')
    )

    const actions = el('div', 'topbar-actions')
    const themeBtn = el('button', 'icon-btn')
    themeBtn.type = 'button'
    themeBtn.setAttribute('aria-label', '切换深浅主题')
    themeBtn.title = '切换主题：' + THEME_LABELS[state.theme]
    append(
      themeBtn,
      createIcon(state.theme === 'dark' ? 'moon' : state.theme === 'light' ? 'sun' : 'auto', 13),
      el('span', '', THEME_LABELS[state.theme])
    )
    themeBtn.addEventListener('click', () => {
      const next = THEME_ORDER[(THEME_ORDER.indexOf(state.theme) + 1) % THEME_ORDER.length]
      applyTheme(next)
      render()
    })

    const refreshBtn = el('button', 'icon-btn')
    refreshBtn.type = 'button'
    refreshBtn.setAttribute('aria-label', '立即刷新数据')
    refreshBtn.title = '刷新'
    refreshBtn.append(createIcon('refresh', 13))
    refreshBtn.addEventListener('click', () => {
      state.followFocused = true
      void loadDashboard(true)
    })

    append(actions, themeBtn, refreshBtn)
    append(header, left, actions)
    return header
  }

  /* ---------- 核心主卡：Hero + 项目占比 / 模型分布 ---------- */
  function renderMainCard(data) {
    const card = el('section', 'card card-flush')

    // Hero
    const hero = el('div', 'hero')
    hero.append(createHeroWavesSvg())
    const kpi = data.kpi
    const netTokens = Number(kpi.netTokens) || ((Number(kpi.uncachedInputTokens) || 0) + (Number(kpi.outputTokens) || 0))
    const heroFmt = fmtHeroTokens(netTokens)

    hero.append(el('p', 'hero-label', `${data.rangeLabel}净消耗（未命中输入 + 模型输出）`))
    const numRow = el('div', 'hero-num-row')
    const mainVal = el('div', 'hero-main-val tabular')
    append(mainVal, el('strong', '', heroFmt.num), heroFmt.unit ? el('span', 'hero-unit', heroFmt.unit) : null)

    const costMini = el('div', 'hero-cost tabular')
    costMini.append(document.createTextNode('API 估值'))
    costMini.append(el('br'))
    costMini.append(el('b', '', fmtUsd(kpi.actualUsd)))
    append(numRow, mainVal, costMini)
    hero.append(numRow)

    const bottom = el('div', 'between')
    bottom.append(
      el('span', 'hero-sub tabular', `未命中 ${fmtTokens(kpi.uncachedInputTokens || 0)} · 输出 ${fmtTokens(kpi.outputTokens || 0)}`),
      el('span', 'hero-hit tabular', `缓存命中 ${fmtPct(kpi.cacheHitRate)}`)
    )
    hero.append(bottom)
    card.append(hero)

    // Tab + Range bar
    const pad = el('div', 'card-pad')
    const head = el('div', 'between wrap-row')
    const tabs = el('div', 'tabs')
    tabs.setAttribute('role', 'tablist')
    tabs.setAttribute('aria-label', '消费分布')

    const tabItems = [
      { id: 'projects', label: '项目占比' },
      { id: 'models', label: '模型分布' }
    ]
    for (const item of tabItems) {
      const btn = el('button', 'tab-btn', item.label)
      btn.type = 'button'
      btn.setAttribute('role', 'tab')
      btn.setAttribute('aria-selected', String(state.distTab === item.id))
      btn.addEventListener('click', () => {
        state.distTab = item.id
        state.activeProjectId = null
        if (item.id === 'models') state.highlightedProject = null
        render()
      })
      tabs.append(btn)
    }

    const rangeSeg = el('div', 'seg')
    for (const r of [
      { key: 'today', label: '今日' },
      { key: '7d', label: '7天' },
      { key: '30d', label: '30天' },
      { key: 'all', label: '全部' }
    ]) {
      const btn = el('button', '', r.label)
      btn.type = 'button'
      btn.setAttribute('aria-pressed', String(state.range === r.key))
      btn.addEventListener('click', () => {
        if (state.range === r.key) return
        state.range = r.key
        if (r.key === 'all' || r.key === '30d' || r.key === '7d') {
          state.trendRange = r.key
          state.hoveredTrendIdx = -1
        }
        if (state.activeProjectId) {
          void openProjectDetail(state.activeProjectId)
        }
        void loadDashboard(false)
      })
      rangeSeg.append(btn)
    }
    append(head, tabs, rangeSeg)
    pad.append(head)

    // If project detail is open, render detail drawer inside main card
    if (state.distTab === 'projects' && state.activeProjectId) {
      pad.append(renderProjectDetailInline())
      card.append(pad)
      return card
    }

    if (state.distTab === 'projects') {
      const projects = Array.isArray(data.projects) ? data.projects : []
      if (projects.length === 0) {
        pad.append(el('div', 'empty-state', '当前时间范围内暂无项目消耗记录'))
        card.append(pad)
        return card
      }

      const topSegs = projects.slice(0, 6).map((p, idx) => ({
        value: p.totalTokens,
        svgClass: svgColorClass(idx),
        title: `${p.projectName} · ${fmtPct(p.sharePct)} (${fmtTokens(p.totalTokens)})`,
        dim: Boolean(state.highlightedProject && state.highlightedProject !== p.projectKey),
        active: state.highlightedProject === p.projectKey,
        onClick: () => toggleHighlight(p.projectKey)
      }))
      const restTok = projects.slice(6).reduce((s, p) => s + p.totalTokens, 0)
      if (restTok > 0) {
        topSegs.push({
          value: restTok,
          svgClass: 'svg-c-slate',
          title: `其他项目 · ${fmtTokens(restTok)}`
        })
      }
      pad.append(createSvgRail(topSegs, { height: 11, className: 'rail-svg hero-rail', total: Math.max(1, kpi.totalTokens) }))

      const DEFAULT_VISIBLE_PROJECTS = 5
      const hasOverflow = projects.length > DEFAULT_VISIBLE_PROJECTS
      const visibleProjects = hasOverflow && !state.projectsExpanded
        ? projects.slice(0, DEFAULT_VISIBLE_PROJECTS)
        : projects

      const list = el('div', 'proj-list')
      visibleProjects.forEach((p, idx) => {
        const row = el('div', `proj-row ${colorIdxClass(idx)}`)
        if (state.highlightedProject) {
          row.classList.add(state.highlightedProject === p.projectKey ? 'active' : 'dim')
        }

        const mainBtn = el('button', 'proj-main-btn')
        mainBtn.type = 'button'
        mainBtn.setAttribute('aria-pressed', String(state.highlightedProject === p.projectKey))
        const badge = el('span', 'proj-badge')
        badge.append(createProjGlyph(idx))

        const textWrap = el('span', 'proj-text')
        textWrap.append(el('b', 'proj-name', p.projectName))

        const topModels = Array.isArray(p.topModels) ? p.topModels : []
        if (topModels.length > 0) {
          const chips = el('div', 'mchips')
          topModels.slice(0, 3).forEach((m, mi) => {
            chips.append(el('span', mi === 0 ? 'mchip top' : 'mchip', `${m.label} ${m.sharePct}%`))
          })
          textWrap.append(chips)
        }
        append(mainBtn, badge, textWrap)
        mainBtn.addEventListener('click', () => toggleHighlight(p.projectKey))

        const num = el('span', 'row-num tabular', fmtTokens(p.totalTokens))
        const pct = el('span', 'row-pct tabular', Math.round(p.sharePct) + '%')
        const go = el('button', 'go-btn', '›')
        go.type = 'button'
        go.setAttribute('aria-label', `${p.projectName} 详情`)
        go.addEventListener('click', () => {
          void openProjectDetail(p.projectKey)
        })

        append(row, mainBtn, num, pct, go)
        list.append(row)
      })
      pad.append(list)

      if (hasOverflow) {
        const hiddenCount = projects.length - DEFAULT_VISIBLE_PROJECTS
        const toggleBtn = el(
          'button',
          'expand-projects-btn',
          state.projectsExpanded ? '收起长尾项目 ▴' : `展开其余 ${hiddenCount} 个项目 ▾`
        )
        toggleBtn.type = 'button'
        toggleBtn.setAttribute('aria-expanded', String(state.projectsExpanded))
        toggleBtn.addEventListener('click', () => {
          state.projectsExpanded = !state.projectsExpanded
          render()
        })
        pad.append(toggleBtn)
      }
    } else {
      const models = Array.isArray(data.modelDistribution) ? data.modelDistribution : []
      if (models.length === 0) {
        pad.append(el('div', 'empty-state', '当前时间范围内暂无模型分布记录'))
        card.append(pad)
        return card
      }

      const sortBar = el('div', 'model-sort-bar')
      const isCostMode = state.modelSortMode === 'cost'
      sortBar.append(
        el('span', 'muted-xs', isCostMode ? '按 API 估值倒序（含缓存折扣）' : '按净消耗 Token 倒序')
      )
      const sortSeg = el('div', 'seg')
      for (const sm of [
        { key: 'tokens', label: '按用量' },
        { key: 'cost', label: '按价格' }
      ]) {
        const sBtn = el('button', '', sm.label)
        sBtn.type = 'button'
        sBtn.setAttribute('aria-pressed', String(state.modelSortMode === sm.key))
        sBtn.addEventListener('click', () => {
          if (state.modelSortMode === sm.key) return
          state.modelSortMode = sm.key
          render()
        })
        sortSeg.append(sBtn)
      }
      sortBar.append(sortSeg)
      pad.append(sortBar)

      const sortedModels = [...models].sort((a, b) => {
        if (isCostMode) {
          const ca = Number(a.costUsd ?? a.actualUsd) || 0
          const cb = Number(b.costUsd ?? b.actualUsd) || 0
          return cb - ca
        }
        return (Number(b.netTokens || b.tokens) || 0) - (Number(a.netTokens || a.tokens) || 0)
      })

      const mTotal = isCostMode
        ? Math.max(0.0001, sortedModels.reduce((s, m) => s + (Number(m.costUsd ?? m.actualUsd) || 0), 0))
        : Math.max(1, sortedModels.reduce((s, m) => s + (m.netTokens || m.tokens), 0))
      const segs = sortedModels.slice(0, 6).map((m, idx) => {
        const costVal = Number(m.costUsd ?? m.actualUsd) || 0
        const costPct = Number(m.costSharePct) || 0
        const tokVal = m.netTokens || m.tokens
        return {
          value: isCostMode ? costVal : tokVal,
          svgClass: svgColorClass(idx),
          title: isCostMode
            ? `${m.model} · ${fmtUsd(costVal)} (${fmtPct(costPct)})`
            : `${m.model} · ${fmtPct(m.sharePct)}`
        }
      })
      pad.append(createSvgRail(segs, { height: 11, className: 'rail-svg hero-rail', total: mTotal }))

      const mList = el('div', 'model-list')
      sortedModels.forEach((m, idx) => {
        const costVal = Number(m.costUsd ?? m.actualUsd) || 0
        const costPct = Number(m.costSharePct) || 0
        const tokVal = m.netTokens || m.tokens
        const mr = el('div', `model-row ${colorIdxClass(idx)}`)
        const line = el('div', 'between')
        const lbl = el('span', 'flex-row')
        append(lbl, el('i', 'dot'), el('span', '', m.label), el('span', 'muted-xs', m.model !== m.label ? m.model : ''))

        const valStack = el('div', 'model-val-stack tabular')
        if (isCostMode) {
          valStack.append(el('b', 'row-num', `${fmtUsd(costVal)} · ${fmtPct(costPct)}`))
          valStack.append(el('span', 'model-sub-meta', `${fmtTokens(tokVal)} · ${fmtPct(m.sharePct)}`))
        } else {
          valStack.append(el('b', 'row-num', `${fmtTokens(tokVal)} · ${fmtPct(m.sharePct)}`))
          if (costVal > 0) {
            valStack.append(el('span', 'model-sub-meta', `估值 ${fmtUsd(costVal)}`))
          }
        }
        append(line, lbl, valStack)
        mr.append(line)
        mr.append(
          createSvgRail(
            [{ value: isCostMode ? costVal : tokVal, svgClass: svgColorClass(idx) }],
            { height: 7, className: 'rail-svg thin', compact: true, total: mTotal }
          )
        )
        mList.append(mr)
      })
      pad.append(mList)
    }

    card.append(pad)
    return card
  }

  /* ---------- 项目详情二级视图 ---------- */
  function renderProjectDetailInline() {
    const box = el('div', 'detail-box')
    const bar = el('div', 'between wrap-row')
    const backBtn = el('button', 'link-btn', '‹ 返回项目列表')
    backBtn.type = 'button'
    backBtn.addEventListener('click', closeProjectDetail)

    const actions = el('div', 'detail-actions')
    const hlBtn = el('button', 'action-btn', '联动高亮 5h')
    hlBtn.type = 'button'
    hlBtn.addEventListener('click', () => {
      state.highlightedProject = state.activeProjectId
      closeProjectDetail()
    })
    const openWsBtn = el('button', 'action-btn primary', '打开工作区 ↗')
    openWsBtn.type = 'button'
    openWsBtn.addEventListener('click', () => {
      void jumpToProject(state.activeProjectId, openWsBtn)
    })
    append(actions, hlBtn, openWsBtn)
    append(bar, backBtn, actions)
    box.append(bar)

    if (state.projectDetailLoading) {
      box.append(el('div', 'empty-state', '正在加载项目模型与对话明细…'))
      return box
    }
    if (state.projectDetailError || !state.projectDetail) {
      box.append(el('div', 'empty-state', state.projectDetailError || '暂无详情数据'))
      return box
    }

    const d = state.projectDetail
    box.append(el('h2', 'detail-title', `${d.projectName} · ${fmtTokens(d.totalTokens)} (${d.rangeLabel})`))

    if (Array.isArray(d.models) && d.models.length > 0) {
      const mTotal = Math.max(1, d.totalTokens)
      const mList = el('div', 'model-list')
      d.models.forEach((m, idx) => {
        const mr = el('div', `model-row ${colorIdxClass(idx)}`)
        const line = el('div', 'between')
        const lbl = el('span', 'flex-row')
        append(lbl, el('i', 'dot'), el('span', '', m.model))
        append(line, lbl, el('b', 'row-num tabular', `${fmtTokens(m.tokens)} · ${fmtPct(m.sharePct)}`))
        mr.append(line)
        mr.append(createSvgRail([{ value: m.tokens, svgClass: svgColorClass(idx) }], { height: 7, className: 'rail-svg thin', compact: true, total: mTotal }))
        mList.append(mr)
      })
      box.append(mList)
    }

    box.append(el('b', '', `${d.rangeLabel}对话 (${d.sessions.length})`))
    if (!d.sessions || d.sessions.length === 0) {
      box.append(el('div', 'empty-state', '暂无独立对话记录'))
      return box
    }

    const list = el('div', 'talk-list')
    for (const s of d.sessions) {
      const row = el('div', 'talk-row')
      const info = el('div', 'talk-info')
      info.append(el('div', 'talk-title', s.title))
      const meta = el('div', 'talk-meta tabular')
      append(
        meta,
        el('span', '', s.sourceLabel),
        el('span', '', s.model),
        el('span', '', `${fmtTokens(s.tokens)} (${fmtPct(s.sharePct)})`),
        el('span', '', `${s.turnCount} 轮`),
        el('span', '', fmtDateTimeShort(s.updatedAt))
      )
      info.append(meta)

      const goBtn = el('button', 'link-btn', '直达对话 ↗')
      goBtn.type = 'button'
      goBtn.addEventListener('click', () => {
        void jumpToSession(s.sessionKey, goBtn)
      })
      append(row, info, goBtn)
      list.append(row)
    }
    box.append(list)
    return box
  }

  /* ---------- 反重力 · 5 小时额度卡片 ---------- */
  function renderQuotasCard(data) {
    const card = el('section', 'card')
    const groups = Array.isArray(data.quotaGroups) ? data.quotaGroups : []
    const activeGroups = groups.filter((g) => !g.isDormant)
    const dormantGroups = groups.filter((g) => g.isDormant)

    // Pick recommended AGY account (highest remainingPct among active AGY accounts)
    const agyActive = activeGroups.filter((g) => g.provider === 'antigravity')
    const recPool = agyActive.length > 0 ? agyActive : activeGroups
    let bestGroup = null
    for (const g of recPool) {
      if (!bestGroup || g.minRemainingPct > bestGroup.minRemainingPct) {
        bestGroup = g
      }
    }

    function accountTitle(g) {
      if (!g) return ''
      if (state.privacyHideAccounts) {
        return g.maskedLabel || g.accountLabel.replace('AGY-', '反重力 ').replace('Codex-', 'Codex ')
      }
      return g.displayName || g.maskedLabel || g.accountLabel.replace('AGY-', '反重力 ').replace('Codex-', 'Codex ')
    }

    const head = el('div', 'between wrap-row')
    head.append(el('h2', 'card-h2', '反重力 · 5 小时额度'))
    const headRight = el('div', 'flex-row')
    if (bestGroup) {
      headRight.append(el('span', 'tag tabular', `推荐切 ${accountTitle(bestGroup)} · 余 ${Math.round(bestGroup.minRemainingPct)}%`))
    } else {
      headRight.append(el('span', 'tag tag-accent', `活跃 ${activeGroups.length} 号`))
    }
    const privacyBtn = el(
      'button',
      state.privacyHideAccounts ? 'privacy-btn is-on' : 'privacy-btn',
      state.privacyHideAccounts ? '隐私隐藏中' : '隐私隐藏'
    )
    privacyBtn.type = 'button'
    privacyBtn.setAttribute('aria-pressed', String(state.privacyHideAccounts))
    privacyBtn.setAttribute('aria-label', '切换账号名隐私隐藏')
    privacyBtn.addEventListener('click', () => {
      state.privacyHideAccounts = !state.privacyHideAccounts
      try {
        localStorage.setItem('tmp:privacyHide', state.privacyHideAccounts ? '1' : '0')
      } catch {}
      render()
    })
    headRight.append(privacyBtn)
    head.append(headRight)
    card.append(head)

    if (state.highlightedProject) {
      const matched = data.projects.find((p) => p.projectKey === state.highlightedProject)
      const fBar = el('div', 'filter-bar')
      fBar.append(el('span', '', `${matched ? matched.projectName : state.highlightedProject} · 占各账号总额度`))
      const clr = el('button', 'link-btn', '清除 ×')
      clr.type = 'button'
      clr.addEventListener('click', () => {
        state.highlightedProject = null
        render()
      })
      fBar.append(clr)
      card.append(fBar)
    }

    if (groups.length === 0) {
      card.append(el('div', 'empty-state', '未检测到 5 小时额度采样序列'))
      return card
    }

    function renderGroup(g) {
      const block = el('div', 'account-block')
      const top = el('div', 'between')
      const left = el('div', 'flex-row')
      const pct = Math.round(g.peakUsedPct)
      const isBest = Boolean(bestGroup && bestGroup.accountGroupKey === g.accountGroupKey && !g.isDormant)
      const displayName = accountTitle(g)
      left.append(el('b', '', displayName))
      const pctClass = g.isDormant ? '' : pct >= 80 ? 'pct-hot' : isBest ? 'pct-best' : 'pct-mid'
      left.append(el('strong', `account-pct tabular ${pctClass}`, `${pct}%`))
      if (g.isCurrentAccount) {
        left.append(el('span', 'pill-mini pill-current', '当前使用'))
      }
      if (g.isDormant) {
        left.append(el('span', 'pill-mini pill-muted', '已重置/沉睡'))
      } else if (pct >= 80) {
        left.append(el('span', 'pill-mini pill-hot', '快见底'))
      } else if (isBest) {
        left.append(el('span', 'pill-mini pill-best', '推荐切此号'))
      } else {
        left.append(el('span', 'pill-mini pill-mid', '半血'))
      }

      const firstBucket = g.buckets[0]
      const timeText = firstBucket ? fmtCountdown(firstBucket.resetInMs, firstBucket.resetPassed) : ''
      append(top, left, el('time', 'muted-xs tabular', timeText))
      block.append(top)

      for (const b of g.buckets) {
        const bWrap = el('div', 'bucket-sub')
        if (g.buckets.length > 1) {
          const bHead = el('div', 'between muted-xs tabular')
          append(bHead, el('span', '', b.bucketLabel), el('span', '', `已用 ${Math.round(b.usedPct)}% · 剩 ${Math.round(b.remainingPct)}%`))
          bWrap.append(bHead)
        }

        const segs = b.segments.map((seg) => {
          const c = colorClassForProject(seg.projectKey, data.projects)
          const isMatch = state.highlightedProject === seg.projectKey
          return {
            value: seg.pct,
            svgClass: c.svg,
            dim: Boolean(state.highlightedProject && !isMatch),
            active: isMatch,
            estimated: seg.mode === 'estimated',
            title: `${seg.projectName} · +${seg.pct.toFixed(1)}% (${seg.mode === 'exact' ? '精确' : seg.mode === 'estimated' ? '估算' : '未归类'})`,
            onClick: seg.projectKey !== '__unattributed__' ? () => toggleHighlight(seg.projectKey) : null
          }
        })
        bWrap.append(createSvgRail(segs, { height: 8, className: 'rail-svg thin', compact: true, total: Math.max(100, b.usedPct) }))

        const leg = el('div', 'legend tabular')
        const modeTxt = b.modeSummary === 'exact' ? '精确' : b.modeSummary === 'estimated' ? '估算' : '未归类'
        leg.append(el('span', '', modeTxt))
        for (const seg of b.segments.slice(0, 5)) {
          if (state.highlightedProject && state.highlightedProject !== seg.projectKey) continue
          const c = colorClassForProject(seg.projectKey, data.projects)
          const item = el('span', c.css)
          append(item, el('i', 'dot'), document.createTextNode(`${shortProjectLabel(seg.projectName)} ${Math.round(seg.pct)}%`))
          leg.append(item)
        }
        if (state.highlightedProject && !b.segments.some((s) => s.projectKey === state.highlightedProject)) {
          leg.append(el('span', '', '该项目未占用'))
        }
        bWrap.append(leg)
        block.append(bWrap)
      }
      return block
    }

    if (activeGroups.length > 0) {
      for (const g of activeGroups) card.append(renderGroup(g))
    } else {
      card.append(el('div', 'empty-state', '当前暂无活跃 5h 额度账号'))
    }

    if (dormantGroups.length > 0) {
      const drawer = el('details', 'dormant-drawer')
      drawer.append(el('summary', '', `已重置 / 沉睡槽位 (${dormantGroups.length} 个账号)`))
      for (const g of dormantGroups) drawer.append(renderGroup(g))
      card.append(drawer)
    }

    return card
  }

  /* ---------- 消费趋势卡片（全量 / 净消耗放大，纯 SVG 零闪烁） ---------- */
  function renderTrendCard(data) {
    const card = el('section', 'card')
    const head = el('div', 'between wrap-row')
    head.append(el('h2', 'card-h2', '消费趋势'))

    const controls = el('div', 'flex-row')
    const rangeSeg = el('div', 'seg')
    for (const r of [
      { key: '7d', label: '7天' },
      { key: '30d', label: '30天' },
      { key: 'all', label: '全部' }
    ]) {
      const btn = el('button', '', r.label)
      btn.type = 'button'
      btn.setAttribute('aria-pressed', String(state.trendRange === r.key))
      btn.addEventListener('click', () => {
        state.trendRange = r.key
        state.hoveredTrendIdx = -1
        render()
      })
      rangeSeg.append(btn)
    }

    const modeSeg = el('div', 'seg')
    for (const m of [
      { net: false, label: '全量' },
      { net: true, label: '净消耗放大' }
    ]) {
      const btn = el('button', '', m.label)
      btn.type = 'button'
      btn.setAttribute('aria-pressed', String(state.trendNetMode === m.net))
      btn.addEventListener('click', () => {
        state.trendNetMode = m.net
        render()
      })
      modeSeg.append(btn)
    }
    append(controls, rangeSeg, modeSeg)
    append(head, controls)
    card.append(head)

    const series =
      state.trendRange === 'all'
        ? (Array.isArray(data.trendAll) ? data.trendAll : [])
        : state.trendRange === '30d'
          ? data.trend30d
          : data.trend7d
    if (!Array.isArray(series) || series.length === 0) {
      card.append(el('div', 'empty-state', '暂无趋势数据'))
      return card
    }

    const netMode = state.trendNetMode
    const maxVal = Math.max(
      1,
      ...series.map((d) => (netMode ? (d.uncachedInput + d.output) : (d.cached + d.uncachedInput + d.output)))
    )

    // 固定高度摘要条（原地更新 textContent，零重排零闪烁）
    const summaryBar = el('div', 'trend-summary-bar tabular')
    const sumDay = el('b', '', '')
    const sumRight = el('div', 'trend-summary-right')
    const sumCache = el('span', 'flex-row')
    const sumCacheTxt = el('span', '', '')
    append(sumCache, el('i', 'dot svg-c-cache'), sumCacheTxt)
    const sumIn = el('span', 'flex-row')
    const sumInTxt = el('span', '', '')
    append(sumIn, el('i', 'dot svg-c-input'), sumInTxt)
    const sumOut = el('span', 'flex-row')
    const sumOutTxt = el('span', '', '')
    append(sumOut, el('i', 'dot svg-c-output'), sumOutTxt)
    append(sumRight, netMode ? null : sumCache, sumIn, sumOut)
    append(summaryBar, sumDay, sumRight)
    card.append(summaryBar)

    // SVG chart
    const w = 600
    const h = 110
    const padT = 8
    const padB = 4
    const plotH = h - padT - padB
    const slotW = w / Math.max(1, series.length)
    const barW = Math.max(4, Math.min(28, slotW * 0.64))

    const svg = svgEl('svg', {
      viewBox: `0 0 ${w} ${h}`,
      width: w,
      height: h,
      class: 'trend-svg',
      role: 'img',
      'aria-label': '消费趋势柱状图'
    })
    svg.append(svgEl('line', { x1: 0, y1: padT + plotH * 0.33, x2: w, y2: padT + plotH * 0.33, class: 'svg-c-track', stroke: 'var(--line)', 'stroke-width': 1 }))
    svg.append(svgEl('line', { x1: 0, y1: padT + plotH * 0.66, x2: w, y2: padT + plotH * 0.66, class: 'svg-c-track', stroke: 'var(--line)', 'stroke-width': 1 }))
    svg.append(svgEl('line', { x1: 0, y1: padT + plotH, x2: w, y2: padT + plotH, stroke: 'var(--line)', 'stroke-width': 1 }))

    const cols = []
    function updateFocus(activeIdx) {
      const idx = activeIdx >= 0 && series[activeIdx] ? activeIdx : series.length - 1
      const d = series[idx]
      state.hoveredTrendIdx = activeIdx
      cols.forEach((g, i) => {
        if (activeIdx >= 0) {
          g.classList.toggle('is-active', i === activeIdx)
          g.classList.toggle('is-dim', i !== activeIdx)
        } else {
          g.classList.toggle('is-active', i === series.length - 1)
          g.classList.remove('is-dim')
        }
      })
      sumDay.textContent = d ? d.day : '--'
      if (!netMode) sumCacheTxt.textContent = `缓存 ${fmtTokens(d.cached)}`
      sumInTxt.textContent = `未命中 ${fmtTokens(d.uncachedInput)}`
      sumOutTxt.textContent = `输出 ${fmtTokens(d.output)}`
    }

    series.forEach((d, idx) => {
      const xSlot = idx * slotW
      const xBar = xSlot + (slotW - barW) / 2
      const g = svgEl('g', {
        class: 'trend-col',
        tabindex: 0,
        role: 'button',
        'aria-label': `${d.day} 未命中 ${fmtTokens(d.uncachedInput)} 输出 ${fmtTokens(d.output)}`
      })
      g.append(svgEl('rect', { class: 'bar-hit', x: xSlot.toFixed(1), y: 0, width: slotW.toFixed(1), height: h, rx: 3 }))

      let curY = padT + plotH
      const stacks = netMode
        ? [
            { val: d.uncachedInput, cls: 'bar-seg svg-c-input' },
            { val: d.output, cls: 'bar-seg svg-c-output' }
          ]
        : [
            { val: d.cached, cls: 'bar-seg svg-c-cache' },
            { val: d.uncachedInput, cls: 'bar-seg svg-c-input' },
            { val: d.output, cls: 'bar-seg svg-c-output' }
          ]

      for (const st of stacks) {
        if (st.val <= 0) continue
        const segH = Math.max(2, (st.val / maxVal) * plotH)
        curY -= segH
        g.append(svgEl('rect', { class: st.cls, x: xBar.toFixed(1), y: Math.max(padT, curY).toFixed(1), width: barW.toFixed(1), height: segH.toFixed(1), rx: 1.5 }))
      }

      g.addEventListener('mouseenter', () => updateFocus(idx))
      g.addEventListener('focus', () => updateFocus(idx))
      g.addEventListener('click', () => updateFocus(idx))
      cols.push(g)
      svg.append(g)
    })
    svg.addEventListener('mouseleave', () => updateFocus(-1))
    card.append(svg)

    // X axis labels
    const axis = el('div', 'trend-axis tabular')
    const labelIdx = series.length <= 7
      ? series.map((_, i) => i)
      : [0, Math.floor(series.length * 0.25), Math.floor(series.length * 0.5), Math.floor(series.length * 0.75), series.length - 1]
    labelIdx.forEach((i) => axis.append(el('span', '', series[i].label)))
    card.append(axis)

    updateFocus(state.hoveredTrendIdx)
    return card
  }

  /* ---------- 当前会话精简卡 ---------- */
  function renderCurrentSessionCard(data) {
    const card = el('section', 'card')
    const sessions = Array.isArray(data.sessions) ? data.sessions : []
    if (sessions.length === 0) {
      card.append(el('h2', 'card-h2', '当前会话'))
      card.append(el('div', 'empty-state', '暂未读取到活跃会话记录'))
      return card
    }

    const cur = sessions.find((s) => s.key === state.selectedSessionKey) || sessions[0]
    const head = el('div', 'between wrap-row')
    head.append(el('h2', 'card-h2', '当前会话'))

    const rightTags = el('div', 'flex-row')
    if (!state.followFocused && data.defaultSessionKey) {
      const followBtn = el('button', 'action-btn', '回到当前窗口')
      followBtn.type = 'button'
      followBtn.addEventListener('click', () => {
        state.followFocused = true
        state.selectedSessionKey = data.defaultSessionKey
        render()
      })
      rightTags.append(followBtn)
    } else if (cur.isFocused) {
      rightTags.append(el('span', 'tag tag-accent', '当前窗口'))
    }
    rightTags.append(el('span', 'tag tabular', `本会话估值 ${fmtUsd(cur.actualUsd)}`))
    append(head, rightTags)
    card.append(head)

    // Session selector dropdown (top 10 Chinese titles)
    const select = el('select', 'session-select')
    select.setAttribute('aria-label', '选择活跃会话')
    for (const s of sessions) {
      const opt = document.createElement('option')
      opt.value = s.key
      const cumRate = typeof s.cumulativeHitRate === 'number' ? s.cumulativeHitRate : s.cacheHitRate
      const prefix = s.isFocused ? '[当前窗口] ' : ''
      opt.textContent = `${prefix}${s.title} · 整场 ${Math.round(cumRate)}%`
      if (s.key === cur.key) opt.selected = true
      select.append(opt)
    }
    select.addEventListener('change', () => {
      state.selectedSessionKey = select.value
      state.followFocused = select.value === data.defaultSessionKey && Boolean(data.hasFocusedMatch)
      render()
    })
    card.append(select)

    // Dual hit rates
    const latestRate = typeof cur.latestTurnHitRate === 'number' ? cur.latestTurnHitRate : null
    const cumRate = typeof cur.cumulativeHitRate === 'number' ? cur.cumulativeHitRate : cur.cacheHitRate
    const toneClass = (r) => (r === null ? '' : r >= 65 ? 'good' : r >= 30 ? 'mid' : 'bad')

    const duo = el('div', 'duo')
    const boxLatest = el('div', 'duo-box')
    append(boxLatest, el('small', '', '本轮缓存命中率'), el('b', `tabular ${toneClass(latestRate)}`, latestRate !== null ? fmtPct(latestRate) : '--'))
    const boxCum = el('div', 'duo-box')
    append(boxCum, el('small', '', '整场累计命中率'), el('b', `tabular ${toneClass(cumRate)}`, fmtPct(cumRate)))
    append(duo, boxLatest, boxCum)
    card.append(duo)

    // Live cache freshness countdown bar (pure DOM + SVG geometry, updated in-place every 1s)
    const ttlSec = Math.max(60, Math.min(3600, Number(data.cacheTtlSec) || 300))
    const lastMs = Number(cur.lastActivityMs || cur.updatedAtMs) || 0
    const ttlBar = el('div', 'ttl-bar')
    const ttlHead = el('div', 'ttl-head')
    const ttlMain = el('span', 'ttl-main tabular', '')
    const ttlSub = el('span', 'ttl-sub', '')
    ttlHead.append(ttlMain)
    const ttlSvg = svgEl('svg', { viewBox: '0 0 1000 5', width: 1000, height: 5, preserveAspectRatio: 'none', class: 'ttl-svg', 'aria-hidden': 'true' })
    ttlSvg.append(svgEl('rect', { x: 0, y: 0, width: 1000, height: 5, rx: 2.5, class: 'svg-c-track' }))
    const ttlFill = svgEl('rect', { x: 0, y: 0, width: 0, height: 5, rx: 2.5, class: 'svg-ttl-fresh' })
    ttlSvg.append(ttlFill)
    append(ttlBar, ttlHead, ttlSvg, ttlSub)
    card.append(ttlBar)

    function updateTtlBar() {
      if (!lastMs) {
        ttlBar.className = 'ttl-bar ttl-expired'
        ttlMain.textContent = '暂无最近活动时间'
        ttlSub.textContent = '再次对话将建立缓存上下文'
        ttlFill.setAttribute('width', '0')
        ttlFill.setAttribute('class', 'svg-ttl-expired')
        return
      }
      const elapsedSec = Math.max(0, Math.floor((Date.now() - lastMs) / 1000))
      const remainingSec = ttlSec - elapsedSec
      if (remainingSec > 60) {
        const mm = String(Math.floor(remainingSec / 60)).padStart(2, '0')
        const ss = String(remainingSec % 60).padStart(2, '0')
        const pctW = Math.max(20, Math.min(1000, Math.round((remainingSec / ttlSec) * 1000)))
        ttlBar.className = 'ttl-bar ttl-fresh'
        ttlMain.textContent = `缓存保鲜中 · 剩 ${mm}:${ss}`
        ttlSub.textContent = '此时间内续聊可继续复用缓存，避免重复计费'
        ttlFill.setAttribute('width', String(pctW))
        ttlFill.setAttribute('class', 'svg-ttl-fresh')
      } else if (remainingSec > 0) {
        const ss = String(remainingSec).padStart(2, '0')
        const pctW = Math.max(12, Math.min(1000, Math.round((remainingSec / ttlSec) * 1000)))
        ttlBar.className = 'ttl-bar ttl-warn'
        ttlMain.textContent = `缓存即将过期 · 剩 00:${ss}`
        ttlSub.textContent = '建议尽快发送下一轮，防止缓存失效白烧额度'
        ttlFill.setAttribute('width', String(pctW))
        ttlFill.setAttribute('class', 'svg-ttl-warn')
      } else {
        const overdueMin = Math.max(1, Math.floor(Math.abs(remainingSec) / 60))
        ttlBar.className = 'ttl-bar ttl-expired'
        ttlMain.textContent = `缓存可能已失效（已过 ${overdueMin} 分钟）`
        ttlSub.textContent = '再次对话将重新建立缓存上下文'
        ttlFill.setAttribute('width', '0')
        ttlFill.setAttribute('class', 'svg-ttl-expired')
      }
    }
    updateTtlBar()
    if (state.ttlTimer) clearInterval(state.ttlTimer)
    state.ttlTimer = setInterval(() => {
      if (!document.hidden && ttlBar.isConnected) {
        updateTtlBar()
      }
    }, 1_000)

    // 3 compact cumulative stats
    card.append(el('div', 'muted-xs', `整场累计 · ${cur.sourceLabel} · ${cur.model} · ${cur.turnCount} 轮`))
    const stats = el('div', 'stats-3 tabular')
    for (const st of [
      { label: '缓存输入', val: fmtTokens(cur.cumulative.cached) },
      { label: '未命中输入', val: fmtTokens(cur.cumulative.uncachedInput) },
      { label: '模型输出', val: fmtTokens(cur.cumulative.output) }
    ]) {
      const cell = el('div')
      append(cell, el('small', '', st.label), el('b', '', st.val))
      stats.append(cell)
    }
    card.append(stats)
    card.append(el('div', 'session-note', '第 1 轮冷启动会拉低整场均值；两项均按「缓存命中 ÷ (未命中 + 缓存命中 + 写入)」计算。'))
    return card
  }

  /* ---------- 主渲染 ---------- */
  function render() {
    const app = document.getElementById('app')
    if (!app) return
    const frag = document.createDocumentFragment()
    frag.append(renderTopbar())

    if (state.offline) {
      const card = el('section', 'card empty-state')
      card.append(el('p', '', '本看板为 100% 本地离线只读插件，请在 Orca 侧边栏面板中打开以查看真实数据。'))
      frag.append(card)
      app.replaceChildren(frag)
      return
    }

    if (state.loading && !state.data) {
      frag.append(el('section', 'card empty-state', '正在只读聚合本地用量与 5h 额度…'))
      app.replaceChildren(frag)
      return
    }

    if (state.error && !state.data) {
      const card = el('section', 'card empty-state')
      card.append(el('p', '', `读取数据失败：${state.error}`))
      frag.append(card)
      app.replaceChildren(frag)
      return
    }

    const data = state.data
    if (state.error && data) {
      const errBar = el('div', 'error-banner')
      errBar.setAttribute('role', 'alert')
      errBar.append(el('span', '', `刷新失败（展示上次缓存）：${state.error}`))
      const closeBtn = el('button', 'link-btn', '关闭')
      closeBtn.type = 'button'
      closeBtn.addEventListener('click', () => {
        state.error = null
        render()
      })
      errBar.append(closeBtn)
      frag.append(errBar)
    }

    if (data && Array.isArray(data.warnings) && data.warnings.length > 0) {
      const warn = el('div', 'warn-banner')
      warn.append(el('span', '', data.warnings.join(' · ')))
      frag.append(warn)
    }

    append(
      frag,
      renderMainCard(data),
      renderQuotasCard(data),
      renderTrendCard(data),
      renderCurrentSessionCard(data),
      el('footer', 'footer-note', '本地只读 · 零外链 · 严格脱敏 · 额度与项目看板 v2.1')
    )

    if (state.toast) {
      const toast = el('div', 'toast-bar')
      toast.setAttribute('role', 'status')
      toast.append(el('span', '', state.toast))
      const dismiss = el('button', 'link-btn', '知道了')
      dismiss.type = 'button'
      dismiss.addEventListener('click', () => {
        state.toast = null
        render()
      })
      toast.append(dismiss)
      frag.append(toast)
    }

    app.replaceChildren(frag)
  }

  function init() {
    try {
      const savedTheme = localStorage.getItem('tmp:theme')
      if (savedTheme && THEME_ORDER.includes(savedTheme)) {
        applyTheme(savedTheme)
      }
      if (localStorage.getItem('tmp:privacyHide') === '1') {
        state.privacyHideAccounts = true
      }
    } catch {}
    render()
    void loadDashboard(false)
    state.refreshTimer = setInterval(() => {
      if (!document.hidden && !state.offline) {
        void loadDashboard(false)
      }
    }, 20_000)
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true })
  } else {
    init()
  }
})()
