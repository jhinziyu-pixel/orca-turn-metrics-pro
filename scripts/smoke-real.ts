import { buildDashboardPayload, buildProjectDetailPayload, buildProjectsPayload, formatCompactTokens } from '../src/aggregator.ts'
import { loadOrcaData } from '../src/readers.ts'

const t0 = performance.now()
const data = loadOrcaData()
const now = Date.now()
const payload = buildDashboardPayload(data, 'today', null, now)
const payload7d = buildProjectsPayload(data, '7d', now)
const payloadAll = buildDashboardPayload(data, 'all', null, now)
const allBytes = Buffer.byteLength(JSON.stringify(payloadAll), 'utf8')
const elapsedMs = Math.round(performance.now() - t0)
const serialized = JSON.stringify(payload)
const bytes = Buffer.byteLength(serialized, 'utf8')

const agyGroups = payload.quotaGroups.filter((g) => g.provider === 'antigravity')
const topProj = payload.projects[0] || payload7d.projects[0]
const detail = topProj ? buildProjectDetailPayload(data, topProj.projectKey, payload.projects[0] ? 'today' : '7d', now) : null
const detailSerialized = detail ? JSON.stringify(detail) : '{}'

console.log('=== Turn Metrics Pro v2.1.0 真机只读实测摘要 ===')
console.log(`解析耗时: ${elapsedMs} ms`)
console.log(`首页 JSON 字节数: ${bytes} bytes (${(bytes / 1024).toFixed(2)} KB) [上限 150 KB]`)
console.log(`全部历史 JSON 字节数: ${allBytes} bytes (${(allBytes / 1024).toFixed(2)} KB) | 历史总消耗: ${formatCompactTokens(payloadAll.kpi.totalTokens)} | 趋势柱数: ${payloadAll.trendAll.length}`)
console.log(`今日净消耗: ${formatCompactTokens(payload.kpi.netTokens)} (未命中 ${formatCompactTokens(payload.kpi.uncachedInputTokens)} + 输出 ${formatCompactTokens(payload.kpi.outputTokens)}) | 总消耗: ${formatCompactTokens(payload.kpi.totalTokens)} | 命中率: ${payload.kpi.cacheHitRate}%`)
console.log(`今日活跃项目: ${payload.kpi.activeProjects} | 全局模型分布数: ${payload.modelDistribution.length}`)
if (topProj) {
  console.log(`Top1 项目 [${topProj.projectName}] topModels:`, topProj.topModels.map((m) => `${m.label} ${m.sharePct}%`).join(', '))
}
console.log(`5h 账号卡片数: ${payload.quotaGroups.length}（活跃 ${payload.activeQuotaGroups}，沉睡 ${payload.dormantQuotaGroups}，AGY 真实账号数: ${agyGroups.length}）`)
console.log('AGY 账号明细:', agyGroups.map((g) => `${g.accountLabel}[${g.buckets.map((b) => `${b.bucketLabel}:${Math.round(b.usedPct)}%|${b.modeSummary}`).join(',')}]`).join(' ; '))

if (detail) {
  console.log(`Top1 项目详情 [${detail.projectName}]: 模型 ${detail.models.length} 个, 会话 ${detail.sessions.length} 条, 字节 ${Buffer.byteLength(detailSerialized, 'utf8')} B`)
}

const combined = serialized + '\n' + detailSerialized
const emailLeak = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(combined)
const uuidLeak = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(combined)
const bearerLeak = /\bBearer\s+(?!\[已隐藏\])\S+/i.test(combined)
const winPathLeak = /[A-Za-z]:\\(?:Users|AppData|Program Files)/i.test(combined)
const rawFieldLeak = /_rawCwd|_rawSessionId/.test(combined)
console.log(`敏感泄露检查: email=${emailLeak ? 'LEAK!' : 'CLEAN'}, uuid=${uuidLeak ? 'LEAK!' : 'CLEAN'}, bearer=${bearerLeak ? 'LEAK!' : 'CLEAN'}, path=${winPathLeak ? 'LEAK!' : 'CLEAN'}, rawFields=${rawFieldLeak ? 'LEAK!' : 'CLEAN'}`)

function isStrictJson(val: unknown): boolean {
  if (val === null) return true
  const t = typeof val
  if (t === 'string' || t === 'boolean') return true
  if (t === 'number') return Number.isFinite(val)
  if (t !== 'object') return false
  if (Array.isArray(val)) return val.every(isStrictJson)
  const proto = Object.getPrototypeOf(val)
  if (proto !== Object.prototype && proto !== null) return false
  return Object.values(val as Record<string, unknown>).every((v) => v !== undefined && isStrictJson(v))
}

const strictJsonOk = isStrictJson(payload) && (!detail || isStrictJson(detail))
const quotaGroupsValid =
  Array.isArray(payload.quotaGroups) &&
  payload.quotaGroups.every(
    (g) =>
      typeof g.accountGroupKey === 'string' &&
      typeof g.accountLabel === 'string' &&
      typeof g.provider === 'string' &&
      Array.isArray(g.buckets) &&
      typeof g.isDormant === 'boolean'
  )

console.log(`结构与纯 JSON 校验: strictJson=${strictJsonOk ? 'OK' : 'FAIL'}, quotaGroupsValid=${quotaGroupsValid ? 'OK' : 'FAIL'}`)

if (!strictJsonOk || !quotaGroupsValid) {
  console.error('FAIL: payload structure or strict JSON check failed')
  process.exit(1)
}
if (bytes > 150_000 || allBytes > 150_000 || emailLeak || uuidLeak || bearerLeak || winPathLeak || rawFieldLeak || elapsedMs > 2000) {
  console.error('FAIL: verification gate failed')
  process.exit(1)
}
