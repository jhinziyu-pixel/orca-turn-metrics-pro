import { execFile } from 'node:child_process'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildDashboardPayload,
  buildProjectDetailPayload,
  buildProjectsPayload,
  buildQuotaPayload,
  buildSessionsPayload,
  formatCompactTokens,
  type FocusHint
} from './aggregator.ts'
import {
  buildAccountShortNameMap,
  loadOrcaData,
  parseAccountAliasesSetting,
  parseProjectAliasesSetting,
  sanitizeText
} from './readers.ts'
import type { DashboardPayload, LiveAccountMeta, NormalizedSession, RangeKey } from './types.ts'

const MAX_RPC_BYTES = 500_000
const ITEM_ID = 'metrics-pro'
const DEFAULT_POLL_SEC = 15

const RESUMABLE_AGENTS = new Set([
  'claude', 'codebuddy', 'codex', 'qoder', 'qoder-cn', 'qwen-code', 'gemini',
  'antigravity', 'opencode', 'opencode2', 'pi', 'mimo-code', 'droid', 'grok',
  'devin', 'omp', 'prime-agent', 'copilot', 'cursor', 'kimi', 'muse', 'zcode',
  'dsh', 'jcode', 'kiro', 'hermes'
])

let disposed = false
let pollTimer: ReturnType<typeof setTimeout> | null = null
let generation = 0

function normalizeRange(raw: unknown): RangeKey {
  if (raw === '7d' || raw === '30d' || raw === 'all' || raw === 'today') return raw
  return 'today'
}

function normalizePath(p: string | undefined): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function clampStr(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  return text.slice(0, maxLen - 1) + '…'
}

function toStrictJson<T>(value: T): { json: string; data: T; bytes: number } {
  const json = JSON.stringify(value, (_key, v) => {
    if (typeof v === 'number' && !Number.isFinite(v)) return null
    if (typeof v === 'bigint') return Number(v)
    return v
  })
  const data = JSON.parse(json) as T
  return { json, data, bytes: Buffer.byteLength(json, 'utf8') }
}

function clampPayloadSize<T extends Record<string, any>>(payload: T): { data: T; bytes: number } {
  let clean = toStrictJson(payload)
  if (clean.bytes <= MAX_RPC_BYTES) {
    return { data: clean.data, bytes: clean.bytes }
  }

  const cloned: any = clean.data
  if (Array.isArray(cloned.quotas)) {
    for (const q of cloned.quotas) {
      if (Array.isArray(q.recentDeltas) && q.recentDeltas.length > 4) {
        q.recentDeltas = q.recentDeltas.slice(0, 4)
      }
      if (Array.isArray(q.sparkline) && q.sparkline.length > 16) {
        q.sparkline = q.sparkline.slice(-16)
      }
    }
  }
  if (Array.isArray(cloned.quotaGroups)) {
    for (const g of cloned.quotaGroups) {
      if (Array.isArray(g.buckets)) {
        for (const q of g.buckets) {
          if (Array.isArray(q.recentDeltas) && q.recentDeltas.length > 4) {
            q.recentDeltas = q.recentDeltas.slice(0, 4)
          }
          if (Array.isArray(q.sparkline) && q.sparkline.length > 16) {
            q.sparkline = q.sparkline.slice(-16)
          }
        }
      }
    }
  }
  clean = toStrictJson(cloned as T)
  if (clean.bytes <= MAX_RPC_BYTES) {
    return { data: clean.data, bytes: clean.bytes }
  }

  if (Array.isArray(cloned.projects) && cloned.projects.length > 15) {
    cloned.projects = cloned.projects.slice(0, 15)
  }
  clean = toStrictJson(cloned as T)
  return { data: clean.data, bytes: clean.bytes }
}

async function readSettingSafe(api: OrcaWorkerApi, key: string): Promise<unknown> {
  try {
    return await api.settings.get(key)
  } catch {
    return undefined
  }
}

export async function deactivate() {
  disposed = true
  generation++
  if (pollTimer !== null) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
}

interface WorkspaceLite {
  id: string
  name: string
  project?: string | null
  path: string
}

async function listWorkspacesSafe(api: OrcaWorkerApi): Promise<WorkspaceLite[]> {
  if (!api.host.has('workspace.list')) return []
  try {
    const res = await api.host.call('workspace.list', { includeStatus: false })
    return Array.isArray(res?.workspaces) ? res.workspaces : []
  } catch {
    return []
  }
}

function matchWorkspace(
  workspaces: WorkspaceLite[],
  cwdHints: string[],
  projectName?: string
): WorkspaceLite | null {
  if (workspaces.length === 0) return null
  const normHints = cwdHints.map((h) => normalizePath(h)).filter(Boolean)

  // 1. Exact path match
  for (const h of normHints) {
    const exact = workspaces.find((w) => normalizePath(w.path) === h)
    if (exact) return exact
  }
  // 2. Prefix match (cwd inside workspace or workspace inside cwd)
  let best: WorkspaceLite | null = null
  let bestLen = 0
  for (const h of normHints) {
    for (const w of workspaces) {
      const wp = normalizePath(w.path)
      if (!wp) continue
      if (h.startsWith(wp + '/') && wp.length > bestLen) {
        best = w
        bestLen = wp.length
      } else if (wp.startsWith(h + '/') && h.length > bestLen) {
        best = w
        bestLen = h.length
      }
    }
  }
  if (best) return best

  // 3. Name match fallback
  const targetName = String(projectName || '').trim().toLowerCase()
  if (targetName) {
    const byName = workspaces.find(
      (w) =>
        String(w.name || '').toLowerCase() === targetName ||
        String(w.project || '').toLowerCase() === targetName
    )
    if (byName) return byName
  }
  return null
}

async function openWorkspaceByMatch(
  api: OrcaWorkerApi,
  workspaces: WorkspaceLite[],
  cwdHints: string[],
  projectName?: string
): Promise<{ opened: boolean; workspace: WorkspaceLite | null }> {
  const ws = matchWorkspace(workspaces, cwdHints, projectName)
  if (!ws || !api.host.has('workspace.open')) {
    return { opened: false, workspace: ws }
  }
  try {
    await api.host.call('workspace.open', { workspaceId: ws.id })
    return { opened: true, workspace: ws }
  } catch {
    return { opened: false, workspace: ws }
  }
}

export default function activate(api: OrcaWorkerApi) {
  disposed = false
  const myGen = ++generation

  let cachedData: ReturnType<typeof loadOrcaData> | null = null
  let cachedAtMs = 0
  let cachedAccountRaw: { accounts: Array<{ id?: string; email?: string }>; currentId: string } | null = null
  let cachedAccountAtMs = 0
  let lastBarSig = ''
  const CACHE_TTL_MS = 2_000
  const ACCOUNT_CACHE_TTL_MS = 60_000

  function execOrcaAccountList(): Promise<string> {
    return new Promise((resolve, reject) => {
      const opts = { timeout: 3_000, shell: false as const, windowsHide: true, maxBuffer: 256 * 1024 }
      if (process.platform === 'win32') {
        const comspec = process.env.ComSpec || 'cmd.exe'
        execFile(comspec, ['/d', '/s', '/c', 'orca account list --json'], opts, (err, stdout) => {
          if (err) reject(err)
          else resolve(String(stdout || ''))
        })
      } else {
        execFile('orca', ['account', 'list', '--json'], opts, (err, stdout) => {
          if (err) reject(err)
          else resolve(String(stdout || ''))
        })
      }
    })
  }

  async function fetchAntigravityAccountMeta(aliases: Map<string, string>): Promise<LiveAccountMeta> {
    const now = Date.now()
    if (!cachedAccountRaw || now - cachedAccountAtMs >= ACCOUNT_CACHE_TTL_MS) {
      try {
        const stdout = await execOrcaAccountList()
        const parsed = JSON.parse(stdout)
        const agy = parsed?.result?.antigravity ?? parsed?.antigravity
        const rawList = Array.isArray(agy?.accounts) ? agy.accounts : []
        const accounts = rawList
          .filter((a: any) => a && typeof a.id === 'string' && a.id.trim())
          .map((a: any) => ({
            id: String(a.id).trim(),
            email: typeof a.email === 'string' ? a.email.trim() : undefined
          }))
        const currentId = String(agy?.activeAccountId || agy?.selectedAccountId || '').trim()
        cachedAccountRaw = { accounts, currentId }
      } catch {
        // Silent graceful fallback; never fail dashboard load if CLI unavailable or times out
        cachedAccountRaw = cachedAccountRaw || { accounts: [], currentId: '' }
      }
      cachedAccountAtMs = Date.now()
    }

    const displayNames = new Map<string, string>()
    const currentAccountIds = new Map<string, string>()
    const shortNames = buildAccountShortNameMap(cachedAccountRaw.accounts, aliases)
    for (const [idLower, shortName] of shortNames.entries()) {
      displayNames.set(`antigravity|${idLower}`, shortName)
    }
    if (cachedAccountRaw.currentId) {
      currentAccountIds.set('antigravity', cachedAccountRaw.currentId)
    }
    return { displayNames, currentAccountIds }
  }

  async function buildLiveWorkspaceLabelMap(): Promise<Map<string, string>> {
    const map = new Map<string, string>()
    const workspaces = await listWorkspacesSafe(api)
    for (const w of workspaces) {
      const displayName = String(w.project || w.name || '').trim()
      if (!w.path || !displayName) continue
      map.set(w.path, displayName)
    }
    return map
  }

  async function getLoadedData(force = false) {
    const now = Date.now()
    if (!force && cachedData && now - cachedAtMs < CACHE_TTL_MS) {
      return cachedData
    }
    const overrideRaw = await readSettingSafe(api, 'dataRootOverride')
    const override = typeof overrideRaw === 'string' && overrideRaw.trim() ? overrideRaw.trim() : undefined
    const aliasesRaw = await readSettingSafe(api, 'projectAliases')
    const projectAliases = parseProjectAliasesSetting(aliasesRaw)
    const acctAliasesRaw = await readSettingSafe(api, 'accountAliases')
    const accountAliases = parseAccountAliasesSetting(acctAliasesRaw)
    const [liveLabels, accountMeta] = await Promise.all([
      buildLiveWorkspaceLabelMap(),
      fetchAntigravityAccountMeta(accountAliases)
    ])
    const loaded = loadOrcaData(override, liveLabels, projectAliases, accountMeta)
    cachedData = loaded
    cachedAtMs = Date.now()
    return loaded
  }

  async function updateStatusBar(force = false) {
    if (disposed || myGen !== generation) return
    if (!api.host.has('statusBar.update')) return
    try {
      const data = await getLoadedData(force)
      if (disposed || myGen !== generation) return
      const today = buildProjectsPayload(data, 'today', Date.now())
      const quotas = buildQuotaPayload(data, Date.now())
      const topQuota = quotas.accounts.find((q) => !q.isDormant) || quotas.accounts[0]
      const parts = [
        '看板',
        formatCompactTokens(today.kpi.totalTokens),
        `缓存${Math.round(today.kpi.cacheHitRate)}%`
      ]
      if (topQuota) {
        parts.push(`5h ${Math.round(topQuota.usedPct)}%`)
      }
      const text = clampStr(parts.join(' • '), 64)
      const tone: 'neutral' | 'warning' | 'danger' =
        topQuota && !topQuota.isDormant && topQuota.usedPct >= 90
          ? 'danger'
          : topQuota && !topQuota.isDormant && topQuota.usedPct >= 75
            ? 'warning'
            : 'neutral'
      const tooltipLines = [
        `额度与项目看板 · 今日消耗 ${formatCompactTokens(today.kpi.totalTokens)}`,
        `缓存命中率 ${today.kpi.cacheHitRate}% · API 估值 $${today.kpi.actualUsd.toFixed(2)}`,
        `活跃项目 ${today.kpi.activeProjects} 个 · 活跃 5h 账号 ${quotas.activeGroupCount} 个`
      ]
      const tooltip = clampStr(tooltipLines.join('\n'), 256)
      const sig = `${text}\n${tone}\n${tooltip}`
      if (sig === lastBarSig) return
      lastBarSig = sig
      await api.host.call('statusBar.update', {
        id: ITEM_ID,
        text,
        icon: 'bar-chart-3',
        tone,
        tooltip,
        visible: true
      })
    } catch (err) {
      lastBarSig = ''
      const msg = sanitizeText(err instanceof Error ? err.message : String(err), 120)
      api.log(`[statusBar] update skipped: ${msg || 'unknown'}`)
    }
  }

  function scheduleNextPoll(delayMs: number) {
    if (disposed || myGen !== generation) return
    if (pollTimer !== null) clearTimeout(pollTimer)
    pollTimer = setTimeout(async () => {
      if (disposed || myGen !== generation) return
      await updateStatusBar(true)
      const secRaw = Number(await readSettingSafe(api, 'pollIntervalSec'))
      const nextSec = Number.isFinite(secRaw) && secRaw >= 5 ? Math.min(300, secRaw) : DEFAULT_POLL_SEC
      scheduleNextPoll(nextSec * 1000)
    }, delayMs)
  }

  function wrapRpc(
    name: string,
    handler: (input: Record<string, any>) => Promise<Record<string, any>>
  ) {
    api.panels.handle(name, async (input: any) => {
      try {
        const rawData = await handler(input && typeof input === 'object' ? input : {})
        const clamped = clampPayloadSize(rawData)
        if (clamped.bytes > MAX_RPC_BYTES) {
          return { ok: false, error: 'PAYLOAD_TOO_LARGE' }
        }
        return { ok: true, data: clamped.data }
      } catch (err) {
        api.log(`[rpc:${name}] failed: ${sanitizeText(err instanceof Error ? err.message : String(err), 120)}`)
        return { ok: false, error: 'UNAVAILABLE' }
      }
    })
  }

  async function detectFocusedHint(): Promise<FocusHint | null> {
    try {
      if (!api.host.has('workspace.readContext')) return null
      const ctx = await api.host.call('workspace.readContext')
      if (!ctx) return null
      const hint: FocusHint = {
        workspaceName: typeof ctx.displayName === 'string' ? ctx.displayName : undefined,
        sessionIds: []
      }
      const anyCtx = ctx as Record<string, unknown>
      for (const k of ['activeSessionId', 'providerSessionId', 'sessionId']) {
        const v = anyCtx[k]
        if (typeof v === 'string' && v.trim()) hint.sessionIds!.push(v.trim())
      }
      const focusedWsId = typeof ctx.workspaceId === 'string' && ctx.workspaceId.trim() ? ctx.workspaceId.trim() : undefined
      if (focusedWsId) {
        const workspaces = await listWorkspacesSafe(api)
        const ws = workspaces.find((w) => w.id === focusedWsId)
        if (ws && ws.path) {
          hint.cwd = ws.path
        }
        if (api.host.has('agents.list')) {
          try {
            const agentsRes = await api.host.call('agents.list', { workspaceId: focusedWsId })
            const list = Array.isArray(agentsRes?.agents) ? agentsRes.agents : []
            const sorted = [...list]
              .filter((a) => typeof a.sessionId === 'string' && a.sessionId.trim())
              .sort((a, b) => {
                const aActive = a.state === 'working' || a.state === 'waiting' || a.state === 'blocked' ? 1 : 0
                const bActive = b.state === 'working' || b.state === 'waiting' || b.state === 'blocked' ? 1 : 0
                if (aActive !== bActive) return bActive - aActive
                return (b.stateStartedAt || 0) - (a.stateStartedAt || 0)
              })
            for (const a of sorted) {
              if (a.sessionId) hint.sessionIds!.push(a.sessionId.trim())
            }
          } catch {
            // graceful fallback to cwd matching
          }
        }
      }
      return hint
    } catch {
      return null
    }
  }

  wrapRpc('tmp.getDashboard', async (input) => {
    const force = input.force === true
    const range = normalizeRange(input.range)
    const selectedSessionKey = typeof input.selectedSessionKey === 'string' ? input.selectedSessionKey : null
    const data = await getLoadedData(force)
    const focusHint = await detectFocusedHint()
    const themeRaw = await readSettingSafe(api, 'panelTheme')
    const ttlRaw = await readSettingSafe(api, 'cacheTtlMinutes')
    const ttlNum = ttlRaw !== undefined && ttlRaw !== null && ttlRaw !== '' ? Number(ttlRaw) : 5
    const payload: DashboardPayload & { theme: string } = {
      ...buildDashboardPayload(data, range, selectedSessionKey, Date.now(), focusHint, ttlNum),
      theme: themeRaw === 'light' || themeRaw === 'dark' ? themeRaw : 'auto'
    }
    return payload
  })

  wrapRpc('tmp.getProjects', async (input) => {
    const data = await getLoadedData(input.force === true)
    return buildProjectsPayload(data, normalizeRange(input.range), Date.now())
  })

  wrapRpc('tmp.getProjectDetail', async (input) => {
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : ''
    if (!projectId) {
      return { error: 'INVALID_PROJECT' }
    }
    const data = await getLoadedData(input.force === true)
    return buildProjectDetailPayload(data, projectId, normalizeRange(input.range), Date.now())
  })

  wrapRpc('tmp.getQuotas', async (input) => {
    const data = await getLoadedData(input.force === true)
    return buildQuotaPayload(data, Date.now())
  })

  wrapRpc('tmp.getSessions', async (input) => {
    const data = await getLoadedData(input.force === true)
    const focusHint = await detectFocusedHint()
    const key = typeof input.selectedSessionKey === 'string' ? input.selectedSessionKey : null
    return buildSessionsPayload(data, key, Date.now(), focusHint)
  })

  wrapRpc('tmp.openProject', async (input) => {
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : ''
    if (!projectId) {
      return { status: 'not_found', message: '未指定项目' }
    }
    const data = await getLoadedData(false)
    const matchedSessions = data.sessions.filter((s) => s.projectKey === projectId)
    const cwdHints = matchedSessions.map((s) => s._rawCwd || '').filter(Boolean)
    const projectName = matchedSessions[0]?.projectName || projectId.replace(/^proj:/, '')
    const workspaces = await listWorkspacesSafe(api)
    const res = await openWorkspaceByMatch(api, workspaces, cwdHints, projectName)
    if (res.opened) {
      return { status: 'workspace_opened', message: `已打开工作区「${sanitizeText(res.workspace?.name || projectName, 40)}」` }
    }
    return { status: 'not_found', message: `未在 Orca 工作区中找到「${sanitizeText(projectName, 40)}」` }
  })

  wrapRpc('tmp.openSession', async (input) => {
    const sessionKey = typeof input.sessionKey === 'string' ? input.sessionKey.trim() : ''
    if (!sessionKey) {
      return { status: 'not_found', message: '未指定会话' }
    }
    const data = await getLoadedData(false)
    const session: NormalizedSession | undefined = data.sessions.find((s) => s.key === sessionKey)
    if (!session) {
      return { status: 'not_found', message: '未找到该会话的本地索引记录' }
    }

    const rawSessionId = session._rawSessionId || ''
    const cwdHints = session._rawCwd ? [session._rawCwd] : []
    const workspaces = await listWorkspacesSafe(api)
    const matchedWs = matchWorkspace(workspaces, cwdHints, session.projectName)

    // Priority 1: Check live agents in matched workspace (and fallback to focused/other workspaces) for exact sessionId match
    if (rawSessionId && api.host.has('agents.list') && api.host.has('terminal.focus')) {
      const candidateWsIds = matchedWs ? [matchedWs.id, ...workspaces.filter((w) => w.id !== matchedWs.id).map((w) => w.id)] : workspaces.map((w) => w.id)
      const scanList = candidateWsIds.slice(0, 12)
      for (const wsId of scanList) {
        try {
          const agentsRes = await api.host.call('agents.list', { workspaceId: wsId })
          const hit = (agentsRes?.agents || []).find(
            (a) => a.sessionId && a.sessionId.toLowerCase() === rawSessionId.toLowerCase() && a.terminalId
          )
          if (hit && hit.terminalId) {
            await api.host.call('terminal.focus', { terminalId: hit.terminalId })
            return { status: 'focused', message: '已切换到运行中的对话' }
          }
        } catch {
          // continue scanning
        }
      }
      // Also check terminal.list in matched workspace for title hint fallback
      if (matchedWs && api.host.has('terminal.list')) {
        try {
          const termRes = await api.host.call('terminal.list', { workspaceId: matchedWs.id })
          const shortId = rawSessionId.slice(0, 8).toLowerCase()
          const hitTerm = (termRes?.terminals || []).find(
            (t) => t.title && shortId.length >= 6 && t.title.toLowerCase().includes(shortId)
          )
          if (hitTerm) {
            await api.host.call('terminal.focus', { terminalId: hitTerm.id })
            return { status: 'focused', message: '已切换到对应终端' }
          }
        } catch {
          // ignore
        }
      }
    }

    // Priority 2: Resume session in matched workspace via agent.resume
    if (
      rawSessionId &&
      matchedWs &&
      RESUMABLE_AGENTS.has(session.source) &&
      api.host.has('agent.resume')
    ) {
      try {
        const res = await api.host.call('agent.resume', {
          workspaceId: matchedWs.id,
          agent: session.source as any,
          sessionId: rawSessionId
        })
        if (res?.terminalId && api.host.has('terminal.focus')) {
          try {
            await api.host.call('terminal.focus', { terminalId: res.terminalId })
          } catch {
            // focus is best effort
          }
        }
        return {
          status: res?.started === false ? 'focused' : 'resumed',
          message: res?.started === false ? '已切换到对应对话' : '已恢复该对话'
        }
      } catch {
        // fall through to workspace.open
      }
    }

    // Priority 3: Graceful fallback to opening the project workspace
    const wsOpen = await openWorkspaceByMatch(api, workspaces, cwdHints, session.projectName)
    if (wsOpen.opened) {
      return {
        status: 'workspace_opened',
        message: '该历史会话暂不支持直达，已为你打开所属项目工作区'
      }
    }
    return {
      status: 'unavailable',
      message: '该会话暂不支持直达，且未找到匹配的 Orca 工作区'
    }
  })

  api.commands.register('turn-metrics-pro.openPanel', async () => {
    if (api.host.has('commands.run')) {
      await api.host.call('commands.run', { action: 'sidebar.right.toggle' })
    }
  })
  api.commands.register('turn-metrics-pro.refresh', async () => {
    await updateStatusBar(true)
  })

  void updateStatusBar(true)
  scheduleNextPoll(DEFAULT_POLL_SEC * 1000)
}
