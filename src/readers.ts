import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  CodexDailyRecord,
  DataSourceStatus,
  LiveAccountMeta,
  LoadedOrcaData,
  NormalizedSession,
  NormalizedTurn,
  QuotaPoint,
  QuotaSeries
} from './types.ts'

export function defaultOrcaDataRoot(): string {
  const envOverride = process.env.ORCA_DATA_DIR
  if (envOverride && envOverride.trim()) {
    return path.resolve(envOverride.trim())
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    return path.join(appData, 'orca')
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'orca')
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'orca')
}

export interface OrcaDataPaths {
  storagePath: string
  codexPath: string
  readingsPath: string
  worktreePath: string
}

export function resolveOrcaDataPaths(dataRootOverride?: string): OrcaDataPaths {
  const root = dataRootOverride && dataRootOverride.trim()
    ? path.resolve(dataRootOverride.trim())
    : defaultOrcaDataRoot()
  return {
    storagePath: path.join(root, 'plugins-data', 'lciop123.turn-metrics', 'storage.json'),
    codexPath: path.join(root, 'orca-codex-usage.json'),
    readingsPath: path.join(root, 'orca-usage-readings.json'),
    worktreePath: path.join(root, 'orca-usage-worktree-history.json')
  }
}

function readJsonSafe(filePath: string): { ok: true; data: any } | { ok: false; warning: string } {
  try {
    if (!fs.existsSync(filePath)) {
      return { ok: false, warning: '文件不存在' }
    }
    const raw = fs.readFileSync(filePath, 'utf8')
    if (!raw || !raw.trim()) {
      return { ok: false, warning: '文件为空' }
    }
    return { ok: true, data: JSON.parse(raw) }
  } catch {
    return { ok: false, warning: 'JSON 解析失败或无读取权限' }
  }
}

/**
 * Redacts emails, Bearer tokens, common API keys, UUIDs, and local filesystem absolute paths.
 */
export function sanitizeText(raw: unknown, maxLen = 72): string {
  const cleaned = String(raw ?? '').replace(/[\r\n\t]+/g, ' ').trim()
  if (!cleaned) return ''
  const redacted = cleaned
    .replace(/\bBearer\s+\S+/gi, 'Bearer [已隐藏]')
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[邮箱已隐藏]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[ID]')
    .replace(/\b(?:sk|pk|ghp|gho|ghu|ghs|glpat|xoxb|xoxp|ya29|AIza|AKIA)[-_a-zA-Z0-9]{12,}\b/g, '[密钥已隐藏]')
    .replace(/[A-Za-z]:\\(?:[^\\/:*?"<>|\s]+\\)*[^\\/:*?"<>|\s]*/g, '[路径]')
    .replace(/\/(?:Users|home|root|var|etc|tmp)\/[^\s,;)]+/g, '[路径]')
  return maxLen > 0 && redacted.length > maxLen ? redacted.slice(0, maxLen - 1) + '…' : redacted
}

function normalizePathForMatch(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function extractBaseName(raw: string): string {
  const cleaned = String(raw || '').replace(/\\/g, '/').replace(/\/+$/, '').trim()
  if (!cleaned) return '未命名项目'
  const parts = cleaned.split('/').filter(Boolean)
  if (parts.length === 0) return '未命名项目'
  const last = parts[parts.length - 1]
  // Never expose full paths or sensitive segments as project name
  return sanitizeText(last, 48) || '未命名项目'
}

export function safeProjectLabel(label: string | undefined): string {
  const raw = String(label || '').trim()
  if (!raw || raw === '~') return '主目录 / 通用会话'
  if (raw.includes('/') || raw.includes('\\')) {
    const base = extractBaseName(raw)
    return base === '~' ? '主目录 / 通用会话' : base
  }
  const clean = sanitizeText(raw, 48)
  if (!clean || clean === '~') return '主目录 / 通用会话'
  return clean
}

export function parseWorktreeLabels(raw: any): Map<string, string> {
  const map = new Map<string, string>()
  const list = raw && Array.isArray(raw.worktrees) ? raw.worktrees : []
  for (const item of list) {
    if (!Array.isArray(item) || item.length < 2) continue
    const key = String(item[0] || '')
    const label = safeProjectLabel(String(item[1] || ''))
    if (!key || !label) continue
    map.set(normalizePathForMatch(key), label)
    const sepIdx = key.indexOf('::')
    if (sepIdx >= 0) {
      const pathPart = key.slice(sepIdx + 2)
      if (pathPart) {
        map.set(normalizePathForMatch(pathPart), label)
      }
    }
  }
  return map
}

const KNOWN_PROJECT_ZH_ALIASES: Array<{ re: RegExp; name: string }> = [
  { re: /^turn-metrics-pro$/i, name: '额度与项目看板（turn-metrics-pro）' },
  { re: /^orca$/i, name: 'Orca客户端（orca）' },
  { re: /^Readonly code health audit$/i, name: '只读代码体检（Readonly code health audit）' },
  { re: /^Audit readonly repo checkup$/i, name: '只读仓库巡检（Audit readonly repo checkup）' }
]

export function parseProjectAliasesSetting(raw: unknown): Map<string, string> {
  const map = new Map<string, string>()
  if (!raw) return map
  let obj: Record<string, unknown> | null = null
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>
      }
    } catch {
      return map
    }
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>
  }
  if (!obj) return map
  for (const [k, v] of Object.entries(obj)) {
    const key = String(k || '').trim()
    const val = safeProjectLabel(typeof v === 'string' ? v : '')
    if (key && val) {
      map.set(key.toLowerCase(), val)
    }
  }
  return map
}

function mapAliasToZh(rawName: string): string | null {
  const clean = rawName.trim()
  for (const item of KNOWN_PROJECT_ZH_ALIASES) {
    if (item.re.test(clean)) return item.name
  }
  return null
}

function isHomeDirPath(normPath: string): boolean {
  if (!normPath || normPath === '~') return true
  const homeNorm = normalizePathForMatch(os.homedir())
  if (homeNorm && normPath === homeNorm) return true
  if (/^[a-z]:\/users\/[^/]+$/i.test(normPath)) return true
  if (/^\/(?:users|home)\/[^/]+$/i.test(normPath)) return true
  return false
}

function normalizeMatchedLabel(label: string): string {
  const trimmed = label.trim()
  if (!trimmed || trimmed === '~') return '主目录 / 通用会话'
  return mapAliasToZh(trimmed) || trimmed
}

export function resolveProjectIdentity(
  cwdOrWorktree: string | undefined,
  worktreeLabels: Map<string, string>,
  fallbackLabel?: string
): { projectKey: string; projectName: string } {
  const raw = String(cwdOrWorktree || '').trim()
  if (!raw) {
    const cleanFallback = fallbackLabel ? safeProjectLabel(fallbackLabel) : ''
    if (cleanFallback) {
      const zh = normalizeMatchedLabel(cleanFallback)
      return { projectKey: 'proj:' + zh.toLowerCase(), projectName: zh }
    }
    return { projectKey: 'unknown', projectName: '未关联项目' }
  }

  const normalized = normalizePathForMatch(raw)
  const rawPath = raw.includes('::') ? raw.slice(raw.indexOf('::') + 2) : raw
  const normPath = normalizePathForMatch(rawPath)

  // 1. Live / worktree exact match (worker merges live Orca workspace displayNames at highest priority)
  const directMatch = worktreeLabels.get(normalized)
  if (directMatch) {
    const zh = normalizeMatchedLabel(directMatch)
    return { projectKey: 'proj:' + zh.toLowerCase(), projectName: zh }
  }
  const pathMatch = worktreeLabels.get(normPath)
  if (pathMatch) {
    const zh = normalizeMatchedLabel(pathMatch)
    return { projectKey: 'proj:' + zh.toLowerCase(), projectName: zh }
  }

  // 2. Longest prefix match in live / worktree labels
  let bestLen = 0
  let bestLabel: string | null = null
  for (const [k, label] of worktreeLabels.entries()) {
    if (k.includes('::')) continue
    if (normPath.startsWith(k + '/') && k.length > bestLen) {
      bestLen = k.length
      bestLabel = label
    }
  }
  if (bestLabel) {
    const zh = normalizeMatchedLabel(bestLabel)
    return { projectKey: 'proj:' + zh.toLowerCase(), projectName: zh }
  }

  // 3. Built-in cross-platform generic fallbacks (zero private project hardcoding)
  if (isHomeDirPath(normPath)) {
    return { projectKey: 'proj:主目录 / 通用会话', projectName: '主目录 / 通用会话' }
  }
  if (/(?:^|\/)\.orca\/bots\/([^/]+)(?:\/|$)/i.test(normPath)) {
    return { projectKey: 'proj:orca bot', projectName: 'Orca Bot' }
  }

  const baseCandidate = fallbackLabel ? safeProjectLabel(fallbackLabel) : extractBaseName(rawPath)
  const zhAlias = mapAliasToZh(baseCandidate)
  if (zhAlias) {
    return { projectKey: 'proj:' + zhAlias.toLowerCase(), projectName: zhAlias }
  }

  // Check path segments from end for known generic folder names
  const segs = normPath.split('/').filter(Boolean)
  for (let i = segs.length - 1; i >= 0; i--) {
    const segZh = mapAliasToZh(segs[i])
    if (segZh) {
      return { projectKey: 'proj:' + segZh.toLowerCase(), projectName: segZh }
    }
  }

  return { projectKey: 'proj:' + baseCandidate.toLowerCase(), projectName: baseCandidate }
}

/**
 * Strictly masks ANY raw account identifier (UUID, email, username, etc.)
 * into a non-reversible short label like "AGY-1", "AGY-2 (默认)", "Codex-1".
 * Never returns any raw email address or reversible substring of the account ID.
 */
export function maskAccountId(rawId: string, provider: string, index: number): string {
  const provShort = formatProviderShort(provider)
  const clean = String(rawId || '').trim()
  if (/^default$/i.test(clean)) return `${provShort}-${index} (默认)`
  return `${provShort}-${index}`
}

function formatProviderShort(provider: string): string {
  const p = provider.toLowerCase()
  if (p === 'antigravity') return 'AGY'
  if (p === 'codex') return 'Codex'
  if (p === 'claude') return 'Claude'
  if (p === 'gemini') return 'Gemini'
  if (p === 'dsh' || p === 'deepseek') return 'DSH'
  if (p === 'copilot') return 'Copilot'
  if (!p) return 'Acct'
  return p.slice(0, 6).toUpperCase()
}

function formatBucketLabel(bucket: string): string {
  const b = bucket.toLowerCase()
  if (b === 'session') return '5h 额度'
  if (b === 'gemini-5h') return 'Gemini 5h'
  if (b === '3p-5h') return '3P 5h'
  if (b === 'weekly') return '周额度'
  if (b === 'gemini-weekly') return 'Gemini 周额'
  if (b === '3p-weekly') return '3P 周额'
  return sanitizeText(bucket, 24) || '5h 额度'
}

export function localizeSessionTitle(rawTitle: string | undefined, projectName: string): string {
  const cleaned = sanitizeText(rawTitle, 72)
  if (!cleaned) {
    return `【${projectName}】会话`
  }
  // If already contains Chinese characters, keep as-is after sanitization
  if (/[\u4e00-\u9fff]/.test(cleaned)) {
    return cleaned
  }
  // Known exact or prefix English patterns
  const exactMap: Array<{ re: RegExp; zh: string }> = [
    { re: /^Readonly code health audit$/i, zh: '只读代码体检（Readonly code health audit）' },
    { re: /^Audit readonly repo checkup$/i, zh: '只读仓库巡检（Audit readonly repo checkup）' },
    { re: /^Round 1 fixes/i, zh: `第 1 轮返修（${cleaned.slice(0, 36)}）` },
    { re: /^Project Chinese display names/i, zh: `项目中文名对齐（${cleaned.slice(0, 36)}）` }
  ]
  for (const item of exactMap) {
    if (item.re.test(cleaned)) return item.zh
  }

  let translated = cleaned
  if (/^PASS:/i.test(translated)) {
    translated = '审查通过：' + translated.slice(5).trim()
  } else if (/^FAIL:/i.test(translated)) {
    translated = '审查打回：' + translated.slice(5).trim()
  } else if (/^Fixed\s+/i.test(translated)) {
    translated = '问题修复：' + translated.slice(6).trim()
  } else if (/^Built\s+/i.test(translated)) {
    translated = '功能构建：' + translated.slice(6).trim()
  } else if (/^Upgraded\s+/i.test(translated)) {
    translated = '版本升级：' + translated.slice(9).trim()
  } else {
    const shortProj = projectName.split('（')[0] || projectName
    translated = `【${shortProj}】会话：${translated}`
  }
  return translated.length > 76 ? translated.slice(0, 75) + '…' : translated
}

function sanitizeTitle(title: string | undefined, maskedId: string, projectName = '项目'): string {
  const cleaned = sanitizeText(title, 72)
  if (cleaned) return localizeSessionTitle(cleaned, projectName)
  return `【${projectName.split('（')[0] || projectName}】会话 ${maskedId.slice(-6)}`
}

function hashOpaqueId(raw: string, prefix: string): string {
  const digest = createHash('sha256').update(raw).digest('hex').slice(0, 12)
  return `${prefix}:${digest}`
}

function toNum(v: any): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function normalizeTurn(raw: any): NormalizedTurn | null {
  if (!raw || typeof raw !== 'object') return null
  const startedAtMs = toNum(raw.startedAt)
  const endedAtMs = Math.max(startedAtMs, toNum(raw.endedAt))
  if (startedAtMs <= 0 && endedAtMs <= 0) return null
  const start = startedAtMs > 0 ? startedAtMs : endedAtMs
  return {
    startedAtMs: start,
    endedAtMs: endedAtMs > 0 ? endedAtMs : start,
    model: sanitizeText(raw.endModel || raw.model || raw.entryModel || '', 48),
    input: toNum(raw.input),
    cached: toNum(raw.cached),
    cacheWrite: toNum(raw.cacheWrite),
    output: toNum(raw.output),
    reasoning: toNum(raw.reasoning),
    ttftMs: toNum(raw.ttftMs),
    tps: toNum(raw.tps),
    live: raw.live === true
  }
}

export function parseStorageSessions(
  storageData: any,
  worktreeLabels: Map<string, string>
): NormalizedSession[] {
  if (!storageData || typeof storageData !== 'object') return []
  const byKey = new Map<string, NormalizedSession>()

  for (let i = 0; i < 10; i++) {
    const shard = storageData[`cache.sessionSummaries.v1.p${i}`]
    if (!shard || typeof shard !== 'object') continue
    const entries = Array.isArray(shard.entries) ? shard.entries : []
    for (const entry of entries) {
      const s = entry && typeof entry === 'object' ? entry.session : null
      if (!s || typeof s !== 'object') continue
      const source = String(s.source || entry.source || 'unknown').toLowerCase()
      const rawSessionId = String(s.sessionId || '')
      const rawKey = String(s.key || entry.key || `${source}:${rawSessionId}`)
      const key = hashOpaqueId(rawKey, source)
      const sessionId = rawSessionId ? hashOpaqueId(rawSessionId, source) : key
      const { projectKey, projectName } = resolveProjectIdentity(s.cwd, worktreeLabels)
      const rawTurns = Array.isArray(s.turns) ? s.turns : []
      const turns = rawTurns
        .map((t: any) => normalizeTurn(t))
        .filter((t: NormalizedTurn | null): t is NormalizedTurn => t !== null)
      const latestTurn = normalizeTurn(s.latestTurn) || (turns.length > 0 ? turns[turns.length - 1] : null)
      const rawTotals = s.totals && typeof s.totals === 'object' ? s.totals : {}
      const input = toNum(rawTotals.input)
      const cached = toNum(rawTotals.cached)
      const cacheWrite = toNum(rawTotals.cacheWrite)
      const output = toNum(rawTotals.output)
      const reasoning = toNum(rawTotals.reasoning)
      const totalTokens = toNum(rawTotals.totalTokens) || input + cached + cacheWrite + output
      const cacheDenom = input + cached + cacheWrite
      const cachePct = cacheDenom > 0 ? Math.round((cached / cacheDenom) * 100) : Math.round(toNum(rawTotals.cachePct))

      const normalized: NormalizedSession = {
        key,
        source,
        sessionId,
        _rawSessionId: rawSessionId || undefined,
        _rawCwd: typeof s.cwd === 'string' && s.cwd.trim() ? s.cwd.trim() : undefined,
        title: sanitizeTitle(s.title, sessionId, projectName),
        projectKey,
        projectName,
        model: sanitizeText(s.model || latestTurn?.model || '', 48),
        updatedAtMs: toNum(s.updatedAt) || latestTurn?.endedAtMs || toNum(entry.lastUsedAt),
        running: s.running === true,
        turnCount: Math.max(toNum(s.turnCount), turns.length),
        totals: { input, cached, cacheWrite, output, reasoning, totalTokens, cachePct },
        latestTurn,
        turns,
        hasTurnDetails: turns.length > 0
      }

      const prev = byKey.get(key)
      if (!prev || normalized.updatedAtMs >= prev.updatedAtMs) {
        byKey.set(key, normalized)
      }
    }
  }

  return Array.from(byKey.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs)
}

export function parseCodexDaily(
  codexData: any,
  worktreeLabels: Map<string, string>
): CodexDailyRecord[] {
  if (!codexData || typeof codexData !== 'object') return []
  const list = Array.isArray(codexData.dailyAggregates) ? codexData.dailyAggregates : []
  const out: CodexDailyRecord[] = []
  for (const d of list) {
    if (!d || typeof d !== 'object') continue
    const day = String(d.day || '').trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
    const { projectKey, projectName } = resolveProjectIdentity(
      d.worktreeId || d.projectKey,
      worktreeLabels,
      d.projectLabel
    )
    out.push({
      day,
      model: sanitizeText(d.model || '', 48),
      projectKey,
      projectName,
      eventCount: toNum(d.eventCount),
      input: toNum(d.inputTokens),
      cached: toNum(d.cachedInputTokens),
      output: toNum(d.outputTokens),
      reasoning: toNum(d.reasoningOutputTokens),
      totalTokens: toNum(d.totalTokens)
    })
  }
  return out
}

export function parseAccountAliasesSetting(raw: unknown): Map<string, string> {
  const map = new Map<string, string>()
  if (!raw) return map
  let obj: Record<string, unknown> | null = null
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>
      }
    } catch {
      return map
    }
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>
  }
  if (!obj) return map
  for (const [k, v] of Object.entries(obj)) {
    const key = String(k || '').trim().toLowerCase()
    const rawVal = typeof v === 'string' ? v.trim() : ''
    // Never allow full email in display alias
    const cleanVal = rawVal.includes('@') ? rawVal.split('@')[0].trim() : rawVal
    const safeVal = sanitizeText(cleanVal, 32)
    if (key && safeVal) {
      map.set(key, safeVal)
    }
  }
  return map
}

/**
 * Builds safe short account display names from `{ id, email }` records.
 * - Prefers user `aliases` match (by id, full email, or local-part).
 * - Otherwise uses email local-part before `@`.
 * - Disambiguates duplicate local-parts using domain first segment, e.g. `alice (gmail)`.
 * - NEVER returns a full email address, subject, credential, or UUID.
 */
export function buildAccountShortNameMap(
  accounts: Array<{ id?: string; email?: string }>,
  aliases?: Map<string, string>
): Map<string, string> {
  const result = new Map<string, string>()
  const parsed: Array<{ id: string; alias?: string; local: string; domainHead: string }> = []
  const localCounts = new Map<string, number>()

  for (const acct of accounts) {
    const id = String(acct?.id || '').trim()
    if (!id) continue
    const rawEmail = String(acct?.email || '').trim()
    const atIdx = rawEmail.indexOf('@')
    const local = atIdx > 0 ? rawEmail.slice(0, atIdx).trim() : ''
    const domain = atIdx >= 0 ? rawEmail.slice(atIdx + 1).trim() : ''
    const domainHead = domain ? (domain.split('.')[0] || '').trim() : ''

    const aliasHit =
      aliases?.get(id.toLowerCase()) ||
      (rawEmail ? aliases?.get(rawEmail.toLowerCase()) : undefined) ||
      (local ? aliases?.get(local.toLowerCase()) : undefined)

    if (!aliasHit && local) {
      const k = local.toLowerCase()
      localCounts.set(k, (localCounts.get(k) || 0) + 1)
    }
    parsed.push({ id, alias: aliasHit, local, domainHead })
  }

  for (const item of parsed) {
    if (item.alias) {
      result.set(item.id.toLowerCase(), sanitizeText(item.alias, 32))
      continue
    }
    if (!item.local) continue
    const count = localCounts.get(item.local.toLowerCase()) || 0
    const rawName = count > 1 && item.domainHead ? `${item.local} (${item.domainHead})` : item.local
    const safeName = sanitizeText(rawName.replace(/@/g, ''), 32)
    if (safeName) {
      result.set(item.id.toLowerCase(), safeName)
    }
  }
  return result
}

export function parseQuotaSeries(readingsData: any, accountMeta?: LiveAccountMeta): QuotaSeries[] {
  if (!readingsData || typeof readingsData !== 'object' || !readingsData.series || typeof readingsData.series !== 'object') {
    return []
  }

  const accountIndexByProvider = new Map<string, Map<string, number>>()
  const providersWithNamed5h = new Set<string>()
  const seriesList: QuotaSeries[] = []

  // First pass: detect providers that have at least one non-default named 5h account
  const keys = Object.keys(readingsData.series).sort()
  for (const rawKey of keys) {
    const entry = readingsData.series[rawKey]
    if (!entry || typeof entry !== 'object') continue
    const windowMinutes = Number(entry.windowMinutes)
    if (windowMinutes !== 300) continue
    const parts = rawKey.split('|')
    const provider = (parts.length >= 2 ? parts[1] : 'unknown').toLowerCase()
    const rawAccount = parts.length >= 3 ? parts[2] : rawKey
    if (!/^default$/i.test(rawAccount.trim())) {
      providersWithNamed5h.add(provider)
    }
  }

  // Second pass: sort deterministically, skip mirrored `default` 5h buckets when named accounts exist
  for (const rawKey of keys) {
    const entry = readingsData.series[rawKey]
    if (!entry || typeof entry !== 'object') continue
    const windowMinutes = Number(entry.windowMinutes)
    if (!Number.isFinite(windowMinutes) || windowMinutes <= 0) continue

    const parts = rawKey.split('|')
    const provider = (parts.length >= 2 ? parts[1] : 'unknown').toLowerCase()
    const rawAccount = parts.length >= 3 ? parts[2] : rawKey
    const bucket = parts.length >= 4 ? parts[3] : 'session'
    const isDefaultAccount = /^default$/i.test(rawAccount.trim())

    // Deduplicate mirrored `default` bucket when real named accounts exist for this provider
    if (isDefaultAccount && providersWithNamed5h.has(provider)) {
      continue
    }

    let provMap = accountIndexByProvider.get(provider)
    if (!provMap) {
      provMap = new Map()
      accountIndexByProvider.set(provider, provMap)
    }
    let acctIdx = provMap.get(rawAccount)
    if (acctIdx === undefined) {
      acctIdx = provMap.size + 1
      provMap.set(rawAccount, acctIdx)
    }

    const accountLabel = maskAccountId(rawAccount, provider, acctIdx)
    const bucketLabel = formatBucketLabel(bucket)
    const maskedHash = createHash('sha256').update(rawKey).digest('hex').slice(0, 12)
    const accountGroupHash = createHash('sha256').update(`${provider}|${rawAccount}`).digest('hex').slice(0, 10)
    const maskedId = `${provider}_${maskedHash}`
    const accountGroupKey = `${provider}_acct_${accountGroupHash}`
    const metaKey = `${provider}|${rawAccount.toLowerCase()}`
    const resolvedDisplayName = accountMeta?.displayNames.get(metaKey)
    const currentId = accountMeta?.currentAccountIds.get(provider)
    const isCurrentAccount = Boolean(currentId && currentId.toLowerCase() === rawAccount.toLowerCase())

    const rawPoints = Array.isArray(entry.points) ? entry.points : []
    const points: QuotaPoint[] = []
    for (const pt of rawPoints) {
      if (!Array.isArray(pt) || pt.length < 2) continue
      const tSec = Number(pt[0])
      const usedPct = Number(pt[1])
      const resetAtSec = pt.length >= 3 && pt[2] !== null && Number.isFinite(Number(pt[2])) ? Number(pt[2]) : null
      if (!Number.isFinite(tSec) || !Number.isFinite(usedPct)) continue
      points.push({
        tSec,
        usedPct: Math.max(0, Math.min(100, usedPct)),
        resetAtSec
      })
    }
    points.sort((a, b) => a.tSec - b.tSec)

    seriesList.push({
      maskedId,
      accountGroupKey,
      provider,
      isDefaultAccount,
      label: `${accountLabel} · ${bucketLabel}`,
      accountLabel,
      ...(resolvedDisplayName ? { displayName: resolvedDisplayName } : {}),
      isCurrentAccount,
      bucketLabel,
      windowMinutes,
      points
    })
  }

  return seriesList
}

export function loadOrcaData(
  dataRootOverride?: string,
  liveWorkspaceLabels?: Map<string, string>,
  projectAliases?: Map<string, string>,
  accountMeta?: LiveAccountMeta
): LoadedOrcaData {
  const paths = resolveOrcaDataPaths(dataRootOverride)
  const sources: DataSourceStatus[] = []
  const warnings: string[] = []

  const wtRes = readJsonSafe(paths.worktreePath)
  const worktreeLabels = wtRes.ok ? parseWorktreeLabels(wtRes.data) : new Map<string, string>()
  // Priority: user projectAliases > Orca liveWorkspaceLabels > historical worktreeLabels
  if (liveWorkspaceLabels && liveWorkspaceLabels.size > 0) {
    for (const [k, label] of liveWorkspaceLabels.entries()) {
      const cleanLabel = safeProjectLabel(label)
      if (k && cleanLabel) {
        worktreeLabels.set(normalizePathForMatch(k), cleanLabel)
      }
    }
  }
  if (projectAliases && projectAliases.size > 0) {
    for (const [k, label] of projectAliases.entries()) {
      const cleanLabel = safeProjectLabel(label)
      if (k && cleanLabel) {
        worktreeLabels.set(normalizePathForMatch(k), cleanLabel)
      }
    }
  }
  sources.push({
    id: 'worktree',
    label: '项目路径映射',
    ok: wtRes.ok,
    ...(wtRes.ok ? {} : { warning: wtRes.warning }),
    recordCount: worktreeLabels.size
  })
  if (!wtRes.ok) warnings.push(`项目路径映射不可用：${wtRes.warning}`)

  const storageRes = readJsonSafe(paths.storagePath)
  const sessions = storageRes.ok ? parseStorageSessions(storageRes.data, worktreeLabels) : []
  sources.push({
    id: 'storage',
    label: 'Turn Metrics 会话分片',
    ok: storageRes.ok,
    ...(storageRes.ok ? {} : { warning: storageRes.warning }),
    recordCount: sessions.length
  })
  if (!storageRes.ok) warnings.push(`会话分片数据不可用：${storageRes.warning}`)

  const codexRes = readJsonSafe(paths.codexPath)
  const codexDaily = codexRes.ok ? parseCodexDaily(codexRes.data, worktreeLabels) : []
  sources.push({
    id: 'codex',
    label: 'Codex 历史聚合',
    ok: codexRes.ok,
    ...(codexRes.ok ? {} : { warning: codexRes.warning }),
    recordCount: codexDaily.length
  })
  if (!codexRes.ok) warnings.push(`Codex 历史数据不可用：${codexRes.warning}`)

  const readingsRes = readJsonSafe(paths.readingsPath)
  const quotaSeries = readingsRes.ok ? parseQuotaSeries(readingsRes.data, accountMeta) : []
  sources.push({
    id: 'readings',
    label: '5h 额度采样序列',
    ok: readingsRes.ok,
    ...(readingsRes.ok ? {} : { warning: readingsRes.warning }),
    recordCount: quotaSeries.filter((s) => s.windowMinutes === 300).length
  })
  if (!readingsRes.ok) warnings.push(`额度采样数据不可用：${readingsRes.warning}`)

  return {
    sessions,
    codexDaily,
    quotaSeries,
    worktreeLabels,
    sources,
    warnings,
    loadedAtMs: Date.now()
  }
}
