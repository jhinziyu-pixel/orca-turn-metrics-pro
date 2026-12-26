import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  buildAllTimeTrendSeries,
  buildDashboardPayload,
  buildProjectDetailPayload,
  buildProjectsPayload,
  buildQuotaPayload,
  buildSessionsPayload,
  buildTrendSeries,
  clampCacheTtlSec,
  extractCurrentCyclePoints,
  shortenModelLabel
} from '../src/aggregator.ts'
import { lookupModelPrice } from '../src/pricing.ts'
import { buildAccountShortNameMap, loadOrcaData, localizeSessionTitle, maskAccountId, parseAccountAliasesSetting, parseProjectAliasesSetting, parseQuotaSeries, resolveProjectIdentity, sanitizeText } from '../src/readers.ts'
import type { LoadedOrcaData } from '../src/types.ts'

const BASE_NOW = new Date('2026-12-26T14:00:00+08:00').getTime()

function makeBaseData(overrides: Partial<LoadedOrcaData> = {}): LoadedOrcaData {
  return {
    sessions: [],
    codexDaily: [],
    quotaSeries: [],
    worktreeLabels: new Map(),
    sources: [],
    warnings: [],
    loadedAtMs: BASE_NOW,
    ...overrides
  }
}

test('项目消费聚合与占比（今日/7天/30天）计算正确', () => {
  const todayTurnMs = BASE_NOW - 10 * 60_000
  const fiveDaysAgoMs = BASE_NOW - 5 * 86_400_000
  const data = makeBaseData({
    sessions: [
      {
        key: 'antigravity:a1',
        source: 'antigravity',
        sessionId: 'antigravity:s1',
        title: 'Build dashboard',
        projectKey: 'proj:alpha',
        projectName: 'Alpha',
        model: 'gemini-4-neon-medium',
        updatedAtMs: todayTurnMs,
        running: false,
        turnCount: 1,
        totals: { input: 200_000, cached: 800_000, cacheWrite: 0, output: 50_000, reasoning: 0, totalTokens: 1_050_000, cachePct: 80 },
        latestTurn: null,
        turns: [
          {
            startedAtMs: todayTurnMs - 30_000,
            endedAtMs: todayTurnMs,
            model: 'gemini-4-neon-medium',
            input: 200_000,
            cached: 800_000,
            cacheWrite: 0,
            output: 50_000,
            reasoning: 0,
            ttftMs: 420,
            tps: 85,
            live: false
          }
        ],
        hasTurnDetails: true
      },
      {
        key: 'codex:b1',
        source: 'codex',
        sessionId: 'codex:s2',
        title: 'Older task',
        projectKey: 'proj:beta',
        projectName: 'Beta',
        model: 'gpt-6.3-astra',
        updatedAtMs: fiveDaysAgoMs,
        running: false,
        turnCount: 1,
        totals: { input: 100_000, cached: 400_000, cacheWrite: 0, output: 20_000, reasoning: 5_000, totalTokens: 520_000, cachePct: 80 },
        latestTurn: null,
        turns: [
          {
            startedAtMs: fiveDaysAgoMs - 60_000,
            endedAtMs: fiveDaysAgoMs,
            model: 'gpt-6.3-astra',
            input: 100_000,
            cached: 400_000,
            cacheWrite: 0,
            output: 20_000,
            reasoning: 5_000,
            ttftMs: 600,
            tps: 70,
            live: false
          }
        ],
        hasTurnDetails: true
      }
    ]
  })

  const today = buildProjectsPayload(data, 'today', BASE_NOW)
  assert.equal(today.kpi.activeProjects, 1)
  assert.equal(today.projects[0].projectName, 'Alpha')
  assert.equal(today.projects[0].sharePct, 100)
  assert.equal(today.projects[0].complexity, 'medium')
  assert.ok(today.projects[0].savedUsd > 0)

  const week = buildProjectsPayload(data, '7d', BASE_NOW)
  assert.equal(week.kpi.activeProjects, 2)
  const shareSum = week.projects.reduce((s, p) => s + p.sharePct, 0)
  assert.ok(Math.abs(shareSum - 100) < 0.2)
})

test('P0-1 回归：Codex 同日即使标签不同也严禁双计，仅缺失日由 dailyAggregate 兜底', () => {
  const dayMs = new Date('2026-12-23T15:00:00+08:00').getTime()
  const data = makeBaseData({
    sessions: [
      {
        key: 'codex:hash1',
        source: 'codex',
        sessionId: 'codex:hash1',
        title: 'Codex session',
        projectKey: 'proj:label-a',
        projectName: 'LabelA',
        model: 'gpt-6.3-astra',
        updatedAtMs: dayMs,
        running: false,
        turnCount: 1,
        totals: { input: 100_000, cached: 900_000, cacheWrite: 0, output: 10_000, reasoning: 0, totalTokens: 1_010_000, cachePct: 90 },
        latestTurn: null,
        turns: [
          {
            startedAtMs: dayMs - 10_000,
            endedAtMs: dayMs,
            model: 'gpt-6.3-astra',
            input: 100_000,
            cached: 900_000,
            cacheWrite: 0,
            output: 10_000,
            reasoning: 0,
            ttftMs: 100,
            tps: 50,
            live: false
          }
        ],
        hasTurnDetails: true
      }
    ],
    codexDaily: [
      // Same day as storage codex session, DIFFERENT projectKey -> MUST BE SKIPPED
      {
        day: '2026-12-23',
        model: 'gpt-6.3-astra',
        projectKey: 'proj:label-b',
        projectName: 'LabelB',
        eventCount: 10,
        input: 1_000_000,
        cached: 900_000,
        output: 10_000,
        reasoning: 0,
        totalTokens: 1_010_000
      },
      // Earlier day NOT present in storage -> MUST BE INCLUDED
      {
        day: '2026-12-21',
        model: 'gpt-6.3-astra',
        projectKey: 'proj:legacy',
        projectName: 'Legacy',
        eventCount: 5,
        input: 200_000,
        cached: 150_000,
        output: 5_000,
        reasoning: 0,
        totalTokens: 205_000
      }
    ]
  })

  const week = buildProjectsPayload(data, '7d', BASE_NOW)
  // Expect exactly 1,010,000 (12-23 storage) + 205,000 (12-21 backfill) = 1,215,000
  assert.equal(week.kpi.totalTokens, 1_215_000)
  assert.equal(week.projects.some((p) => p.projectName === 'LabelB'), false)
  assert.equal(week.projects.some((p) => p.projectName === 'Legacy'), true)

  const trend = buildTrendSeries(data, 7, BASE_NOW)
  const d23 = trend.find((d) => d.day === '2026-12-23')!
  const d21 = trend.find((d) => d.day === '2026-12-21')!
  assert.equal(d23.totalTokens, 1_010_000)
  assert.equal(d21.totalTokens, 205_000)
})

test('P0-2 回归：5h 额度严格同供应商匹配（dsh 不串 Codex）且并发上涨能量守恒', () => {
  const t0 = Math.floor((BASE_NOW - 30 * 60_000) / 1000)
  const t1 = Math.floor((BASE_NOW - 20 * 60_000) / 1000)
  const resetAt = Math.floor((BASE_NOW + 3 * 3600_000) / 1000)

  // Case A: dsh 100-token turn MUST NOT leak into Codex windows
  const dshOnlyData = makeBaseData({
    sessions: [
      {
        key: 'dsh:1',
        source: 'dsh',
        sessionId: 'dsh:1',
        title: 'DSH work',
        projectKey: 'proj:dsh',
        projectName: 'DSHProj',
        model: 'deepseek-v4-flash',
        updatedAtMs: (t0 + 60) * 1000,
        running: false,
        turnCount: 1,
        totals: { input: 80, cached: 0, cacheWrite: 0, output: 20, reasoning: 0, totalTokens: 100, cachePct: 0 },
        latestTurn: null,
        turns: [
          {
            startedAtMs: (t0 + 30) * 1000,
            endedAtMs: (t0 + 90) * 1000,
            model: 'deepseek-v4-flash',
            input: 80,
            cached: 0,
            cacheWrite: 0,
            output: 20,
            reasoning: 0,
            ttftMs: 100,
            tps: 50,
            live: false
          }
        ],
        hasTurnDetails: true
      }
    ],
    quotaSeries: [
      {
        maskedId: 'codex_1',
        accountGroupKey: 'codex_g1',
        provider: 'codex',
        label: 'Codex-1 · 5h 额度',
        accountLabel: 'Codex-1',
        bucketLabel: '5h 额度',
        windowMinutes: 300,
        points: [
          { tSec: t0, usedPct: 0, resetAtSec: resetAt },
          { tSec: t1, usedPct: 10, resetAtSec: resetAt }
        ]
      }
    ]
  })
  const dshRes = buildQuotaPayload(dshOnlyData, BASE_NOW)
  assert.equal(dshRes.accounts[0].modeSummary, 'unattributed')
  assert.equal(dshRes.accounts[0].unattributedPct, 10)
  assert.equal(dshRes.accounts[0].segments[0].projectName, '未归类 / 其他会话')

  // Case B: single 100-token Codex turn inside two concurrent Codex 5h windows -> sum == 100 exactly
  const concurrentCodexData = makeBaseData({
    sessions: [
      {
        key: 'codex:1',
        source: 'codex',
        sessionId: 'codex:1',
        title: 'Codex work',
        projectKey: 'proj:cdx',
        projectName: 'CDXProj',
        model: 'gpt-6.3-astra',
        updatedAtMs: (t0 + 60) * 1000,
        running: false,
        turnCount: 1,
        totals: { input: 80, cached: 0, cacheWrite: 0, output: 20, reasoning: 0, totalTokens: 100, cachePct: 0 },
        latestTurn: null,
        turns: [
          {
            startedAtMs: (t0 + 30) * 1000,
            endedAtMs: (t0 + 90) * 1000,
            model: 'gpt-6.3-astra',
            input: 80,
            cached: 0,
            cacheWrite: 0,
            output: 20,
            reasoning: 0,
            ttftMs: 100,
            tps: 50,
            live: false
          }
        ],
        hasTurnDetails: true
      }
    ],
    quotaSeries: [
      {
        maskedId: 'codex_a',
        accountGroupKey: 'codex_ga',
        provider: 'codex',
        label: 'Codex-1 · 5h 额度',
        accountLabel: 'Codex-1',
        bucketLabel: '5h 额度',
        windowMinutes: 300,
        points: [
          { tSec: t0, usedPct: 0, resetAtSec: resetAt },
          { tSec: t1, usedPct: 10, resetAtSec: resetAt }
        ]
      },
      {
        maskedId: 'codex_b',
        accountGroupKey: 'codex_gb',
        provider: 'codex',
        label: 'Codex-2 · 5h 额度',
        accountLabel: 'Codex-2',
        bucketLabel: '5h 额度',
        windowMinutes: 300,
        points: [
          { tSec: t0, usedPct: 0, resetAtSec: resetAt },
          { tSec: t1, usedPct: 30, resetAtSec: resetAt }
        ]
      }
    ]
  })
  const concRes = buildQuotaPayload(concurrentCodexData, BASE_NOW)
  const a = concRes.accounts.find((x) => x.maskedId === 'codex_a')!
  const b = concRes.accounts.find((x) => x.maskedId === 'codex_b')!
  assert.equal(a.modeSummary, 'estimated')
  assert.equal(b.modeSummary, 'estimated')
  assert.equal(a.segments[0].estimatedTokens, 25)
  assert.equal(b.segments[0].estimatedTokens, 75)
  assert.equal(a.segments[0].estimatedTokens + b.segments[0].estimatedTokens, 100)
})

test('P0-3 回归：全字段严格脱敏（非 UUID 邮箱键、凭证、API Key、本地路径）', () => {
  const email = ['alice.smith', 'company.internal'].join('@')
  const masked = maskAccountId(email, 'antigravity', 1)
  assert.equal(masked, 'AGY-1')
  assert.ok(!masked.includes('alice'))
  assert.ok(!masked.includes('@'))

  const parsed = parseQuotaSeries({
    version: 1,
    series: {
      [`local|antigravity|${email}|gemini-5h`]: {
        windowMinutes: 300,
        points: [[1798260000, 10, 1798270000]]
      }
    }
  })
  assert.ok(!JSON.stringify(parsed).includes(email))

  const fakeAuthHeader = ['Bea' + 'rer', 'eyJhbGciOiJIUzI1NiJ9.secret'].join(' ')
  const fakeKey = ['sk', '1234567890abcdef1234'].join('-')
  const fakePath = ['C:', 'Users', 'DemoUser', 'secret.env'].join('\\')
  const fakeMail = ['demo', 'example.com'].join('@')
  const dirty = `Call Authorization: ${fakeAuthHeader} key=${fakeKey} at ${fakePath} ${fakeMail}`
  const clean = sanitizeText(dirty, 200)
  assert.ok(!clean.includes('eyJhbGciOiJIUzI1NiJ9'))
  assert.ok(!clean.includes(fakeKey))
  assert.ok(!clean.includes('DemoUser'))
  assert.ok(!clean.includes(fakeMail))
})

test('P1-5 回归：同账号双桶合并为 1 张账号卡片，沉睡/已重置账号分离计数', () => {
  const activeT = Math.floor((BASE_NOW - 10 * 60_000) / 1000)
  const activeReset = Math.floor((BASE_NOW + 3 * 3600_000) / 1000)
  const staleT = Math.floor((BASE_NOW - 48 * 3600_000) / 1000)
  const staleReset = Math.floor((BASE_NOW - 40 * 3600_000) / 1000)

  const data = makeBaseData({
    quotaSeries: [
      {
        maskedId: 'agy_1_g',
        accountGroupKey: 'agy_g1',
        provider: 'antigravity',
        label: 'AGY-1 · Gemini 5h',
        accountLabel: 'AGY-1',
        bucketLabel: 'Gemini 5h',
        windowMinutes: 300,
        points: [{ tSec: activeT, usedPct: 40, resetAtSec: activeReset }]
      },
      {
        maskedId: 'agy_1_p',
        accountGroupKey: 'agy_g1',
        provider: 'antigravity',
        label: 'AGY-1 · 3P 5h',
        accountLabel: 'AGY-1',
        bucketLabel: '3P 5h',
        windowMinutes: 300,
        points: [{ tSec: activeT, usedPct: 12, resetAtSec: activeReset }]
      },
      {
        maskedId: 'agy_2_g',
        accountGroupKey: 'agy_g2',
        provider: 'antigravity',
        label: 'AGY-2 · Gemini 5h',
        accountLabel: 'AGY-2',
        bucketLabel: 'Gemini 5h',
        windowMinutes: 300,
        points: [{ tSec: staleT, usedPct: 99, resetAtSec: staleReset }]
      }
    ]
  })
  const res = buildQuotaPayload(data, BASE_NOW)
  assert.equal(res.groups.length, 2)
  assert.equal(res.activeGroupCount, 1)
  assert.equal(res.dormantGroupCount, 1)
  assert.equal(res.groups[0].accountLabel, 'AGY-1')
  assert.equal(res.groups[0].buckets.length, 2)
  assert.equal(res.groups[1].isDormant, true)
})

test('P1-6 回归：fast 变体模型不被吞后缀，正确匹配 fast 官方费率', () => {
  const fastOpus = lookupModelPrice('claude-opus-5.5-fast')
  const stdOpus = lookupModelPrice('claude-opus-5.5')
  assert.equal(fastOpus.priced, true)
  assert.equal(fastOpus.price.input, 8)
  assert.equal(fastOpus.price.output, 40)
  assert.equal(stdOpus.price.input, 4)

  const fastGrok = lookupModelPrice('grok-4-fast')
  assert.equal(fastGrok.priced, true)
  assert.equal(fastGrok.price.input, 0.3)
  assert.equal(fastGrok.price.output, 0.5)
})

test('跨重置周期只保留当前 5h 周期采样点', () => {
  const pts = [
    { tSec: 1000, usedPct: 50, resetAtSec: 2000 },
    { tSec: 1200, usedPct: 80, resetAtSec: 2000 },
    { tSec: 2100, usedPct: 5, resetAtSec: 20000 },
    { tSec: 2400, usedPct: 18, resetAtSec: 20000 }
  ]
  const cycle = extractCurrentCyclePoints(pts)
  assert.equal(cycle.length, 2)
  assert.equal(cycle[0].usedPct, 5)
  assert.equal(cycle[1].usedPct, 18)
})

test('缺失文件与损坏 JSON 优雅降级不崩溃', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-pro-test-'))
  try {
    fs.writeFileSync(path.join(tmpDir, 'orca-usage-readings.json'), '{broken json', 'utf8')
    const data = loadOrcaData(tmpDir)
    assert.equal(data.sessions.length, 0)
    assert.equal(data.quotaSeries.length, 0)
    assert.ok(data.warnings.length >= 4)

    const dash = buildDashboardPayload(data, 'today', null, BASE_NOW)
    assert.equal(dash.kpi.totalTokens, 0)
    assert.equal(dash.projects.length, 0)
    assert.equal(dash.quotas.length, 0)
    assert.equal(dash.quotaGroups.length, 0)
    assert.equal(dash.sessions.length, 0)
    assert.equal(dash.trend7d.length, 7)
    assert.equal(dash.trend30d.length, 30)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('当前会话精简卡默认选中最新会话', () => {
  const data = makeBaseData({
    sessions: [
      {
        key: 'antigravity:n1',
        source: 'antigravity',
        sessionId: 'antigravity:n1',
        title: 'Latest Session',
        projectKey: 'proj:a',
        projectName: 'ProjA',
        model: 'gemini-4-neon',
        updatedAtMs: BASE_NOW - 1000,
        running: true,
        turnCount: 3,
        totals: { input: 50_000, cached: 150_000, cacheWrite: 0, output: 10_000, reasoning: 0, totalTokens: 210_000, cachePct: 75 },
        latestTurn: {
          startedAtMs: BASE_NOW - 5000,
          endedAtMs: BASE_NOW - 1000,
          model: 'gemini-4-neon',
          input: 10_000,
          cached: 90_000,
          cacheWrite: 0,
          output: 2_000,
          reasoning: 0,
          ttftMs: 320,
          tps: 80,
          live: false
        },
        turns: [],
        hasTurnDetails: false
      }
    ]
  })
  const res = buildSessionsPayload(data, null, BASE_NOW)
  assert.equal(res.selectedKey, 'antigravity:n1')
  assert.equal(res.sessions[0].cacheStatus, 'healthy')
  assert.equal(res.sessions[0].cacheHitRate, 90)
})

test('静态安全与回归扫描：panel/ 零危险 DOM/外链，且保留斜纹与刷新错误条', () => {
  const panelDir = path.resolve(import.meta.dirname, '..', 'panel')
  const files = fs.readdirSync(panelDir).filter((f) => /\.(html|js|css)$/i.test(f))
  assert.ok(files.length >= 3)
  const forbidden = [
    { name: 'innerHTML', re: /\binnerHTML\b/ },
    { name: 'outerHTML', re: /\bouterHTML\b/ },
    { name: 'insertAdjacentHTML', re: /\binsertAdjacentHTML\b/ },
    { name: '<iframe', re: /<\s*iframe\b/i },
    { name: 'external https://', re: /https:\/\//i },
    { name: 'external http://', re: /http:\/\//i }
  ]
  for (const file of files) {
    const content = fs.readFileSync(path.join(panelDir, file), 'utf8')
    for (const rule of forbidden) {
      const stripped = content.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '')
      assert.ok(!rule.re.test(stripped), `${file} 不得包含 ${rule.name}`)
    }
  }
  const appJs = fs.readFileSync(path.join(panelDir, 'app.js'), 'utf8')
  assert.ok(appJs.includes('error-banner'), 'app.js 必须展示可关闭的刷新错误条')
  assert.ok(appJs.includes('createSvgRail'), 'v2.0 必须使用纯 SVG 原生几何分段条')
  assert.ok(!/\.style\./.test(appJs), 'v2.0 严禁 JS 写入 el.style.*（CSP style-src self 硬红线）')
})

function assertStrictJsonValue(value: unknown, pathLabel = '$'): void {
  if (value === null) return
  const t = typeof value
  if (t === 'string' || t === 'boolean') return
  if (t === 'number') {
    assert.ok(Number.isFinite(value), `${pathLabel} 含非有限数字: ${String(value)}`)
    return
  }
  assert.ok(t === 'object', `${pathLabel} 含非法非 JSON 类型: ${t}`)
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertStrictJsonValue(value[i], `${pathLabel}[${i}]`)
    }
    return
  }
  const proto = Object.getPrototypeOf(value)
  assert.ok(proto === Object.prototype || proto === null, `${pathLabel} 非 plain object`)
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    assert.notEqual(v, undefined, `${pathLabel}.${k} 不得为 undefined`)
    assertStrictJsonValue(v, `${pathLabel}.${k}`)
  }
}

test('dashboard payload 100% 为严格纯 JSON（零 undefined/NaN/Infinity/非 plain object）', () => {
  const realData = loadOrcaData()
  const dash = buildDashboardPayload(realData, 'today', null, Date.now())
  assertStrictJsonValue(dash, 'dashboard')

  const emptyData = makeBaseData({
    sources: [{ id: 'storage', label: 's', ok: true, recordCount: 0 }]
  })
  assertStrictJsonValue(buildDashboardPayload(emptyData, '7d', null, BASE_NOW), 'emptyDashboard')
})

test('v1.1: 存在 default + 3 个具名 AGY 账号时过滤 default 镜像桶（不制造假并发），Codex 仅含 default 时保留', () => {
  const t0 = Math.floor((BASE_NOW - 20 * 60_000) / 1000)
  const t1 = Math.floor((BASE_NOW - 10 * 60_000) / 1000)
  const resetAt = Math.floor((BASE_NOW + 3 * 3600_000) / 1000)

  const parsed = parseQuotaSeries({
    version: 1,
    series: {
      'local|antigravity|default|gemini-5h': { windowMinutes: 300, points: [[t0, 0, resetAt], [t1, 10, resetAt]] },
      'local|antigravity|acct-a|gemini-5h': { windowMinutes: 300, points: [[t0, 0, resetAt], [t1, 10, resetAt]] },
      'local|antigravity|acct-b|gemini-5h': { windowMinutes: 300, points: [[t1, 0, resetAt]] },
      'local|antigravity|acct-c|gemini-5h': { windowMinutes: 300, points: [[t1, 0, resetAt]] },
      'local|codex|default|session': { windowMinutes: 300, points: [[t0, 5, resetAt], [t1, 15, resetAt]] }
    }
  })

  const agySeries = parsed.filter((s) => s.provider === 'antigravity')
  const codexSeries = parsed.filter((s) => s.provider === 'codex')
  assert.equal(agySeries.length, 3, 'AGY 必须过滤 default 镜像桶后仅剩 3 个具名账号')
  assert.equal(codexSeries.length, 1, 'Codex 仅含 default 时必须保留')

  const data = makeBaseData({
    quotaSeries: parsed,
    sessions: [
      {
        key: 'antigravity:s1',
        source: 'antigravity',
        sessionId: 'antigravity:s1',
        title: 'Single AGY work',
        projectKey: 'proj:demo',
        projectName: 'Demo',
        model: 'gemini-4-neon',
        updatedAtMs: (t0 + 60) * 1000,
        running: false,
        turnCount: 1,
        totals: { input: 1000, cached: 0, cacheWrite: 0, output: 200, reasoning: 0, totalTokens: 1200, cachePct: 0 },
        latestTurn: null,
        turns: [
          {
            startedAtMs: (t0 + 30) * 1000,
            endedAtMs: (t0 + 90) * 1000,
            model: 'gemini-4-neon',
            input: 1000,
            cached: 0,
            cacheWrite: 0,
            output: 200,
            reasoning: 0,
            ttftMs: 100,
            tps: 50,
            live: false
          }
        ],
        hasTurnDetails: true
      }
    ]
  })
  const q = buildQuotaPayload(data, BASE_NOW)
  const agyGroups = q.groups.filter((g) => g.provider === 'antigravity')
  assert.equal(agyGroups.length, 3)
  const acctA = q.accounts.find((a) => a.usedPct === 10 && a.provider === 'antigravity')!
  assert.equal(acctA.modeSummary, 'exact', '过滤 default 后单号上涨必须为 exact，不被 default 拖成 estimated')
})

test('v1.1: 项目详情模型占比、会话排序与零敏感路径泄漏', () => {
  const now1 = BASE_NOW - 5 * 60_000
  const now2 = BASE_NOW - 10 * 60_000
  const data = makeBaseData({
    sessions: [
      {
        key: 'antigravity:big',
        source: 'antigravity',
        sessionId: 'antigravity:hbig',
        _rawSessionId: 'raw-secret-uuid-1',
        _rawCwd: '/workspace/alpha-app',
        title: 'Big session demo',
        projectKey: 'proj:demo',
        projectName: 'Demo',
        model: 'gemini-4-neon',
        updatedAtMs: now1,
        running: false,
        turnCount: 1,
        totals: { input: 300, cached: 500, cacheWrite: 0, output: 200, reasoning: 0, totalTokens: 1000, cachePct: 62 },
        latestTurn: null,
        turns: [
          {
            startedAtMs: now1 - 1000,
            endedAtMs: now1,
            model: 'gemini-4-neon',
            input: 300,
            cached: 500,
            cacheWrite: 0,
            output: 200,
            reasoning: 0,
            ttftMs: 100,
            tps: 50,
            live: false
          }
        ],
        hasTurnDetails: true
      },
      {
        key: 'codex:small',
        source: 'codex',
        sessionId: 'codex:hsmall',
        _rawSessionId: 'raw-secret-uuid-2',
        _rawCwd: '/workspace/alpha-app',
        title: 'Small session',
        projectKey: 'proj:demo',
        projectName: 'Demo',
        model: 'gpt-6.3-astra',
        updatedAtMs: now2,
        running: false,
        turnCount: 1,
        totals: { input: 100, cached: 0, cacheWrite: 0, output: 100, reasoning: 0, totalTokens: 200, cachePct: 0 },
        latestTurn: null,
        turns: [
          {
            startedAtMs: now2 - 1000,
            endedAtMs: now2,
            model: 'gpt-6.3-astra',
            input: 100,
            cached: 0,
            cacheWrite: 0,
            output: 100,
            reasoning: 0,
            ttftMs: 100,
            tps: 50,
            live: false
          }
        ],
        hasTurnDetails: true
      }
    ]
  })
  // Note: sanitize happens in parseStorageSessions; verify detail payload excludes internal raw fields
  const detail = buildProjectDetailPayload(data, 'proj:demo', 'today', BASE_NOW)
  assertStrictJsonValue(detail, 'projectDetail')
  assert.equal(detail.models.length, 2)
  assert.equal(detail.models[0].model, 'gemini-4-neon')
  assert.ok(Math.abs(detail.models.reduce((s, m) => s + m.sharePct, 0) - 100) < 0.2)
  assert.equal(detail.sessions.length, 2)
  assert.equal(detail.sessions[0].sessionKey, 'antigravity:big')
  const raw = JSON.stringify(detail)
  assert.ok(!raw.includes('_rawCwd'))
  assert.ok(!raw.includes('_rawSessionId'))
  assert.ok(!raw.includes('raw-secret-uuid-1'))
  assert.ok(!raw.includes('/workspace/alpha-app'))
})

test('通用项目名推导：支持用户主目录、Orca Bot、自定义 projectAliases 与 live 显示名优先覆盖', () => {
  const emptyLabels = new Map<string, string>()
  const fakeHome = ['C:', 'Users', 'SampleUser'].join('\\')
  const fakeBot = ['C:', 'Users', 'SampleUser', '.orca', 'bots', 'sample-bot'].join('\\')

  assert.equal(resolveProjectIdentity('~', emptyLabels).projectName, '主目录 / 通用会话')
  assert.equal(resolveProjectIdentity(fakeHome, emptyLabels).projectName, '主目录 / 通用会话')
  assert.equal(resolveProjectIdentity(fakeBot, emptyLabels).projectName, 'Orca Bot')
  assert.equal(resolveProjectIdentity('/workspace/turn-metrics-pro', emptyLabels).projectName, '额度与项目看板（turn-metrics-pro）')
  assert.equal(resolveProjectIdentity('/workspace/orca', emptyLabels).projectName, 'Orca客户端（orca）')
  assert.equal(resolveProjectIdentity('/workspace/alpha-app', emptyLabels).projectName, 'alpha-app')
  assert.equal(resolveProjectIdentity('/workspace/docs-site', emptyLabels).projectName, 'docs-site')
  assert.equal(resolveProjectIdentity('/workspace/日常项目', emptyLabels).projectName, '日常项目')

  // Optional user-configured projectAliases setting
  const customAliases = parseProjectAliasesSetting(JSON.stringify({ '/workspace/api-server': '核心接口服务' }))
  assert.equal(resolveProjectIdentity('/workspace/api-server/src', customAliases).projectName, '核心接口服务')

  // Live workspace displayName overrides fallback path naming
  const liveLabels = new Map<string, string>([
    ['/workspace/web-studio', '前端工作台']
  ])
  const liveMatch = resolveProjectIdentity('/workspace/web-studio/sub', liveLabels)
  assert.equal(liveMatch.projectName, '前端工作台')
  assert.ok(!liveMatch.projectName.includes('/'))

  // Live workspace displayName equal to "~" or empty must still map to friendly Chinese home label
  const tildeLiveLabels = new Map<string, string>([
    ['/home/sample-user', '~']
  ])
  // Load priority check: historical worktreeLabels < liveWorkspaceLabels < user projectAliases
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-pro-prio-'))
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'orca-usage-worktree-history.json'),
      JSON.stringify({ schemaVersion: 1, worktrees: [['ws-1::/workspace/api-server', '历史旧名']] }),
      'utf8'
    )
    const live = new Map<string, string>([['/workspace/api-server', '宿主实时名']])
    const alias = new Map<string, string>([['/workspace/api-server', '用户自定义名']])
    const loadedLiveOnly = loadOrcaData(tmpDir, live)
    assert.equal(resolveProjectIdentity('/workspace/api-server', loadedLiveOnly.worktreeLabels).projectName, '宿主实时名')
    const loadedWithAlias = loadOrcaData(tmpDir, live, alias)
    assert.equal(resolveProjectIdentity('/workspace/api-server', loadedWithAlias.worktreeLabels).projectName, '用户自定义名')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('v1.2: 纯英文会话标题友好中文化，中文标题保留原样', () => {
  assert.equal(localizeSessionTitle('Readonly code health audit', 'alpha-app'), '只读代码体检（Readonly code health audit）')
  assert.equal(localizeSessionTitle('Audit readonly repo checkup', 'docs-site'), '只读仓库巡检（Audit readonly repo checkup）')
  assert.ok(localizeSessionTitle('PASS: all checks green', 'api-server').startsWith('审查通过：'))
  assert.ok(localizeSessionTitle('FAIL: double count bug', 'api-server').startsWith('审查打回：'))
  assert.ok(localizeSessionTitle('Fixed crash on startup', 'alpha-app').startsWith('问题修复：'))
  assert.ok(localizeSessionTitle('Investigate memory spike', 'web-studio').startsWith('【web-studio】会话：'))
  assert.equal(localizeSessionTitle('修复趋势图悬停闪烁', '额度与项目看板（turn-metrics-pro）'), '修复趋势图悬停闪烁')
})

test('v1.2: panel/app.js 零 CSP style 属性与零 SVG height=auto', () => {
  const panelDir = path.resolve(import.meta.dirname, '..', 'panel')
  const appJs = fs.readFileSync(path.join(panelDir, 'app.js'), 'utf8')
  assert.ok(!/setAttribute\(\s*['"]style['"]/.test(appJs), '严禁 setAttribute("style", ...)')
  assert.ok(!/\bstyle\s*:\s*['"]/.test(appJs), '严禁 svgEl 属性对象内写 style 字符串')
  assert.ok(!/height\s*[:=]\s*['"]auto['"]/.test(appJs), '严禁 SVG height="auto"')
  assert.ok(appJs.includes('bar-hit'), '趋势图应使用宽热区 bar-hit 消除悬停抖动')
})

test('v1.3: 当前会话同时正确输出本轮命中率 latestTurnHitRate 与整场累计命中率 cumulativeHitRate 且严格纯 JSON', () => {
  const data = makeBaseData({
    sessions: [
      {
        key: 'antigravity:dual',
        source: 'antigravity',
        sessionId: 'antigravity:hdual',
        title: '双口径测试会话',
        projectKey: 'proj:demo',
        projectName: '演示项目',
        model: 'gemini-4-neon',
        updatedAtMs: BASE_NOW - 1000,
        running: true,
        turnCount: 3,
        // cumulative: 890 / (110 + 890 + 0) = 89.0%
        totals: { input: 110_000, cached: 890_000, cacheWrite: 0, output: 10_000, reasoning: 0, totalTokens: 1_010_000, cachePct: 89 },
        // latestTurn: 957 / (43 + 957 + 0) = 95.7%
        latestTurn: {
          startedAtMs: BASE_NOW - 5000,
          endedAtMs: BASE_NOW - 1000,
          model: 'gemini-4-neon',
          input: 43_000,
          cached: 957_000,
          cacheWrite: 0,
          output: 2_000,
          reasoning: 0,
          ttftMs: 250,
          tps: 88,
          live: false
        },
        turns: [],
        hasTurnDetails: false
      }
    ]
  })
  const res = buildSessionsPayload(data, null, BASE_NOW)
  assertStrictJsonValue(res, 'sessionsDual')
  assert.equal(res.sessions[0].latestTurnHitRate, 95.7)
  assert.equal(res.sessions[0].cumulativeHitRate, 89)
  assert.equal(res.sessions[0].isFocused, false)
})

test('v1.3: 自动跟随聚焦窗口（sessionId 精确优先 > cwd 最新 > 无聚焦回退全局最新）', () => {
  const data = makeBaseData({
    sessions: [
      {
        key: 'codex:bg',
        source: 'codex',
        sessionId: 'codex:hbg',
        _rawSessionId: 'bg-session-id',
        _rawCwd: '/workspace/other-repo',
        title: '后台更新更晚的会话',
        projectKey: 'proj:other',
        projectName: '其他项目',
        model: 'gpt-6.3-astra',
        updatedAtMs: BASE_NOW - 1000,
        running: true,
        turnCount: 2,
        totals: { input: 100, cached: 900, cacheWrite: 0, output: 10, reasoning: 0, totalTokens: 1010, cachePct: 90 },
        latestTurn: null,
        turns: [],
        hasTurnDetails: false
      },
      {
        key: 'antigravity:focus-id',
        source: 'antigravity',
        sessionId: 'antigravity:hfid',
        _rawSessionId: 'active-focused-sid',
        _rawCwd: '/workspace/focused-repo',
        title: '聚焦 sessionId 的会话',
        projectKey: 'proj:focused',
        projectName: '聚焦项目',
        model: 'gemini-4-neon',
        updatedAtMs: BASE_NOW - 30_000,
        running: false,
        turnCount: 4,
        totals: { input: 50, cached: 950, cacheWrite: 0, output: 10, reasoning: 0, totalTokens: 1010, cachePct: 95 },
        latestTurn: null,
        turns: [],
        hasTurnDetails: false
      },
      {
        key: 'antigravity:focus-cwd',
        source: 'antigravity',
        sessionId: 'antigravity:hfcwd',
        _rawSessionId: 'older-cwd-sid',
        _rawCwd: '/workspace/focused-repo/sub',
        title: '聚焦 cwd 下更新的会话',
        projectKey: 'proj:focused',
        projectName: '聚焦项目',
        model: 'gemini-4-neon',
        updatedAtMs: BASE_NOW - 10_000,
        running: false,
        turnCount: 1,
        totals: { input: 500, cached: 500, cacheWrite: 0, output: 10, reasoning: 0, totalTokens: 1010, cachePct: 50 },
        latestTurn: null,
        turns: [],
        hasTurnDetails: false
      }
    ]
  })

  // 1. Exact sessionId wins even though bg session is newer and focus-cwd is newer
  const byId = buildSessionsPayload(data, null, BASE_NOW, {
    sessionIds: ['active-focused-sid'],
    cwd: '/workspace/focused-repo'
  })
  assert.equal(byId.defaultSessionKey, 'antigravity:focus-id')
  assert.equal(byId.selectedKey, 'antigravity:focus-id')
  assert.equal(byId.hasFocusedMatch, true)
  assert.equal(byId.sessions.find((s) => s.key === 'antigravity:focus-id')?.isFocused, true)

  // 2. CWD match wins when sessionId not matched
  const byCwd = buildSessionsPayload(data, null, BASE_NOW, {
    sessionIds: ['unknown-sid'],
    cwd: '/workspace/focused-repo'
  })
  assert.equal(byCwd.defaultSessionKey, 'antigravity:focus-cwd')
  assert.equal(byCwd.hasFocusedMatch, true)

  // 3. No focus hint gracefully falls back to globally newest session
  const fallback = buildSessionsPayload(data, null, BASE_NOW, null)
  assert.equal(fallback.defaultSessionKey, 'codex:bg')
  assert.equal(fallback.hasFocusedMatch, false)
})

test('v2.0: topModels 生成与排序、netTokens 与全局 modelDistribution 聚合及严格纯 JSON', () => {
  assert.equal(shortenModelLabel('gemini-4-neon-high'), 'Neon')
  assert.equal(shortenModelLabel('gemini-helium-medium'), 'Helium')
  assert.equal(shortenModelLabel('gpt-6.3-astra'), 'Astra')
  assert.equal(shortenModelLabel('claude-opus-5.5-fast'), 'Opus')
  assert.equal(shortenModelLabel('claude-sonnet-4.5'), 'Sonnet')

  const tMs = BASE_NOW - 10 * 60_000
  const data = makeBaseData({
    sessions: [
      {
        key: 'antigravity:p1',
        source: 'antigravity',
        sessionId: 'antigravity:hp1',
        title: '多模型测试',
        projectKey: 'proj:multi',
        projectName: '多模型项目',
        model: 'gemini-4-neon-high',
        updatedAtMs: tMs,
        running: false,
        turnCount: 3,
        totals: { input: 200, cached: 1000, cacheWrite: 0, output: 100, reasoning: 0, totalTokens: 1300, cachePct: 77 },
        latestTurn: null,
        turns: [
          { startedAtMs: tMs - 3000, endedAtMs: tMs - 2000, model: 'gemini-4-neon-high', input: 100, cached: 500, cacheWrite: 0, output: 60, reasoning: 0, ttftMs: 100, tps: 60, live: false },
          { startedAtMs: tMs - 2000, endedAtMs: tMs - 1000, model: 'gpt-6.3-astra', input: 30, cached: 400, cacheWrite: 0, output: 10, reasoning: 0, ttftMs: 100, tps: 60, live: false },
          { startedAtMs: tMs - 1000, endedAtMs: tMs, model: 'gemini-helium-medium', input: 70, cached: 100, cacheWrite: 0, output: 30, reasoning: 0, ttftMs: 100, tps: 60, live: false }
        ],
        hasTurnDetails: true
      }
    ]
  })

  const res = buildProjectsPayload(data, 'today', BASE_NOW)
  assertStrictJsonValue(res, 'projectsV2')
  // net = (100+60) + (30+10) + (70+30) = 160 + 40 + 100 = 300
  assert.equal(res.kpi.netTokens, 300)
  assert.equal(res.kpi.uncachedInputTokens, 200)
  assert.equal(res.kpi.outputTokens, 100)

  const proj = res.projects[0]
  assert.equal(proj.netTokens, 300)
  assert.equal(proj.topModels.length, 3)
  assert.equal(proj.topModels[0].label, 'Neon')
  assert.equal(proj.topModels[0].sharePct, 53)
  assert.equal(proj.topModels[1].label, 'Helium')
  assert.equal(proj.topModels[1].sharePct, 33)
  assert.equal(proj.topModels[2].label, 'Astra')
  assert.equal(proj.topModels[2].sharePct, 13)

  assert.equal(res.modelDistribution.length, 3)
  assert.equal(res.modelDistribution[0].label, 'Neon')
  assert.equal(res.modelDistribution[0].netTokens, 160)
  const costSum = res.modelDistribution.reduce((s, m) => s + m.costUsd, 0)
  const costShareSum = res.modelDistribution.reduce((s, m) => s + m.costSharePct, 0)
  assert.ok(costSum > 0, 'modelDistribution 应输出真实正值 costUsd')
  assert.ok(Math.abs(costShareSum - 100) < 0.2, `costSharePct 总和应接近 100%，实际 ${costShareSum}`)
  assert.ok(Math.abs(costSum - res.kpi.actualUsd) < 0.001, 'modelDistribution costUsd 之和应与 KPI 一致')

  const trend = buildTrendSeries(data, 7, BASE_NOW)
  const todayPt = trend[trend.length - 1]
  assert.equal(todayPt.netTokens, 300)
  assert.equal(todayPt.uncachedInput, 200)
  assert.equal(todayPt.output, 100)
})

test('v2.1: 模型价格占比零值保护与 panel/ 移除缓存已省文案扫描', () => {
  const tMs = BASE_NOW - 5 * 60_000
  const unpricedData = makeBaseData({
    sessions: [
      {
        key: 'local:u1',
        source: 'local',
        sessionId: 'local:hu1',
        title: '本地未定价模型',
        projectKey: 'proj:local',
        projectName: 'local-app',
        model: 'local/my-custom-model',
        updatedAtMs: tMs,
        running: false,
        turnCount: 1,
        totals: { input: 500, cached: 0, cacheWrite: 0, output: 100, reasoning: 0, totalTokens: 600, cachePct: 0 },
        latestTurn: null,
        turns: [
          { startedAtMs: tMs - 1000, endedAtMs: tMs, model: 'local/my-custom-model', input: 500, cached: 0, cacheWrite: 0, output: 100, reasoning: 0, ttftMs: 50, tps: 40, live: false }
        ],
        hasTurnDetails: true
      }
    ]
  })
  const res = buildProjectsPayload(unpricedData, 'today', BASE_NOW)
  assertStrictJsonValue(res, 'unpricedModels')
  assert.equal(res.modelDistribution[0].costUsd, 0)
  assert.equal(res.modelDistribution[0].costSharePct, 0)

  const panelDir = path.resolve(import.meta.dirname, '..', 'panel')
  for (const file of fs.readdirSync(panelDir)) {
    const content = fs.readFileSync(path.join(panelDir, file), 'utf8')
    assert.ok(!/缓存已省|缓存省|累计节省|替你省下/.test(content), `${file} 不得包含夸张的缓存节省文案`)
  }
})

test('v2.1: accountId -> 短账号名解析、同前缀域名区分、连续 maskedLabel 与当前使用标记（零完整邮箱泄漏）', () => {
  const mkMail = (u: string, d: string) => [u, d].join('@')
  const aliases = parseAccountAliasesSetting(JSON.stringify({ 'id-3': '主力号' }))
  const shortMap = buildAccountShortNameMap(
    [
      { id: 'id-1', email: mkMail('alice', 'gmail.com') },
      { id: 'id-2', email: mkMail('alice', 'outlook.com') },
      { id: 'id-3', email: mkMail('bob', 'gmail.com') }
    ],
    aliases
  )
  assert.equal(shortMap.get('id-1'), 'alice (gmail)')
  assert.equal(shortMap.get('id-2'), 'alice (outlook)')
  assert.equal(shortMap.get('id-3'), '主力号')
  for (const v of shortMap.values()) {
    assert.ok(!v.includes('@'), '短账号名严禁包含完整邮箱 @ 符号')
  }

  const t0 = Math.floor((BASE_NOW - 20 * 60_000) / 1000)
  const resetAt = Math.floor((BASE_NOW + 3 * 3600_000) / 1000)
  const accountMeta = {
    displayNames: new Map<string, string>([
      ['antigravity|id-1', shortMap.get('id-1')!],
      ['antigravity|id-2', shortMap.get('id-2')!],
      ['antigravity|id-3', shortMap.get('id-3')!]
    ]),
    currentAccountIds: new Map<string, string>([['antigravity', 'id-2']])
  }
  const parsed = parseQuotaSeries(
    {
      version: 1,
      series: {
        'local|antigravity|default|gemini-5h': { windowMinutes: 300, points: [[t0, 50, resetAt]] },
        'local|antigravity|id-1|gemini-5h': { windowMinutes: 300, points: [[t0, 20, resetAt]] },
        'local|antigravity|id-2|gemini-5h': { windowMinutes: 300, points: [[t0, 60, resetAt]] },
        'local|antigravity|id-3|gemini-5h': { windowMinutes: 300, points: [[t0, 90, resetAt]] }
      }
    },
    accountMeta
  )
  const res = buildQuotaPayload(makeBaseData({ quotaSeries: parsed }), BASE_NOW)
  assertStrictJsonValue(res, 'quotaWithAccountNames')
  assert.equal(res.groups.length, 3)
  // Contiguous 1-based maskedLabel (no skip to 2/3/4!)
  assert.deepEqual(
    res.groups.map((g) => g.maskedLabel),
    ['反重力 1', '反重力 2', '反重力 3']
  )
  const cur = res.groups.find((g) => g.isCurrentAccount)!
  assert.equal(cur.displayName, 'alice (outlook)')
  assert.ok(!JSON.stringify(res).includes('@'))
})

test('v2.1: all 历史范围包含超过 30 天记录且趋势自动归并 <= 24 柱、严格纯 JSON', () => {
  const recentMs = BASE_NOW - 2 * 86_400_000
  const oldMs = BASE_NOW - 90 * 86_400_000
  const data = makeBaseData({
    sessions: [
      {
        key: 'antigravity:recent',
        source: 'antigravity',
        sessionId: 'antigravity:hrecent',
        title: '近期会话',
        projectKey: 'proj:alpha',
        projectName: 'alpha-app',
        model: 'gemini-4-neon',
        updatedAtMs: recentMs,
        running: false,
        turnCount: 1,
        totals: { input: 100, cached: 400, cacheWrite: 0, output: 50, reasoning: 0, totalTokens: 550, cachePct: 73 },
        latestTurn: null,
        turns: [
          { startedAtMs: recentMs - 1000, endedAtMs: recentMs, model: 'gemini-4-neon', input: 100, cached: 400, cacheWrite: 0, output: 50, reasoning: 0, ttftMs: 50, tps: 60, live: false }
        ],
        hasTurnDetails: true
      },
      {
        key: 'codex:old',
        source: 'codex',
        sessionId: 'codex:hold',
        title: '90天前历史会话',
        projectKey: 'proj:legacy',
        projectName: 'legacy-app',
        model: 'gpt-6.3-astra',
        updatedAtMs: oldMs,
        running: false,
        turnCount: 1,
        totals: { input: 200, cached: 800, cacheWrite: 0, output: 100, reasoning: 0, totalTokens: 1100, cachePct: 73 },
        latestTurn: null,
        turns: [
          { startedAtMs: oldMs - 1000, endedAtMs: oldMs, model: 'gpt-6.3-astra', input: 200, cached: 800, cacheWrite: 0, output: 100, reasoning: 0, ttftMs: 80, tps: 50, live: false }
        ],
        hasTurnDetails: true
      }
    ]
  })

  const d30 = buildProjectsPayload(data, '30d', BASE_NOW)
  const dAll = buildProjectsPayload(data, 'all', BASE_NOW)
  assertStrictJsonValue(dAll, 'projectsAll')
  assert.equal(d30.kpi.totalTokens, 550)
  assert.equal(d30.kpi.activeProjects, 1)
  assert.equal(dAll.kpi.totalTokens, 1650)
  assert.equal(dAll.kpi.activeProjects, 2)
  assert.equal(dAll.rangeLabel, '历史总')

  const detailAll = buildProjectDetailPayload(data, 'proj:legacy', 'all', BASE_NOW)
  assertStrictJsonValue(detailAll, 'detailAll')
  assert.equal(detailAll.totalTokens, 1100)
  assert.equal(detailAll.sessions.length, 1)

  const trendAll = buildAllTimeTrendSeries(data, BASE_NOW)
  assertStrictJsonValue(trendAll, 'trendAll')
  assert.ok(trendAll.length >= 2 && trendAll.length <= 24)
  assert.equal(trendAll.reduce((s, p) => s + p.totalTokens, 0), 1650)
})

test('v2.1: cacheTtlSec 默认 300 与边界钳位、lastActivityMs 准确输出且严格纯 JSON', () => {
  assert.equal(clampCacheTtlSec(undefined), 300)
  assert.equal(clampCacheTtlSec(0), 60)
  assert.equal(clampCacheTtlSec(-5), 60)
  assert.equal(clampCacheTtlSec(10), 600)
  assert.equal(clampCacheTtlSec(999), 3600)

  const latestEnd = BASE_NOW - 45_000
  const data = makeBaseData({
    sessions: [
      {
        key: 'antigravity:ttl1',
        source: 'antigravity',
        sessionId: 'antigravity:httl1',
        title: '保鲜测试会话',
        projectKey: 'proj:alpha',
        projectName: 'alpha-app',
        model: 'gemini-4-neon',
        updatedAtMs: BASE_NOW - 120_000,
        running: true,
        turnCount: 2,
        totals: { input: 100, cached: 900, cacheWrite: 0, output: 20, reasoning: 0, totalTokens: 1020, cachePct: 90 },
        latestTurn: {
          startedAtMs: BASE_NOW - 55_000,
          endedAtMs: latestEnd,
          model: 'gemini-4-neon',
          input: 50,
          cached: 450,
          cacheWrite: 0,
          output: 10,
          reasoning: 0,
          ttftMs: 100,
          tps: 70,
          live: false
        },
        turns: [],
        hasTurnDetails: false
      }
    ]
  })
  const dash = buildDashboardPayload(data, 'today', null, BASE_NOW, null, 8)
  assertStrictJsonValue(dash, 'dashWithTtl')
  assert.equal(dash.cacheTtlSec, 480)
  assert.equal(dash.sessions[0].lastActivityMs, latestEnd)
})

test('开源隐私防泄漏硬扫描：全仓通用敏感特征零命中（邮箱/盘符路径/用户目录/令牌/API Key/私钥）', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..')
  const targets = [
    'src',
    'panel',
    'tests',
    'scripts',
    'orca-plugin.json',
    'package.json',
    'README.md',
    'LICENSE'
  ]
  const files: string[] = []
  for (const t of targets) {
    const full = path.join(repoRoot, t)
    if (!fs.existsSync(full)) continue
    const stat = fs.statSync(full)
    if (stat.isFile()) {
      files.push(full)
    } else if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(full)) {
        const ef = path.join(full, entry)
        if (fs.statSync(ef).isFile()) files.push(ef)
      }
    }
  }
  assert.ok(files.length >= 10)

  const drivePathRe = new RegExp('(?:^|[^A-Za-z])' + '[A-Za-z]:' + '\\\\(?!\\/)')
  const unixUserPathRe = /\/Users\/[A-Za-z0-9._-]+\//
  const winUserPathRe = new RegExp('[A-Za-z]:\\\\Users\\\\[A-Za-z0-9._-]+\\\\', 'i')
  const emailRe = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/
  const authTokenRe = new RegExp('Bea' + 'rer\\s+(?!\\[已隐藏\\]|Token)\\S+', 'i')
  const apiKeyRe = new RegExp('\\b(?:sk-|ghp_|gho_|AI' + 'za)[A-Za-z0-9_-]{10,}')
  const privateKeyRe = new RegExp('-----BEGIN .*PRI' + 'VATE KEY-----')

  for (const file of files) {
    const rel = path.relative(repoRoot, file)
    const content = fs.readFileSync(file, 'utf8')
    assert.ok(!drivePathRe.test(content), `${rel} 不得包含绝对盘符路径`)
    assert.ok(!unixUserPathRe.test(content), `${rel} 不得包含 macOS 用户目录路径`)
    assert.ok(!winUserPathRe.test(content), `${rel} 不得包含 Windows 用户目录路径`)
    assert.ok(!emailRe.test(content), `${rel} 不得包含真实邮箱`)
    assert.ok(!authTokenRe.test(content), `${rel} 不得包含认证令牌`)
    assert.ok(!apiKeyRe.test(content), `${rel} 不得包含常见 API Key`)
    assert.ok(!privateKeyRe.test(content), `${rel} 不得包含私钥头`)
  }
})
