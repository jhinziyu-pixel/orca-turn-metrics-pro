export type RangeKey = 'today' | '7d' | '30d' | 'all'

export type ComplexityLevel = 'light' | 'regular' | 'medium' | 'heavy'

export type AttributionMode = 'exact' | 'estimated' | 'unattributed'

export type CacheHealthStatus = 'healthy' | 'low' | 'cold'

export interface ModelPricePerM {
  input: number
  cached: number
  cacheWrite: number
  output: number
}

export interface NormalizedTurn {
  startedAtMs: number
  endedAtMs: number
  model: string
  input: number
  cached: number
  cacheWrite: number
  output: number
  reasoning: number
  ttftMs: number
  tps: number
  live: boolean
}

export interface NormalizedSession {
  /** Strictly hashed non-reversible session key */
  key: string
  source: string
  /** Strictly hashed or masked session ID (no raw UUID/PII) */
  sessionId: string
  /** Internal only (never serialized to panel payload): raw sessionId for worker-side jump */
  _rawSessionId?: string
  /** Internal only (never serialized to panel payload): raw cwd for worker-side workspace matching */
  _rawCwd?: string
  title: string
  projectKey: string
  projectName: string
  model: string
  updatedAtMs: number
  /** Best available timestamp (ms) of latest turn activity for cache TTL countdown */
  lastActivityMs: number
  running: boolean
  turnCount: number
  totals: {
    input: number
    cached: number
    cacheWrite: number
    output: number
    reasoning: number
    totalTokens: number
    cachePct: number
  }
  latestTurn: NormalizedTurn | null
  turns: NormalizedTurn[]
  hasTurnDetails: boolean
}

export interface CodexDailyRecord {
  day: string
  model: string
  projectKey: string
  projectName: string
  eventCount: number
  input: number
  cached: number
  output: number
  reasoning: number
  totalTokens: number
}

export interface QuotaPoint {
  tSec: number
  usedPct: number
  resetAtSec: number | null
}

export interface LiveAccountMeta {
  /** Keyed by `${provider}|${rawAccountId}` (lowercased) -> safe short display name (never full email) */
  displayNames: Map<string, string>
  /** Keyed by provider (lowercased) -> active/selected raw account id */
  currentAccountIds: Map<string, string>
}

export interface QuotaSeries {
  /** Strictly masked non-reversible internal key (hash-based) */
  maskedId: string
  /** Strictly masked account group key (hash-based) */
  accountGroupKey: string
  /** Provider short name, e.g. antigravity, codex */
  provider: string
  /** Whether the raw account identifier is the literal `default` bucket */
  isDefaultAccount?: boolean
  /** Display short label, e.g. AGY-1 · Gemini 5h */
  label: string
  /** Account group label, e.g. AGY-1 */
  accountLabel: string
  /** Optional safe short account name (alias or email local-part, never full email) */
  displayName?: string
  /** True when this account is the currently active/selected account */
  isCurrentAccount?: boolean
  /** Bucket label, e.g. Gemini 5h / 3P 5h / 5h 额度 */
  bucketLabel: string
  /** Window duration in minutes (300 for 5h) */
  windowMinutes: number
  points: QuotaPoint[]
}

export interface DataSourceStatus {
  id: 'storage' | 'codex' | 'readings' | 'worktree'
  label: string
  ok: boolean
  warning?: string
  recordCount: number
}

export interface LoadedOrcaData {
  sessions: NormalizedSession[]
  codexDaily: CodexDailyRecord[]
  quotaSeries: QuotaSeries[]
  worktreeLabels: Map<string, string>
  sources: DataSourceStatus[]
  warnings: string[]
  loadedAtMs: number
}

export interface CostEstimate {
  actualUsd: number
  savedUsd: number
  baselineUsd: number
  priced: boolean
}

export interface ProjectTopModel {
  label: string
  sharePct: number
}

export interface GlobalModelDistributionRow {
  model: string
  label: string
  tokens: number
  netTokens: number
  sharePct: number
  cacheHitRate: number
  actualUsd: number
  costUsd: number
  costSharePct: number
  savedUsd: number
  turns: number
}

export interface ProjectUsageRow {
  projectKey: string
  projectName: string
  sources: string[]
  totalTokens: number
  netTokens: number
  input: number
  cached: number
  cacheWrite: number
  uncachedInput: number
  output: number
  reasoning: number
  cacheHitRate: number
  actualUsd: number
  savedUsd: number
  turns: number
  sessions: number
  sharePct: number
  complexity: ComplexityLevel
  complexityLabel: string
  topModels: ProjectTopModel[]
}

export interface ProjectSummaryKpi {
  totalTokens: number
  netTokens: number
  uncachedInputTokens: number
  outputTokens: number
  cacheHitRate: number
  actualUsd: number
  savedUsd: number
  activeProjects: number
  totalTurns: number
  totalSessions: number
}

export interface QuotaAttributionSegment {
  projectKey: string
  projectName: string
  pct: number
  shareOfUsedPct: number
  mode: AttributionMode
  estimatedTokens: number
  turnCount: number
}

export interface QuotaDeltaEvent {
  t0Sec: number
  t1Sec: number
  deltaPct: number
  mode: AttributionMode
  topProject: string
}

export interface AccountQuotaCard {
  maskedId: string
  accountGroupKey: string
  provider: string
  label: string
  accountLabel: string
  displayName: string
  maskedLabel: string
  isCurrentAccount: boolean
  bucketLabel: string
  usedPct: number
  remainingPct: number
  resetAtMs: number | null
  resetInMs: number | null
  resetPassed: boolean
  isDormant: boolean
  cycleStartMs: number | null
  cycleDeltaSumPct: number
  pointCount: number
  lastSampleMs: number | null
  modeSummary: AttributionMode
  exactPct: number
  estimatedPct: number
  unattributedPct: number
  segments: QuotaAttributionSegment[]
  recentDeltas: QuotaDeltaEvent[]
  sparkline: Array<{ tMs: number; pct: number }>
}

export interface AccountQuotaGroup {
  accountGroupKey: string
  provider: string
  accountLabel: string
  displayName: string
  maskedLabel: string
  isCurrentAccount: boolean
  isDormant: boolean
  peakUsedPct: number
  minRemainingPct: number
  lastSampleMs: number | null
  modeSummary: AttributionMode
  buckets: AccountQuotaCard[]
}

export interface TokenBreakdown {
  cached: number
  cacheWrite: number
  uncachedInput: number
  output: number
  reasoning: number
  totalTokens: number
  cacheHitRate: number
}

export interface SessionCardItem {
  key: string
  source: string
  sourceLabel: string
  title: string
  projectKey: string
  projectName: string
  model: string
  updatedAtMs: number
  /** Best available timestamp (ms) of latest turn activity for cache TTL countdown */
  lastActivityMs: number
  running: boolean
  turnCount: number
  cacheStatus: CacheHealthStatus
  cacheStatusLabel: string
  /** Effective hit rate (kept for backward compatibility; mirrors latestTurnHitRate when available, else cumulativeHitRate) */
  cacheHitRate: number
  /** Latest turn cache hit rate (0-100), or null when the session has no latest turn input */
  latestTurnHitRate: number | null
  /** Cumulative session cache hit rate (0-100) using unified formula */
  cumulativeHitRate: number
  /** True when this session matches the currently focused Orca window/workspace */
  isFocused: boolean
  latestTurn: TokenBreakdown | null
  cumulative: TokenBreakdown
  actualUsd: number
  savedUsd: number
  lastTps: number
  lastTtftMs: number
}

export interface DailyTrendPoint {
  day: string
  label: string
  totalTokens: number
  netTokens: number
  cached: number
  uncachedInput: number
  output: number
  actualUsd: number
  savedUsd: number
  turns: number
  cacheHitRate: number
}

export interface ProjectsPayload {
  range: RangeKey
  rangeLabel: string
  kpi: ProjectSummaryKpi
  projects: ProjectUsageRow[]
  modelDistribution: GlobalModelDistributionRow[]
  warnings: string[]
  sources: DataSourceStatus[]
  generatedAtMs: number
}

export interface QuotaPayload {
  accounts: AccountQuotaCard[]
  groups: AccountQuotaGroup[]
  activeGroupCount: number
  dormantGroupCount: number
  totalAccounts: number
  warnings: string[]
  generatedAtMs: number
}

export interface SessionsPayload {
  sessions: SessionCardItem[]
  selectedKey: string | null
  defaultSessionKey: string | null
  hasFocusedMatch: boolean
  warnings: string[]
  generatedAtMs: number
}

export interface ProjectModelBreakdownRow {
  model: string
  tokens: number
  sharePct: number
  cacheHitRate: number
  costUsd: number
  costSharePct: number
  savedUsd: number
  turnCount: number
}

export interface ProjectSessionItem {
  sessionKey: string
  sessionId: string
  source: string
  sourceLabel: string
  title: string
  model: string
  tokens: number
  sharePct: number
  turnCount: number
  cacheHitRate: number
  costUsd: number
  savedUsd: number
  updatedAt: number
  canResume: boolean
}

export interface ProjectDetailPayload {
  projectId: string
  projectName: string
  range: RangeKey
  rangeLabel: string
  totalTokens: number
  cacheHitRate: number
  actualUsd: number
  savedUsd: number
  totalTurns: number
  models: ProjectModelBreakdownRow[]
  sessions: ProjectSessionItem[]
  warnings: string[]
  generatedAtMs: number
}

export interface DashboardPayload {
  range: RangeKey
  rangeLabel: string
  kpi: ProjectSummaryKpi
  projects: ProjectUsageRow[]
  modelDistribution: GlobalModelDistributionRow[]
  quotas: AccountQuotaCard[]
  quotaGroups: AccountQuotaGroup[]
  activeQuotaGroups: number
  dormantQuotaGroups: number
  sessions: SessionCardItem[]
  selectedSessionKey: string | null
  defaultSessionKey: string | null
  hasFocusedMatch: boolean
  /** Configured prompt cache TTL window in seconds (clamped 60..3600, default 300) */
  cacheTtlSec: number
  trend7d: DailyTrendPoint[]
  trend30d: DailyTrendPoint[]
  trendAll: DailyTrendPoint[]
  sources: DataSourceStatus[]
  warnings: string[]
  generatedAtMs: number
  payloadBytes?: number
}
