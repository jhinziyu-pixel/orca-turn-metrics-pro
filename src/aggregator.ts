import {
  classifyComplexity,
  estimateCostUsd,
  formatSourceLabel,
  normalizeUncachedInput
} from './pricing.ts'
import type {
  AccountQuotaCard,
  AccountQuotaGroup,
  AttributionMode,
  CacheHealthStatus,
  DailyTrendPoint,
  DashboardPayload,
  GlobalModelDistributionRow,
  LoadedOrcaData,
  NormalizedSession,
  NormalizedTurn,
  ProjectDetailPayload,
  ProjectModelBreakdownRow,
  ProjectSessionItem,
  ProjectsPayload,
  ProjectSummaryKpi,
  ProjectTopModel,
  ProjectUsageRow,
  QuotaAttributionSegment,
  QuotaDeltaEvent,
  QuotaPayload,
  QuotaPoint,
  QuotaSeries,
  RangeKey,
  SessionCardItem,
  SessionsPayload,
  TokenBreakdown
} from './types.ts'

const MAX_PROJECTS = 30
const MAX_SESSIONS = 10
const MAX_RECENT_DELTAS = 10
const MAX_SPARKLINE_POINTS = 28
const DORMANT_IDLE_MS = 24 * 3600_000
const UNATTRIBUTED_KEY = '__unattributed__'
const UNATTRIBUTED_NAME = '未归类 / 其他会话'

function toLocalDayKey(ms: number): string {
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function formatDayShortLabel(dayKey: string): string {
  const parts = dayKey.split('-')
  if (parts.length !== 3) return dayKey
  return `${Number(parts[1])}/${Number(parts[2])}`
}

function startOfLocalDayMs(nowMs: number, offsetDays = 0): number {
  const d = new Date(nowMs)
  d.setHours(0, 0, 0, 0)
  if (offsetDays !== 0) {
    d.setDate(d.getDate() + offsetDays)
  }
  return d.getTime()
}

function rangeLabel(range: RangeKey): string {
  if (range === 'today') return '今日'
  if (range === '7d') return '近 7 天'
  if (range === '30d') return '近 30 天'
  return '历史总'
}

function rangeStartMs(range: RangeKey, nowMs: number): number {
  if (range === 'today') return startOfLocalDayMs(nowMs, 0)
  if (range === '7d') return startOfLocalDayMs(nowMs, -6)
  if (range === '30d') return startOfLocalDayMs(nowMs, -29)
  return 0
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000
}

interface TurnEntry {
  turnId: string
  projectKey: string
  projectName: string
  source: string
  model: string
  startedAtMs: number
  endedAtMs: number
  uncachedInput: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  totalTokens: number
  weightedTokens: number
}

function turnToEntry(turnId: string, session: NormalizedSession, turn: NormalizedTurn): TurnEntry {
  // Turn Metrics storage.json always stores `input` separately from `cached` (including Codex).
  const uncachedInput = normalizeUncachedInput(false, turn.input, turn.cached, turn.cacheWrite)
  const totalTokens = uncachedInput + turn.cached + turn.cacheWrite + turn.output
  const weightedTokens = uncachedInput + turn.cacheWrite * 1.1 + turn.output * 3 + turn.cached * 0.1
  return {
    turnId,
    projectKey: session.projectKey,
    projectName: session.projectName,
    source: session.source,
    model: turn.model || session.model,
    startedAtMs: turn.startedAtMs,
    endedAtMs: turn.endedAtMs,
    uncachedInput,
    cached: turn.cached,
    cacheWrite: turn.cacheWrite,
    output: turn.output,
    reasoning: turn.reasoning,
    totalTokens,
    weightedTokens: Math.max(weightedTokens, totalTokens > 0 ? 1 : 0)
  }
}

function collectTurnEntries(sessions: NormalizedSession[]): TurnEntry[] {
  const entries: TurnEntry[] = []
  let seq = 0
  for (const s of sessions) {
    if (s.turns.length > 0) {
      for (const t of s.turns) {
        entries.push(turnToEntry(`${s.key}#${seq++}`, s, t))
      }
    } else if (s.latestTurn) {
      entries.push(turnToEntry(`${s.key}#${seq++}`, s, s.latestTurn))
    } else if (s.totals.totalTokens > 0 && s.updatedAtMs > 0) {
      const uncachedInput = normalizeUncachedInput(
        false,
        s.totals.input,
        s.totals.cached,
        s.totals.cacheWrite
      )
      const totalTokens = uncachedInput + s.totals.cached + s.totals.cacheWrite + s.totals.output
      const weightedTokens =
        uncachedInput + s.totals.cacheWrite * 1.1 + s.totals.output * 3 + s.totals.cached * 0.1
      entries.push({
        turnId: `${s.key}#${seq++}`,
        projectKey: s.projectKey,
        projectName: s.projectName,
        source: s.source,
        model: s.model,
        startedAtMs: s.updatedAtMs,
        endedAtMs: s.updatedAtMs,
        uncachedInput,
        cached: s.totals.cached,
        cacheWrite: s.totals.cacheWrite,
        output: s.totals.output,
        reasoning: s.totals.reasoning,
        totalTokens,
        weightedTokens: Math.max(weightedTokens, totalTokens > 0 ? 1 : 0)
      })
    }
  }
  return entries
}

export function shortenModelLabel(raw: string | undefined): string {
  const s = String(raw || '').trim()
  if (!s || /^unknown$/i.test(s) || s === '未知模型') return '其他'
  const leaf = s.includes('/') ? (s.split('/').filter(Boolean).pop() || s) : s
  const low = leaf.toLowerCase()
  if (/neon/.test(low)) return 'Neon'
  if (/helium/.test(low)) return 'Helium'
  if (/hydrogen/.test(low)) return 'Hydrogen'
  if (/carbon/.test(low)) return 'Carbon'
  if (/astra/.test(low)) return 'Astra'
  if (/fable/.test(low)) return 'Fable'
  if (/opus/.test(low)) return 'Opus'
  if (/sonnet/.test(low)) return 'Sonnet'
  if (/haiku/.test(low)) return 'Haiku'
  if (/claude/.test(low)) return 'Claude'
  if (/\bsol\b/.test(low)) return 'Sol'
  if (/\bterra\b/.test(low)) return 'Terra'
  if (/\bluna\b/.test(low)) return 'Luna'
  if (/gemini/.test(low) && /flash/.test(low)) return 'Flash'
  if (/gemini/.test(low) && /pro/.test(low)) return 'Gem Pro'
  if (/gemini/.test(low)) return 'Gemini'
  if (/deepseek/.test(low) && /(?:r1|reasoner)/.test(low)) return 'DS R1'
  if (/deepseek/.test(low) && /flash/.test(low)) return 'DS Flash'
  if (/deepseek/.test(low)) return 'DeepSeek'
  if (/qwen/.test(low)) return 'Qwen'
  if (/glm/.test(low)) return 'GLM'
  if (/kimi/.test(low)) return 'Kimi'
  if (/grok/.test(low)) return 'Grok'
  if (/codex/.test(low)) return 'Codex'
  const cleaned = leaf
    .replace(/-(?:high|medium|low|xhigh|minimal|thinking|fast|preview|latest)$/i, '')
    .trim()
  return cleaned.length > 14 ? cleaned.slice(0, 13) + '…' : cleaned
}

interface ModelAccum {
  model: string
  tokens: number
  netTokens: number
  uncachedInput: number
  cached: number
  cacheWrite: number
  output: number
  actualUsd: number
  savedUsd: number
  turns: number
}

interface ProjectBucket {
  projectKey: string
  projectName: string
  sources: Set<string>
  sessions: Set<string>
  uncachedInput: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  totalTokens: number
  netTokens: number
  actualUsd: number
  savedUsd: number
  turns: number
  models: Map<string, { tokens: number; netTokens: number }>
}

function getOrCreateBucket(map: Map<string, ProjectBucket>, key: string, name: string): ProjectBucket {
  let b = map.get(key)
  if (!b) {
    b = {
      projectKey: key,
      projectName: name,
      sources: new Set(),
      sessions: new Set(),
      uncachedInput: 0,
      cached: 0,
      cacheWrite: 0,
      output: 0,
      reasoning: 0,
      totalTokens: 0,
      netTokens: 0,
      actualUsd: 0,
      savedUsd: 0,
      turns: 0,
      models: new Map()
    }
    map.set(key, b)
  }
  return b
}

function recordBucketModel(
  b: ProjectBucket,
  globalModels: Map<string, ModelAccum>,
  rawModel: string,
  uncached: number,
  cached: number,
  cacheWrite: number,
  output: number,
  actualUsd: number,
  savedUsd: number,
  turns: number
) {
  const modelKey = rawModel || 'unknown'
  const total = uncached + cached + cacheWrite + output
  const net = uncached + output
  let bm = b.models.get(modelKey)
  if (!bm) {
    bm = { tokens: 0, netTokens: 0 }
    b.models.set(modelKey, bm)
  }
  bm.tokens += total
  bm.netTokens += net

  let gm = globalModels.get(modelKey)
  if (!gm) {
    gm = {
      model: modelKey,
      tokens: 0,
      netTokens: 0,
      uncachedInput: 0,
      cached: 0,
      cacheWrite: 0,
      output: 0,
      actualUsd: 0,
      savedUsd: 0,
      turns: 0
    }
    globalModels.set(modelKey, gm)
  }
  gm.tokens += total
  gm.netTokens += net
  gm.uncachedInput += uncached
  gm.cached += cached
  gm.cacheWrite += cacheWrite
  gm.output += output
  gm.actualUsd += actualUsd
  gm.savedUsd += savedUsd
  gm.turns += turns
}

function computeTopModels(
  modelMap: Map<string, { tokens: number; netTokens: number }>,
  limit = 3
): ProjectTopModel[] {
  const byLabel = new Map<string, { tokens: number; netTokens: number }>()
  let totalTokens = 0
  let totalNet = 0
  for (const [model, m] of modelMap.entries()) {
    const label = shortenModelLabel(model)
    let cur = byLabel.get(label)
    if (!cur) {
      cur = { tokens: 0, netTokens: 0 }
      byLabel.set(label, cur)
    }
    cur.tokens += m.tokens
    cur.netTokens += m.netTokens
    totalTokens += m.tokens
    totalNet += m.netTokens
  }
  const useNet = totalNet > 0
  const denom = useNet ? totalNet : totalTokens
  if (denom <= 0) return []
  return Array.from(byLabel.entries())
    .map(([label, v]) => ({
      label,
      metric: useNet ? v.netTokens : v.tokens
    }))
    .filter((x) => x.metric > 0)
    .sort((a, b) => b.metric - a.metric)
    .slice(0, limit)
    .map((x) => ({
      label: x.label,
      sharePct: Math.round((x.metric / denom) * 100)
    }))
}

export function buildProjectsPayload(
  data: LoadedOrcaData,
  range: RangeKey = 'today',
  nowMs = Date.now()
): ProjectsPayload {
  const startMs = rangeStartMs(range, nowMs)
  const startDay = range === 'all' ? '0000-01-01' : toLocalDayKey(startMs)
  const endDay = toLocalDayKey(nowMs)
  const map = new Map<string, ProjectBucket>()
  const globalModelMap = new Map<string, ModelAccum>()
  // Strict day-level single-source-of-truth guard for Codex:
  // If ANY codex session exists in storage.json for a given local day, NEVER also add codexDaily for that day.
  const codexCoveredDays = new Set<string>()

  // 1. Authoritative source: Turn Metrics storage sessions (turn-level precision)
  for (const s of data.sessions) {
    if (s.turns.length > 0) {
      for (const t of s.turns) {
        const ts = t.endedAtMs || t.startedAtMs
        if (ts < startMs || ts > nowMs + 60_000) continue
        const uncached = normalizeUncachedInput(false, t.input, t.cached, t.cacheWrite)
        const total = uncached + t.cached + t.cacheWrite + t.output
        const net = uncached + t.output
        const model = t.model || s.model || 'unknown'
        const cost = estimateCostUsd(model, {
          uncachedInput: uncached,
          cached: t.cached,
          cacheWrite: t.cacheWrite,
          output: t.output
        })
        const b = getOrCreateBucket(map, s.projectKey, s.projectName)
        b.sources.add(s.source)
        b.sessions.add(s.key)
        b.uncachedInput += uncached
        b.cached += t.cached
        b.cacheWrite += t.cacheWrite
        b.output += t.output
        b.reasoning += t.reasoning
        b.totalTokens += total
        b.netTokens += net
        b.actualUsd += cost.actualUsd
        b.savedUsd += cost.savedUsd
        b.turns += 1
        recordBucketModel(b, globalModelMap, model, uncached, t.cached, t.cacheWrite, t.output, cost.actualUsd, cost.savedUsd, 1)
        if (s.source === 'codex') {
          codexCoveredDays.add(toLocalDayKey(ts))
        }
      }
    } else if (s.updatedAtMs >= startMs && s.updatedAtMs <= nowMs + 60_000) {
      const uncached = normalizeUncachedInput(
        false,
        s.totals.input,
        s.totals.cached,
        s.totals.cacheWrite
      )
      const total = uncached + s.totals.cached + s.totals.cacheWrite + s.totals.output
      const net = uncached + s.totals.output
      const model = s.model || 'unknown'
      const cost = estimateCostUsd(model, {
        uncachedInput: uncached,
        cached: s.totals.cached,
        cacheWrite: s.totals.cacheWrite,
        output: s.totals.output
      })
      const turns = Math.max(1, s.turnCount)
      const b = getOrCreateBucket(map, s.projectKey, s.projectName)
      b.sources.add(s.source)
      b.sessions.add(s.key)
      b.uncachedInput += uncached
      b.cached += s.totals.cached
      b.cacheWrite += s.totals.cacheWrite
      b.output += s.totals.output
      b.reasoning += s.totals.reasoning
      b.totalTokens += total
      b.netTokens += net
      b.actualUsd += cost.actualUsd
      b.savedUsd += cost.savedUsd
      b.turns += turns
      recordBucketModel(b, globalModelMap, model, uncached, s.totals.cached, s.totals.cacheWrite, s.totals.output, cost.actualUsd, cost.savedUsd, turns)
      if (s.source === 'codex') {
        codexCoveredDays.add(toLocalDayKey(s.updatedAtMs))
      }
    }
  }

  // 2. Backfill from orca-codex-usage.json ONLY for days completely absent from storage.json Codex data
  for (const d of data.codexDaily) {
    if (d.day < startDay || d.day > endDay) continue
    if (codexCoveredDays.has(d.day)) continue
    // orca-codex-usage.json dailyAggregates store inputTokens INCLUSIVE of cachedInputTokens
    const uncached = normalizeUncachedInput(true, d.input, d.cached, 0)
    const total = uncached + d.cached + d.output
    const net = uncached + d.output
    const model = d.model || 'unknown'
    const cost = estimateCostUsd(model, {
      uncachedInput: uncached,
      cached: d.cached,
      cacheWrite: 0,
      output: d.output
    })
    const b = getOrCreateBucket(map, d.projectKey, d.projectName)
    b.sources.add('codex')
    b.sessions.add(`codex-daily:${d.day}:${d.projectKey}`)
    b.uncachedInput += uncached
    b.cached += d.cached
    b.output += d.output
    b.reasoning += d.reasoning
    b.totalTokens += total
    b.netTokens += net
    b.actualUsd += cost.actualUsd
    b.savedUsd += cost.savedUsd
    b.turns += d.eventCount
    recordBucketModel(b, globalModelMap, model, uncached, d.cached, 0, d.output, cost.actualUsd, cost.savedUsd, d.eventCount)
  }

  let grandTotalTokens = 0
  let grandNetTokens = 0
  let grandUncachedInput = 0
  let grandOutput = 0
  let grandCached = 0
  let grandCacheDenom = 0
  let grandActualUsd = 0
  let grandSavedUsd = 0
  let grandTurns = 0
  const allSessions = new Set<string>()

  const rows: ProjectUsageRow[] = []
  for (const b of map.values()) {
    if (b.totalTokens <= 0 && b.turns <= 0) continue
    grandTotalTokens += b.totalTokens
    grandNetTokens += b.netTokens
    grandUncachedInput += b.uncachedInput
    grandOutput += b.output
    grandCached += b.cached
    grandCacheDenom += b.uncachedInput + b.cached + b.cacheWrite
    grandActualUsd += b.actualUsd
    grandSavedUsd += b.savedUsd
    grandTurns += b.turns
    for (const sk of b.sessions) allSessions.add(sk)

    const denom = b.uncachedInput + b.cached + b.cacheWrite
    const cacheHitRate = denom > 0 ? round2((b.cached / denom) * 100) : 0
    const comp = classifyComplexity(b.totalTokens)
    rows.push({
      projectKey: b.projectKey,
      projectName: b.projectName,
      sources: Array.from(b.sources).sort(),
      totalTokens: Math.round(b.totalTokens),
      netTokens: Math.round(b.netTokens),
      input: Math.round(b.uncachedInput + b.cached),
      cached: Math.round(b.cached),
      cacheWrite: Math.round(b.cacheWrite),
      uncachedInput: Math.round(b.uncachedInput),
      output: Math.round(b.output),
      reasoning: Math.round(b.reasoning),
      cacheHitRate,
      actualUsd: round4(b.actualUsd),
      savedUsd: round4(b.savedUsd),
      turns: Math.round(b.turns),
      sessions: b.sessions.size,
      sharePct: 0,
      complexity: comp.level,
      complexityLabel: comp.label,
      topModels: computeTopModels(b.models, 3)
    })
  }

  // Sort projects by totalTokens (or netTokens consistently)
  rows.sort((a, b) => b.totalTokens - a.totalTokens)
  for (const r of rows) {
    r.sharePct = grandTotalTokens > 0 ? round2((r.totalTokens / grandTotalTokens) * 100) : 0
  }

  // Build global model distribution (by netTokens when available, else totalTokens)
  const useNetGlobal = grandNetTokens > 0
  const globalDenom = useNetGlobal ? grandNetTokens : grandTotalTokens
  const globalCostDenom = grandActualUsd > 0 ? grandActualUsd : 0
  const modelDistribution: GlobalModelDistributionRow[] = Array.from(globalModelMap.values())
    .filter((m) => (useNetGlobal ? m.netTokens : m.tokens) > 0)
    .sort((a, b) => (useNetGlobal ? b.netTokens - a.netTokens : b.tokens - a.tokens))
    .slice(0, 12)
    .map((m) => {
      const cacheDenom = m.uncachedInput + m.cached + m.cacheWrite
      const metric = useNetGlobal ? m.netTokens : m.tokens
      const roundedCost = round4(m.actualUsd)
      return {
        model: m.model,
        label: shortenModelLabel(m.model),
        tokens: Math.round(m.tokens),
        netTokens: Math.round(m.netTokens),
        sharePct: globalDenom > 0 ? round2((metric / globalDenom) * 100) : 0,
        cacheHitRate: cacheDenom > 0 ? round2((m.cached / cacheDenom) * 100) : 0,
        actualUsd: roundedCost,
        costUsd: roundedCost,
        costSharePct: globalCostDenom > 0 ? round2((m.actualUsd / globalCostDenom) * 100) : 0,
        savedUsd: round4(m.savedUsd),
        turns: Math.round(m.turns)
      }
    })

  const trimmed = rows.slice(0, MAX_PROJECTS)
  const kpi: ProjectSummaryKpi = {
    totalTokens: Math.round(grandTotalTokens),
    netTokens: Math.round(grandNetTokens),
    uncachedInputTokens: Math.round(grandUncachedInput),
    outputTokens: Math.round(grandOutput),
    cacheHitRate: grandCacheDenom > 0 ? round2((grandCached / grandCacheDenom) * 100) : 0,
    actualUsd: round4(grandActualUsd),
    savedUsd: round4(grandSavedUsd),
    activeProjects: rows.length,
    totalTurns: Math.round(grandTurns),
    totalSessions: allSessions.size
  }

  return {
    range,
    rangeLabel: rangeLabel(range),
    kpi,
    projects: trimmed,
    modelDistribution,
    warnings: data.warnings,
    sources: data.sources,
    generatedAtMs: nowMs
  }
}

interface QuotaDeltaWindow {
  windowId: string
  seriesMaskedId: string
  accountGroupKey: string
  accountLabel: string
  provider: string
  t0Sec: number
  t1Sec: number
  deltaPct: number
}

/**
 * Extracts the current 5-hour cycle points by scanning backwards for resets
 * (either usedPct drops by > 0.5 or resetAtSec shifts by > 120s).
 */
export function extractCurrentCyclePoints(points: QuotaPoint[]): QuotaPoint[] {
  if (points.length === 0) return []
  let startIdx = 0
  for (let i = points.length - 1; i >= 1; i--) {
    const curr = points[i]
    const prev = points[i - 1]
    const pctDropped = prev.usedPct - curr.usedPct > 0.5
    const resetShifted =
      prev.resetAtSec !== null &&
      curr.resetAtSec !== null &&
      Math.abs(curr.resetAtSec - prev.resetAtSec) > 120
    if (pctDropped || resetShifted) {
      startIdx = i
      break
    }
  }
  return points.slice(startIdx)
}

function windowsOverlap(a0: number, a1: number, b0: number, b1: number): boolean {
  const startA = Math.min(a0, a1)
  const endA = Math.max(a0, a1)
  const startB = Math.min(b0, b1)
  const endB = Math.max(b0, b1)
  if (startA === endA && startB === endB) {
    return Math.abs(startA - startB) <= 120
  }
  // Strict interior overlap so adjacent [t0, t1] and [t1, t2] windows are NOT treated as concurrent
  return startA < endB && startB < endA
}

function turnOverlapsWindow(turn: TurnEntry, w: QuotaDeltaWindow): boolean {
  const wStartMs = w.t0Sec * 1000
  const wEndMs = w.t1Sec * 1000
  const tStart = turn.startedAtMs
  const tEnd = turn.endedAtMs || tStart
  return tStart <= wEndMs && tEnd >= wStartMs
}

function downsampleSparkline(points: QuotaPoint[], maxCount: number): Array<{ tMs: number; pct: number }> {
  const recent = points.slice(-Math.max(maxCount, 1))
  if (recent.length <= maxCount) {
    return recent.map((p) => ({ tMs: p.tSec * 1000, pct: round2(p.usedPct) }))
  }
  const step = (recent.length - 1) / (maxCount - 1)
  const out: Array<{ tMs: number; pct: number }> = []
  for (let i = 0; i < maxCount; i++) {
    const p = recent[Math.round(i * step)]
    out.push({ tMs: p.tSec * 1000, pct: round2(p.usedPct) })
  }
  return out
}

/**
 * Strict same-provider matching ONLY.
 * Other CLIs (e.g. dsh, opencode, pi) MUST NEVER leak into Codex or Antigravity quota windows.
 */
function strictProviderMatchesSource(provider: string, source: string): boolean {
  const p = provider.toLowerCase()
  const s = source.toLowerCase()
  if (p === 'antigravity') return s === 'antigravity'
  if (p === 'codex') return s === 'codex'
  if (p === 'claude') return s === 'claude'
  if (p === 'gemini') return s === 'gemini'
  return p === s && p !== '' && p !== 'unknown'
}

function isDefaultQuotaSeries(s: QuotaSeries): boolean {
  if (s.isDefaultAccount === true) return true
  if (s.isDefaultAccount === false) return false
  return /\(\s*默认\s*\)/.test(s.accountLabel)
}

export function buildQuotaPayload(
  data: LoadedOrcaData,
  nowMs = Date.now()
): QuotaPayload {
  const rawFiveHour = data.quotaSeries.filter((s) => s.windowMinutes === 300)
  // Defensive dedup: if a provider has ANY named (non-default) 5h series, drop its mirrored `default` 5h series
  const providersWithNamed = new Set<string>()
  for (const s of rawFiveHour) {
    if (!isDefaultQuotaSeries(s)) providersWithNamed.add(s.provider.toLowerCase())
  }
  const fiveHourSeries = rawFiveHour.filter(
    (s) => !(isDefaultQuotaSeries(s) && providersWithNamed.has(s.provider.toLowerCase()))
  )
  const allTurns = collectTurnEntries(data.sessions)

  // Step 1: Collect current-cycle positive delta windows across all 5h series
  const cycleInfoMap = new Map<string, {
    series: QuotaSeries
    cyclePoints: QuotaPoint[]
    deltas: QuotaDeltaWindow[]
  }>()
  const allDeltas: QuotaDeltaWindow[] = []
  let wSeq = 0

  for (const s of fiveHourSeries) {
    const cyclePoints = extractCurrentCyclePoints(s.points)
    const deltas: QuotaDeltaWindow[] = []
    for (let i = 1; i < cyclePoints.length; i++) {
      const prev = cyclePoints[i - 1]
      const curr = cyclePoints[i]
      const deltaPct = curr.usedPct - prev.usedPct
      if (deltaPct > 0.01 && curr.tSec >= prev.tSec) {
        const w: QuotaDeltaWindow = {
          windowId: `w_${wSeq++}`,
          seriesMaskedId: s.maskedId,
          accountGroupKey: s.accountGroupKey,
          accountLabel: s.accountLabel,
          provider: s.provider,
          t0Sec: prev.tSec,
          t1Sec: curr.tSec,
          deltaPct
        }
        deltas.push(w)
        allDeltas.push(w)
      }
    }
    cycleInfoMap.set(s.maskedId, { series: s, cyclePoints, deltas })
  }

  // Step 2: Precompute turn -> matching same-provider delta windows for CONSERVATIVE (energy-conserving) allocation
  const turnMatchedWindows = new Map<string, { windows: QuotaDeltaWindow[]; totalDelta: number }>()
  for (const t of allTurns) {
    const matched = allDeltas.filter(
      (w) => strictProviderMatchesSource(w.provider, t.source) && turnOverlapsWindow(t, w)
    )
    if (matched.length > 0) {
      const totalDelta = matched.reduce((acc, w) => acc + w.deltaPct, 0)
      turnMatchedWindows.set(t.turnId, { windows: matched, totalDelta })
    }
  }

  // Step 3: Attribute each positive delta window to strictly same-provider active turns with conservation
  const accounts: AccountQuotaCard[] = []

  for (const s of fiveHourSeries) {
    const info = cycleInfoMap.get(s.maskedId)
    if (!info || info.cyclePoints.length === 0) continue
    const lastPt = info.cyclePoints[info.cyclePoints.length - 1]
    const firstPt = info.cyclePoints[0]
    const resetAtMs = lastPt.resetAtSec !== null ? lastPt.resetAtSec * 1000 : null
    const resetInMs = resetAtMs !== null ? resetAtMs - nowMs : null
    const resetPassed = resetAtMs !== null && resetAtMs <= nowMs
    const lastSampleMs = lastPt.tSec * 1000
    const isDormant = resetPassed || nowMs - lastSampleMs > DORMANT_IDLE_MS

    const projectAcc = new Map<string, {
      projectKey: string
      projectName: string
      pct: number
      estimatedTokens: number
      turnCount: number
      exactPct: number
      estimatedPct: number
      unattributedPct: number
    }>()

    let exactPct = 0
    let estimatedPct = 0
    let unattributedPct = 0
    let cycleDeltaSumPct = 0
    const recentDeltas: QuotaDeltaEvent[] = []

    const addSeg = (
      projectKey: string,
      projectName: string,
      pct: number,
      mode: AttributionMode,
      estimatedTokens: number,
      turnCount: number
    ) => {
      let row = projectAcc.get(projectKey)
      if (!row) {
        row = {
          projectKey,
          projectName,
          pct: 0,
          estimatedTokens: 0,
          turnCount: 0,
          exactPct: 0,
          estimatedPct: 0,
          unattributedPct: 0
        }
        projectAcc.set(projectKey, row)
      }
      row.pct += pct
      row.estimatedTokens += estimatedTokens
      row.turnCount += turnCount
      if (mode === 'exact') row.exactPct += pct
      else if (mode === 'estimated') row.estimatedPct += pct
      else row.unattributedPct += pct
    }

    const initialBaselinePct = firstPt.usedPct
    if (info.deltas.length === 0 && initialBaselinePct > 0.01) {
      unattributedPct += initialBaselinePct
      addSeg(UNATTRIBUTED_KEY, UNATTRIBUTED_NAME, initialBaselinePct, 'unattributed', 0, 0)
    }

    for (const w of info.deltas) {
      cycleDeltaSumPct += w.deltaPct

      // Strictly same-provider turns overlapping [t0, t1] — ZERO cross-provider fallback!
      const matchedTurns = allTurns.filter(
        (t) => strictProviderMatchesSource(w.provider, t.source) && turnOverlapsWindow(t, w)
      )

      if (matchedTurns.length === 0) {
        unattributedPct += w.deltaPct
        addSeg(UNATTRIBUTED_KEY, UNATTRIBUTED_NAME, w.deltaPct, 'unattributed', 0, 0)
        recentDeltas.push({
          t0Sec: w.t0Sec,
          t1Sec: w.t1Sec,
          deltaPct: round2(w.deltaPct),
          mode: 'unattributed',
          topProject: UNATTRIBUTED_NAME
        })
        continue
      }

      // Check concurrency: same-provider overlapping windows OR any turn in this window shared across multiple windows
      const concurrentSameProviderWindows = allDeltas.filter(
        (other) =>
          other.windowId !== w.windowId &&
          other.seriesMaskedId !== w.seriesMaskedId &&
          other.provider === w.provider &&
          windowsOverlap(w.t0Sec, w.t1Sec, other.t0Sec, other.t1Sec)
      )
      const anySharedTurn = matchedTurns.some((t) => (turnMatchedWindows.get(t.turnId)?.windows.length || 0) > 1)
      const isConcurrent = concurrentSameProviderWindows.length > 0 || anySharedTurn
      const mode: AttributionMode = isConcurrent ? 'estimated' : 'exact'

      if (mode === 'exact') exactPct += w.deltaPct
      else estimatedPct += w.deltaPct

      // Energy-conserving allocation per turn
      const projWeights = new Map<string, { name: string; weight: number; tokens: number; turns: number }>()
      let totalWeight = 0
      for (const t of matchedTurns) {
        const tm = turnMatchedWindows.get(t.turnId)
        const shareForThisWindow =
          tm && tm.totalDelta > 0 ? w.deltaPct / tm.totalDelta : 1
        const allocatedWeight = t.weightedTokens * shareForThisWindow
        const allocatedTokens = t.totalTokens * shareForThisWindow

        let pw = projWeights.get(t.projectKey)
        if (!pw) {
          pw = { name: t.projectName, weight: 0, tokens: 0, turns: 0 }
          projWeights.set(t.projectKey, pw)
        }
        pw.weight += allocatedWeight
        pw.tokens += allocatedTokens
        pw.turns += 1
        totalWeight += allocatedWeight
      }

      let topProject = UNATTRIBUTED_NAME
      let topWeight = -1
      for (const [pk, pw] of projWeights.entries()) {
        const pctShare = totalWeight > 0 ? pw.weight / totalWeight : 1 / projWeights.size
        const pctSlice = w.deltaPct * pctShare
        if (pw.weight > topWeight) {
          topWeight = pw.weight
          topProject = pw.name
        }
        addSeg(pk, pw.name, pctSlice, mode, pw.tokens, pw.turns)
      }

      recentDeltas.push({
        t0Sec: w.t0Sec,
        t1Sec: w.t1Sec,
        deltaPct: round2(w.deltaPct),
        mode,
        topProject
      })
    }

    if (info.deltas.length > 0 && lastPt.usedPct - cycleDeltaSumPct > 0.5) {
      const gap = lastPt.usedPct - cycleDeltaSumPct
      unattributedPct += gap
      addSeg(UNATTRIBUTED_KEY, UNATTRIBUTED_NAME, gap, 'unattributed', 0, 0)
    }

    const totalAttrPct = exactPct + estimatedPct + unattributedPct
    const segments: QuotaAttributionSegment[] = Array.from(projectAcc.values())
      .map((row) => {
        let mode: AttributionMode = 'unattributed'
        if (row.projectKey !== UNATTRIBUTED_KEY) {
          mode = row.estimatedPct > row.exactPct ? 'estimated' : 'exact'
        }
        return {
          projectKey: row.projectKey,
          projectName: row.projectName,
          pct: round2(row.pct),
          shareOfUsedPct: totalAttrPct > 0 ? round2((row.pct / totalAttrPct) * 100) : 0,
          mode,
          estimatedTokens: Math.round(row.estimatedTokens * 100) / 100,
          turnCount: row.turnCount
        }
      })
      .sort((a, b) => {
        if (a.projectKey === UNATTRIBUTED_KEY && b.projectKey !== UNATTRIBUTED_KEY) return 1
        if (b.projectKey === UNATTRIBUTED_KEY && a.projectKey !== UNATTRIBUTED_KEY) return -1
        return b.pct - a.pct
      })

    let modeSummary: AttributionMode = 'unattributed'
    if (exactPct > 0 && estimatedPct === 0) modeSummary = 'exact'
    else if (estimatedPct > 0) modeSummary = 'estimated'
    else if (exactPct > 0) modeSummary = 'exact'

    accounts.push({
      maskedId: s.maskedId,
      accountGroupKey: s.accountGroupKey,
      provider: s.provider,
      label: s.label,
      accountLabel: s.accountLabel,
      displayName: s.displayName || '',
      maskedLabel: s.accountLabel,
      isCurrentAccount: s.isCurrentAccount === true,
      bucketLabel: s.bucketLabel,
      usedPct: round2(lastPt.usedPct),
      remainingPct: round2(Math.max(0, 100 - lastPt.usedPct)),
      resetAtMs,
      resetInMs,
      resetPassed,
      isDormant,
      cycleStartMs: firstPt.tSec * 1000,
      cycleDeltaSumPct: round2(cycleDeltaSumPct),
      pointCount: info.cyclePoints.length,
      lastSampleMs,
      modeSummary,
      exactPct: round2(exactPct),
      estimatedPct: round2(estimatedPct),
      unattributedPct: round2(unattributedPct),
      segments,
      recentDeltas: recentDeltas.slice(-MAX_RECENT_DELTAS).reverse(),
      sparkline: downsampleSparkline(info.cyclePoints, MAX_SPARKLINE_POINTS)
    })
  }

  // Sort active buckets before dormant ones
  accounts.sort((a, b) => {
    if (a.isDormant !== b.isDormant) return a.isDormant ? 1 : -1
    if (Math.abs((b.lastSampleMs || 0) - (a.lastSampleMs || 0)) > 3600_000) {
      return (b.lastSampleMs || 0) - (a.lastSampleMs || 0)
    }
    return b.usedPct - a.usedPct
  })

  // Step 4: Group buckets by account so AGY's gemini-5h + 3p-5h live cleanly in one account card
  const groupMap = new Map<string, AccountQuotaCard[]>()
  for (const a of accounts) {
    let list = groupMap.get(a.accountGroupKey)
    if (!list) {
      list = []
      groupMap.set(a.accountGroupKey, list)
    }
    list.push(a)
  }

  const groups: AccountQuotaGroup[] = Array.from(groupMap.entries()).map(([groupKey, buckets]) => {
    buckets.sort((a, b) => {
      if (a.isDormant !== b.isDormant) return a.isDormant ? 1 : -1
      return b.usedPct - a.usedPct
    })
    const activeBuckets = buckets.filter((b) => !b.isDormant)
    const isDormant = activeBuckets.length === 0
    const peakUsedPct = Math.max(...buckets.map((b) => b.usedPct))
    const minRemainingPct = Math.min(...buckets.map((b) => b.remainingPct))
    const lastSampleMs = Math.max(...buckets.map((b) => b.lastSampleMs || 0)) || null
    const hasEstimated = buckets.some((b) => b.modeSummary === 'estimated')
    const hasExact = buckets.some((b) => b.modeSummary === 'exact')
    const modeSummary: AttributionMode = hasEstimated ? 'estimated' : hasExact ? 'exact' : 'unattributed'
    const resolvedDisplay = buckets.find((b) => b.displayName)?.displayName || ''
    const isCurrentAccount = buckets.some((b) => b.isCurrentAccount)
    return {
      accountGroupKey: groupKey,
      provider: buckets[0].provider,
      accountLabel: buckets[0].accountLabel,
      displayName: resolvedDisplay,
      maskedLabel: buckets[0].accountLabel,
      isCurrentAccount,
      isDormant,
      peakUsedPct: round2(peakUsedPct),
      minRemainingPct: round2(minRemainingPct),
      lastSampleMs,
      modeSummary,
      buckets
    }
  })

  groups.sort((a, b) => {
    if (a.isDormant !== b.isDormant) return a.isDormant ? 1 : -1
    return b.peakUsedPct - a.peakUsedPct
  })

  // Assign contiguous 1-based maskedLabel per provider (fixes skipped numbering like 反重力 2/3/4)
  const providerSeq = new Map<string, number>()
  for (const g of groups) {
    const p = g.provider.toLowerCase()
    const nextIdx = (providerSeq.get(p) || 0) + 1
    providerSeq.set(p, nextIdx)
    const provTitle =
      p === 'antigravity'
        ? '反重力'
        : p === 'codex'
          ? 'Codex'
          : p === 'claude'
            ? 'Claude'
            : p === 'gemini'
              ? 'Gemini'
              : g.provider.toUpperCase()
    const maskedLabel = `${provTitle} ${nextIdx}`
    g.maskedLabel = maskedLabel
    if (!g.displayName) {
      g.displayName = maskedLabel
    }
    for (const b of g.buckets) {
      b.maskedLabel = maskedLabel
      if (!b.displayName) b.displayName = g.displayName
    }
  }

  const activeGroupCount = groups.filter((g) => !g.isDormant).length
  const dormantGroupCount = groups.length - activeGroupCount

  return {
    accounts,
    groups,
    activeGroupCount,
    dormantGroupCount,
    totalAccounts: accounts.length,
    warnings: data.warnings,
    generatedAtMs: nowMs
  }
}

function classifyCacheStatus(
  hitRate: number,
  updatedAtMs: number,
  nowMs: number,
  hasInput: boolean
): { status: CacheHealthStatus; label: string } {
  if (!hasInput) return { status: 'cold', label: '无缓存数据' }
  const idleMinutes = (nowMs - updatedAtMs) / 60_000
  if (idleMinutes > 60 && hitRate < 25) return { status: 'cold', label: '缓存可能失效' }
  if (hitRate >= 65) return { status: 'healthy', label: '健康' }
  if (hitRate >= 30) return { status: 'low', label: '偏低' }
  return { status: 'cold', label: '失效' }
}

function makeBreakdown(
  input: number,
  cached: number,
  cacheWrite: number,
  output: number,
  reasoning: number
): TokenBreakdown {
  const uncachedInput = normalizeUncachedInput(false, input, cached, cacheWrite)
  const totalTokens = uncachedInput + cached + cacheWrite + output
  const denom = uncachedInput + cached + cacheWrite
  const cacheHitRate = denom > 0 ? round2((cached / denom) * 100) : 0
  return {
    cached: Math.round(cached),
    cacheWrite: Math.round(cacheWrite),
    uncachedInput: Math.round(uncachedInput),
    output: Math.round(output),
    reasoning: Math.round(reasoning),
    totalTokens: Math.round(totalTokens),
    cacheHitRate
  }
}

export interface FocusHint {
  sessionIds?: string[]
  cwd?: string
  workspaceName?: string
}

function normCwdForMatch(p: string | undefined): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function sessionMatchesCwd(s: NormalizedSession, focusCwd: string): boolean {
  const f = normCwdForMatch(focusCwd)
  const sc = normCwdForMatch(s._rawCwd)
  if (!f || !sc) return false
  return sc === f || sc.startsWith(f + '/') || f.startsWith(sc + '/')
}

function pickFocusedSession(
  allSessions: NormalizedSession[],
  focusHint?: FocusHint | null
): NormalizedSession | null {
  if (!focusHint || allSessions.length === 0) return null

  // 1. Exact match by focused sessionId (raw or masked)
  const idSet = new Set(
    (focusHint.sessionIds || []).map((id) => String(id || '').trim().toLowerCase()).filter(Boolean)
  )
  if (idSet.size > 0) {
    const exactMatches = allSessions.filter((s) => {
      const raw = (s._rawSessionId || '').toLowerCase()
      const masked = s.sessionId.toLowerCase()
      return (raw && idSet.has(raw)) || idSet.has(masked)
    })
    if (exactMatches.length > 0) {
      exactMatches.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      return exactMatches[0]
    }
  }

  // 2. Latest session inside the focused workspace cwd
  if (focusHint.cwd) {
    const cwdMatches = allSessions.filter((s) => sessionMatchesCwd(s, focusHint.cwd!))
    if (cwdMatches.length > 0) {
      cwdMatches.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      return cwdMatches[0]
    }
  }

  // 3. Fallback by workspace display name only when cwd unavailable
  if (!focusHint.cwd && focusHint.workspaceName) {
    const target = focusHint.workspaceName.trim().toLowerCase()
    const nameMatches = allSessions.filter(
      (s) =>
        s.projectName.toLowerCase() === target ||
        s.projectName.toLowerCase().includes(target)
    )
    if (nameMatches.length > 0) {
      nameMatches.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      return nameMatches[0]
    }
  }

  return null
}

export function buildSessionsPayload(
  data: LoadedOrcaData,
  selectedKey?: string | null,
  nowMs = Date.now(),
  focusHint?: FocusHint | null
): SessionsPayload {
  const focusedSession = pickFocusedSession(data.sessions, focusHint)
  const recentBase = data.sessions.slice(0, MAX_SESSIONS)
  const recent =
    focusedSession && !recentBase.some((s) => s.key === focusedSession.key)
      ? [focusedSession, ...recentBase.slice(0, MAX_SESSIONS - 1)]
      : recentBase

  const items: SessionCardItem[] = recent.map((s) => {
    const cum = makeBreakdown(
      s.totals.input,
      s.totals.cached,
      s.totals.cacheWrite,
      s.totals.output,
      s.totals.reasoning
    )
    const lt = s.latestTurn
      ? makeBreakdown(
          s.latestTurn.input,
          s.latestTurn.cached,
          s.latestTurn.cacheWrite,
          s.latestTurn.output,
          s.latestTurn.reasoning
        )
      : null
    const cost = estimateCostUsd(s.model || s.latestTurn?.model, {
      uncachedInput: cum.uncachedInput,
      cached: cum.cached,
      cacheWrite: cum.cacheWrite,
      output: cum.output
    })
    const hasLatestInput = Boolean(lt && lt.uncachedInput + lt.cached + lt.cacheWrite > 0)
    const latestTurnHitRate: number | null = hasLatestInput && lt ? lt.cacheHitRate : null
    const cumulativeHitRate = cum.cacheHitRate
    const effectiveHitRate = latestTurnHitRate !== null ? latestTurnHitRate : cumulativeHitRate
    const health = classifyCacheStatus(
      effectiveHitRate,
      s.updatedAtMs,
      nowMs,
      cum.uncachedInput + cum.cached + cum.cacheWrite > 0
    )

    const lastActivityMs = Math.max(
      0,
      Math.round(s.latestTurn?.endedAtMs || s.latestTurn?.startedAtMs || s.updatedAtMs || 0)
    )

    return {
      key: s.key,
      source: s.source,
      sourceLabel: formatSourceLabel(s.source),
      title: s.title,
      projectKey: s.projectKey,
      projectName: s.projectName,
      model: s.model || 'unknown',
      updatedAtMs: s.updatedAtMs,
      lastActivityMs,
      running: s.running,
      turnCount: s.turnCount,
      cacheStatus: health.status,
      cacheStatusLabel: health.label,
      cacheHitRate: effectiveHitRate,
      latestTurnHitRate,
      cumulativeHitRate,
      isFocused: Boolean(focusedSession && s.key === focusedSession.key),
      latestTurn: lt,
      cumulative: cum,
      actualUsd: round4(cost.actualUsd),
      savedUsd: round4(cost.savedUsd),
      lastTps: round2(s.latestTurn?.tps || 0),
      lastTtftMs: Math.round(s.latestTurn?.ttftMs || 0)
    }
  })

  const defaultSessionKey = focusedSession?.key || items[0]?.key || null
  const pickedKey =
    selectedKey && items.some((i) => i.key === selectedKey)
      ? selectedKey
      : defaultSessionKey

  return {
    sessions: items,
    selectedKey: pickedKey,
    defaultSessionKey,
    hasFocusedMatch: Boolean(focusedSession),
    warnings: data.warnings,
    generatedAtMs: nowMs
  }
}

export function buildTrendSeries(
  data: LoadedOrcaData,
  days: number,
  nowMs = Date.now()
): DailyTrendPoint[] {
  const buckets = new Map<string, {
    cached: number
    uncachedInput: number
    cacheWrite: number
    output: number
    actualUsd: number
    savedUsd: number
    turns: number
  }>()
  const dayKeys: string[] = []
  for (let i = days - 1; i >= 0; i--) {
    const k = toLocalDayKey(startOfLocalDayMs(nowMs, -i))
    dayKeys.push(k)
    buckets.set(k, {
      cached: 0,
      uncachedInput: 0,
      cacheWrite: 0,
      output: 0,
      actualUsd: 0,
      savedUsd: 0,
      turns: 0
    })
  }
  const codexCoveredDays = new Set<string>()
  const firstDay = dayKeys[0]
  const lastDay = dayKeys[dayKeys.length - 1]

  for (const s of data.sessions) {
    if (s.turns.length > 0) {
      for (const t of s.turns) {
        const dk = toLocalDayKey(t.endedAtMs || t.startedAtMs)
        const b = buckets.get(dk)
        if (!b) continue
        const uncached = normalizeUncachedInput(false, t.input, t.cached, t.cacheWrite)
        const cost = estimateCostUsd(t.model || s.model, {
          uncachedInput: uncached,
          cached: t.cached,
          cacheWrite: t.cacheWrite,
          output: t.output
        })
        b.cached += t.cached
        b.uncachedInput += uncached
        b.cacheWrite += t.cacheWrite
        b.output += t.output
        b.actualUsd += cost.actualUsd
        b.savedUsd += cost.savedUsd
        b.turns += 1
        if (s.source === 'codex') codexCoveredDays.add(dk)
      }
    } else if (s.updatedAtMs > 0) {
      const dk = toLocalDayKey(s.updatedAtMs)
      const b = buckets.get(dk)
      if (!b) continue
      const uncached = normalizeUncachedInput(
        false,
        s.totals.input,
        s.totals.cached,
        s.totals.cacheWrite
      )
      const cost = estimateCostUsd(s.model, {
        uncachedInput: uncached,
        cached: s.totals.cached,
        cacheWrite: s.totals.cacheWrite,
        output: s.totals.output
      })
      b.cached += s.totals.cached
      b.uncachedInput += uncached
      b.cacheWrite += s.totals.cacheWrite
      b.output += s.totals.output
      b.actualUsd += cost.actualUsd
      b.savedUsd += cost.savedUsd
      b.turns += Math.max(1, s.turnCount)
      if (s.source === 'codex') codexCoveredDays.add(dk)
    }
  }

  for (const d of data.codexDaily) {
    if (d.day < firstDay || d.day > lastDay) continue
    if (codexCoveredDays.has(d.day)) continue
    const b = buckets.get(d.day)
    if (!b) continue
    const uncached = normalizeUncachedInput(true, d.input, d.cached, 0)
    const cost = estimateCostUsd(d.model, {
      uncachedInput: uncached,
      cached: d.cached,
      cacheWrite: 0,
      output: d.output
    })
    b.cached += d.cached
    b.uncachedInput += uncached
    b.output += d.output
    b.actualUsd += cost.actualUsd
    b.savedUsd += cost.savedUsd
    b.turns += d.eventCount
  }

  return dayKeys.map((day) => {
    const b = buckets.get(day)!
    const totalTokens = b.cached + b.uncachedInput + b.cacheWrite + b.output
    const netTokens = b.uncachedInput + b.output
    const denom = b.cached + b.uncachedInput + b.cacheWrite
    return {
      day,
      label: formatDayShortLabel(day),
      totalTokens: Math.round(totalTokens),
      netTokens: Math.round(netTokens),
      cached: Math.round(b.cached),
      uncachedInput: Math.round(b.uncachedInput),
      output: Math.round(b.output),
      actualUsd: round4(b.actualUsd),
      savedUsd: round4(b.savedUsd),
      turns: Math.round(b.turns),
      cacheHitRate: denom > 0 ? round2((b.cached / denom) * 100) : 0
    }
  })
}

function weekStartKey(dayKey: string): { key: string; label: string } {
  const parts = dayKey.split('-').map(Number)
  const d = new Date(parts[0], parts[1] - 1, parts[2])
  const dow = (d.getDay() + 6) % 7 // Monday = 0
  d.setDate(d.getDate() - dow)
  const key = toLocalDayKey(d.getTime())
  return { key, label: `${d.getMonth() + 1}/${d.getDate()}周` }
}

/**
 * Builds the all-time history trend series:
 * - Span <= 30 days: daily bars.
 * - Span > 30 days: weekly bars if <= 24 weeks, otherwise monthly bars (YYYY-MM).
 */
export function buildAllTimeTrendSeries(
  data: LoadedOrcaData,
  nowMs = Date.now()
): DailyTrendPoint[] {
  const dailyBuckets = new Map<string, {
    cached: number
    uncachedInput: number
    cacheWrite: number
    output: number
    actualUsd: number
    savedUsd: number
    turns: number
  }>()
  const getDayBucket = (dk: string) => {
    let b = dailyBuckets.get(dk)
    if (!b) {
      b = { cached: 0, uncachedInput: 0, cacheWrite: 0, output: 0, actualUsd: 0, savedUsd: 0, turns: 0 }
      dailyBuckets.set(dk, b)
    }
    return b
  }
  const codexCoveredDays = new Set<string>()
  const endDay = toLocalDayKey(nowMs)

  for (const s of data.sessions) {
    if (s.turns.length > 0) {
      for (const t of s.turns) {
        const ts = t.endedAtMs || t.startedAtMs
        if (ts <= 0 || ts > nowMs + 60_000) continue
        const dk = toLocalDayKey(ts)
        const b = getDayBucket(dk)
        const uncached = normalizeUncachedInput(false, t.input, t.cached, t.cacheWrite)
        const cost = estimateCostUsd(t.model || s.model, {
          uncachedInput: uncached,
          cached: t.cached,
          cacheWrite: t.cacheWrite,
          output: t.output
        })
        b.cached += t.cached
        b.uncachedInput += uncached
        b.cacheWrite += t.cacheWrite
        b.output += t.output
        b.actualUsd += cost.actualUsd
        b.savedUsd += cost.savedUsd
        b.turns += 1
        if (s.source === 'codex') codexCoveredDays.add(dk)
      }
    } else if (s.updatedAtMs > 0 && s.updatedAtMs <= nowMs + 60_000) {
      const dk = toLocalDayKey(s.updatedAtMs)
      const b = getDayBucket(dk)
      const uncached = normalizeUncachedInput(false, s.totals.input, s.totals.cached, s.totals.cacheWrite)
      const cost = estimateCostUsd(s.model, {
        uncachedInput: uncached,
        cached: s.totals.cached,
        cacheWrite: s.totals.cacheWrite,
        output: s.totals.output
      })
      b.cached += s.totals.cached
      b.uncachedInput += uncached
      b.cacheWrite += s.totals.cacheWrite
      b.output += s.totals.output
      b.actualUsd += cost.actualUsd
      b.savedUsd += cost.savedUsd
      b.turns += Math.max(1, s.turnCount)
      if (s.source === 'codex') codexCoveredDays.add(dk)
    }
  }

  for (const d of data.codexDaily) {
    if (d.day > endDay) continue
    if (codexCoveredDays.has(d.day)) continue
    const b = getDayBucket(d.day)
    const uncached = normalizeUncachedInput(true, d.input, d.cached, 0)
    const cost = estimateCostUsd(d.model, {
      uncachedInput: uncached,
      cached: d.cached,
      cacheWrite: 0,
      output: d.output
    })
    b.cached += d.cached
    b.uncachedInput += uncached
    b.output += d.output
    b.actualUsd += cost.actualUsd
    b.savedUsd += cost.savedUsd
    b.turns += d.eventCount
  }

  const dayKeys = Array.from(dailyBuckets.keys()).sort()
  if (dayKeys.length === 0) return []

  const firstParts = dayKeys[0].split('-').map(Number)
  const lastParts = dayKeys[dayKeys.length - 1].split('-').map(Number)
  const firstMs = new Date(firstParts[0], firstParts[1] - 1, firstParts[2]).getTime()
  const lastMs = new Date(lastParts[0], lastParts[1] - 1, lastParts[2]).getTime()
  const spanDays = Math.round((lastMs - firstMs) / 86_400_000) + 1

  const toPoint = (key: string, label: string, b: { cached: number; uncachedInput: number; cacheWrite: number; output: number; actualUsd: number; savedUsd: number; turns: number }): DailyTrendPoint => {
    const totalTokens = b.cached + b.uncachedInput + b.cacheWrite + b.output
    const netTokens = b.uncachedInput + b.output
    const denom = b.cached + b.uncachedInput + b.cacheWrite
    return {
      day: key,
      label,
      totalTokens: Math.round(totalTokens),
      netTokens: Math.round(netTokens),
      cached: Math.round(b.cached),
      uncachedInput: Math.round(b.uncachedInput),
      output: Math.round(b.output),
      actualUsd: round4(b.actualUsd),
      savedUsd: round4(b.savedUsd),
      turns: Math.round(b.turns),
      cacheHitRate: denom > 0 ? round2((b.cached / denom) * 100) : 0
    }
  }

  if (spanDays <= 30) {
    return dayKeys.map((dk) => toPoint(dk, formatDayShortLabel(dk), dailyBuckets.get(dk)!))
  }

  // Try weekly grouping
  const weekBuckets = new Map<string, { label: string; cached: number; uncachedInput: number; cacheWrite: number; output: number; actualUsd: number; savedUsd: number; turns: number }>()
  for (const dk of dayKeys) {
    const { key, label } = weekStartKey(dk)
    const src = dailyBuckets.get(dk)!
    let wb = weekBuckets.get(key)
    if (!wb) {
      wb = { label, cached: 0, uncachedInput: 0, cacheWrite: 0, output: 0, actualUsd: 0, savedUsd: 0, turns: 0 }
      weekBuckets.set(key, wb)
    }
    wb.cached += src.cached
    wb.uncachedInput += src.uncachedInput
    wb.cacheWrite += src.cacheWrite
    wb.output += src.output
    wb.actualUsd += src.actualUsd
    wb.savedUsd += src.savedUsd
    wb.turns += src.turns
  }
  if (weekBuckets.size <= 24) {
    return Array.from(weekBuckets.keys())
      .sort()
      .map((wk) => {
        const wb = weekBuckets.get(wk)!
        return toPoint(wk, wb.label, wb)
      })
  }

  // Fallback to monthly grouping (YYYY-MM)
  const monthBuckets = new Map<string, { cached: number; uncachedInput: number; cacheWrite: number; output: number; actualUsd: number; savedUsd: number; turns: number }>()
  for (const dk of dayKeys) {
    const mk = dk.slice(0, 7)
    const src = dailyBuckets.get(dk)!
    let mb = monthBuckets.get(mk)
    if (!mb) {
      mb = { cached: 0, uncachedInput: 0, cacheWrite: 0, output: 0, actualUsd: 0, savedUsd: 0, turns: 0 }
      monthBuckets.set(mk, mb)
    }
    mb.cached += src.cached
    mb.uncachedInput += src.uncachedInput
    mb.cacheWrite += src.cacheWrite
    mb.output += src.output
    mb.actualUsd += src.actualUsd
    mb.savedUsd += src.savedUsd
    mb.turns += src.turns
  }
  return Array.from(monthBuckets.keys())
    .sort()
    .slice(-24)
    .map((mk) => toPoint(mk, mk, monthBuckets.get(mk)!))
}

export function buildProjectDetailPayload(
  data: LoadedOrcaData,
  projectId: string,
  range: RangeKey = 'today',
  nowMs = Date.now()
): ProjectDetailPayload {
  const startMs = rangeStartMs(range, nowMs)
  const startDay = range === 'all' ? '0000-01-01' : toLocalDayKey(startMs)
  const endDay = toLocalDayKey(nowMs)
  const targetKey = String(projectId || '').trim()

  const modelMap = new Map<string, {
    tokens: number
    uncachedInput: number
    cached: number
    cacheWrite: number
    output: number
    costUsd: number
    savedUsd: number
    turnCount: number
  }>()

  const sessionMap = new Map<string, {
    sessionKey: string
    sessionId: string
    source: string
    sourceLabel: string
    title: string
    model: string
    tokens: number
    uncachedInput: number
    cached: number
    cacheWrite: number
    output: number
    costUsd: number
    savedUsd: number
    turnCount: number
    updatedAt: number
    canResume: boolean
  }>()

  const codexCoveredDays = new Set<string>()
  let projectName = targetKey.replace(/^proj:/, '') || '未命名项目'

  const addModel = (
    modelRaw: string,
    uncached: number,
    cached: number,
    cacheWrite: number,
    output: number,
    costUsd: number,
    savedUsd: number,
    turns: number
  ) => {
    const model = modelRaw || 'unknown'
    let m = modelMap.get(model)
    if (!m) {
      m = { tokens: 0, uncachedInput: 0, cached: 0, cacheWrite: 0, output: 0, costUsd: 0, savedUsd: 0, turnCount: 0 }
      modelMap.set(model, m)
    }
    m.tokens += uncached + cached + cacheWrite + output
    m.uncachedInput += uncached
    m.cached += cached
    m.cacheWrite += cacheWrite
    m.output += output
    m.costUsd += costUsd
    m.savedUsd += savedUsd
    m.turnCount += turns
  }

  // First record codex days covered across ALL storage sessions (strict day-level single-source guard)
  for (const s of data.sessions) {
    if (s.source !== 'codex') continue
    if (s.turns.length > 0) {
      for (const t of s.turns) {
        const ts = t.endedAtMs || t.startedAtMs
        if (ts >= startMs && ts <= nowMs + 60_000) codexCoveredDays.add(toLocalDayKey(ts))
      }
    } else if (s.updatedAtMs >= startMs && s.updatedAtMs <= nowMs + 60_000) {
      codexCoveredDays.add(toLocalDayKey(s.updatedAtMs))
    }
  }

  // Authoritative storage sessions for this project
  for (const s of data.sessions) {
    if (s.projectKey !== targetKey) continue
    projectName = s.projectName
    let sTokens = 0
    let sUncached = 0
    let sCached = 0
    let sWrite = 0
    let sOutput = 0
    let sCost = 0
    let sSaved = 0
    let sTurns = 0
    let sLatestTs = 0

    if (s.turns.length > 0) {
      for (const t of s.turns) {
        const ts = t.endedAtMs || t.startedAtMs
        if (ts < startMs || ts > nowMs + 60_000) continue
        const uncached = normalizeUncachedInput(false, t.input, t.cached, t.cacheWrite)
        const total = uncached + t.cached + t.cacheWrite + t.output
        const model = t.model || s.model || 'unknown'
        const cost = estimateCostUsd(model, {
          uncachedInput: uncached,
          cached: t.cached,
          cacheWrite: t.cacheWrite,
          output: t.output
        })
        addModel(model, uncached, t.cached, t.cacheWrite, t.output, cost.actualUsd, cost.savedUsd, 1)
        sTokens += total
        sUncached += uncached
        sCached += t.cached
        sWrite += t.cacheWrite
        sOutput += t.output
        sCost += cost.actualUsd
        sSaved += cost.savedUsd
        sTurns += 1
        if (ts > sLatestTs) sLatestTs = ts
      }
    } else if (s.updatedAtMs >= startMs && s.updatedAtMs <= nowMs + 60_000) {
      const uncached = normalizeUncachedInput(false, s.totals.input, s.totals.cached, s.totals.cacheWrite)
      const total = uncached + s.totals.cached + s.totals.cacheWrite + s.totals.output
      const model = s.model || 'unknown'
      const cost = estimateCostUsd(model, {
        uncachedInput: uncached,
        cached: s.totals.cached,
        cacheWrite: s.totals.cacheWrite,
        output: s.totals.output
      })
      const turns = Math.max(1, s.turnCount)
      addModel(model, uncached, s.totals.cached, s.totals.cacheWrite, s.totals.output, cost.actualUsd, cost.savedUsd, turns)
      sTokens = total
      sUncached = uncached
      sCached = s.totals.cached
      sWrite = s.totals.cacheWrite
      sOutput = s.totals.output
      sCost = cost.actualUsd
      sSaved = cost.savedUsd
      sTurns = turns
      sLatestTs = s.updatedAtMs
    }

    if (sTokens > 0 || sTurns > 0) {
      sessionMap.set(s.key, {
        sessionKey: s.key,
        sessionId: s.sessionId,
        source: s.source,
        sourceLabel: formatSourceLabel(s.source),
        title: s.title,
        model: s.model || 'unknown',
        tokens: sTokens,
        uncachedInput: sUncached,
        cached: sCached,
        cacheWrite: sWrite,
        output: sOutput,
        costUsd: sCost,
        savedUsd: sSaved,
        turnCount: sTurns,
        updatedAt: sLatestTs || s.updatedAtMs,
        canResume: Boolean(s._rawSessionId)
      })
    }
  }

  // Backfill from codexDaily ONLY for days absent from storage.json Codex data
  for (const d of data.codexDaily) {
    if (d.projectKey !== targetKey) continue
    if (d.day < startDay || d.day > endDay) continue
    if (codexCoveredDays.has(d.day)) continue
    projectName = d.projectName
    const uncached = normalizeUncachedInput(true, d.input, d.cached, 0)
    const model = d.model || 'unknown'
    const cost = estimateCostUsd(model, {
      uncachedInput: uncached,
      cached: d.cached,
      cacheWrite: 0,
      output: d.output
    })
    addModel(model, uncached, d.cached, 0, d.output, cost.actualUsd, cost.savedUsd, d.eventCount)
  }

  let totalTokens = 0
  let totalCached = 0
  let totalCacheDenom = 0
  let totalActualUsd = 0
  let totalSavedUsd = 0
  let totalTurns = 0

  const models: ProjectModelBreakdownRow[] = Array.from(modelMap.entries())
    .map(([model, m]) => {
      totalTokens += m.tokens
      totalCached += m.cached
      totalCacheDenom += m.uncachedInput + m.cached + m.cacheWrite
      totalActualUsd += m.costUsd
      totalSavedUsd += m.savedUsd
      totalTurns += m.turnCount
      const denom = m.uncachedInput + m.cached + m.cacheWrite
      return {
        model,
        tokens: Math.round(m.tokens),
        sharePct: 0,
        cacheHitRate: denom > 0 ? round2((m.cached / denom) * 100) : 0,
        costUsd: round4(m.costUsd),
        costSharePct: 0,
        savedUsd: round4(m.savedUsd),
        turnCount: Math.round(m.turnCount)
      }
    })
    .sort((a, b) => b.tokens - a.tokens)

  for (const m of models) {
    m.sharePct = totalTokens > 0 ? round2((m.tokens / totalTokens) * 100) : 0
    m.costSharePct = totalActualUsd > 0 ? round2((m.costUsd / totalActualUsd) * 100) : 0
  }

  const sessions: ProjectSessionItem[] = Array.from(sessionMap.values())
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 30)
    .map((s) => {
      const denom = s.uncachedInput + s.cached + s.cacheWrite
      return {
        sessionKey: s.sessionKey,
        sessionId: s.sessionId,
        source: s.source,
        sourceLabel: s.sourceLabel,
        title: s.title,
        model: s.model,
        tokens: Math.round(s.tokens),
        sharePct: totalTokens > 0 ? round2((s.tokens / totalTokens) * 100) : 0,
        turnCount: Math.round(s.turnCount),
        cacheHitRate: denom > 0 ? round2((s.cached / denom) * 100) : 0,
        costUsd: round4(s.costUsd),
        savedUsd: round4(s.savedUsd),
        updatedAt: s.updatedAt,
        canResume: s.canResume
      }
    })

  return {
    projectId: targetKey,
    projectName,
    range,
    rangeLabel: rangeLabel(range),
    totalTokens: Math.round(totalTokens),
    cacheHitRate: totalCacheDenom > 0 ? round2((totalCached / totalCacheDenom) * 100) : 0,
    actualUsd: round4(totalActualUsd),
    savedUsd: round4(totalSavedUsd),
    totalTurns: Math.round(totalTurns),
    models,
    sessions,
    warnings: data.warnings,
    generatedAtMs: nowMs
  }
}

export function clampCacheTtlSec(rawMinutes?: number): number {
  const n = Number(rawMinutes)
  const mins = Number.isFinite(n) ? Math.min(60, Math.max(1, n)) : 5
  return Math.round(mins * 60)
}

export function buildDashboardPayload(
  data: LoadedOrcaData,
  range: RangeKey = 'today',
  selectedSessionKey?: string | null,
  nowMs = Date.now(),
  focusHint?: FocusHint | null,
  cacheTtlMinutes = 5
): DashboardPayload {
  const projects = buildProjectsPayload(data, range, nowMs)
  const quotas = buildQuotaPayload(data, nowMs)
  const sessions = buildSessionsPayload(data, selectedSessionKey, nowMs, focusHint)
  const trend7d = buildTrendSeries(data, 7, nowMs)
  const trend30d = buildTrendSeries(data, 30, nowMs)
  const trendAll = buildAllTimeTrendSeries(data, nowMs)

  return {
    range: projects.range,
    rangeLabel: projects.rangeLabel,
    kpi: projects.kpi,
    projects: projects.projects,
    modelDistribution: projects.modelDistribution,
    quotas: quotas.accounts,
    quotaGroups: quotas.groups,
    activeQuotaGroups: quotas.activeGroupCount,
    dormantQuotaGroups: quotas.dormantGroupCount,
    sessions: sessions.sessions,
    selectedSessionKey: sessions.selectedKey,
    defaultSessionKey: sessions.defaultSessionKey,
    hasFocusedMatch: sessions.hasFocusedMatch,
    cacheTtlSec: clampCacheTtlSec(cacheTtlMinutes),
    trend7d,
    trend30d,
    trendAll,
    sources: data.sources,
    warnings: data.warnings,
    generatedAtMs: nowMs
  }
}

export function formatCompactTokens(tokens: number): string {
  const n = Math.max(0, Number(tokens) || 0)
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return `${Math.round(n)}`
}
