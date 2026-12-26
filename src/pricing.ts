import type { ComplexityLevel, CostEstimate, ModelPricePerM } from './types.ts'

const PRIVATE_PREFIX_RE = /(?:^|\/)(?:group|private|local|ollama|lmstudio|vllm|custom)\//i
const UNPRICED_ALIAS_RE =
  /(?:^|[-_/: ])(?:worker|orchestrator|nyro|opencode-go|hungerg|seaglass|synthetic|unknown|promo)(?:$|[-_/: ])|(?:^|[-_:])free$/i

/**
 * Official vendor API list prices (USD per 1M tokens).
 * Ordered most-specific first; kept strictly offline with zero network calls.
 */
export const MODEL_PRICING: Array<{ pattern: RegExp; price: ModelPricePerM }> = [
  // Anthropic Claude
  { pattern: /^claude[-_ ]?opus[-_ ]?5[.-]5[-_ ]?fast\b/i, price: { input: 8, cached: 0.4, cacheWrite: 10, output: 40 } },
  { pattern: /^claude[-_ ]?opus[-_ ]?5[.-]5\b|^claude[-_ ]?5[.-]5[-_ ]?opus\b/i, price: { input: 4, cached: 0.2, cacheWrite: 5, output: 20 } },
  { pattern: /^claude[-_ ]?opus[-_ ]?5(?:[.-]0)?\b|^claude[-_ ]?5(?:[.-]0)?[-_ ]?opus\b/i, price: { input: 5, cached: 0.5, cacheWrite: 6.25, output: 25 } },
  { pattern: /^claude[-_ ]?fable[-_ ]?5[.-]2\b|^claude[-_ ]?5[.-]2[-_ ]?fable\b/i, price: { input: 8, cached: 0.2, cacheWrite: 10, output: 40 } },
  { pattern: /^claude[-_ ]?sonnet[-_ ]?5[.-]5\b|^claude[-_ ]?5[.-]5[-_ ]?sonnet\b/i, price: { input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 } },
  { pattern: /^claude[-_ ]?sonnet[-_ ]?5(?:[.-]0)?\b|^claude[-_ ]?5(?:[.-]0)?[-_ ]?sonnet\b/i, price: { input: 2, cached: 0.2, cacheWrite: 2.5, output: 10 } },
  { pattern: /^claude[-_ ]?haiku[-_ ]?5[.-]5\b|^claude[-_ ]?5[.-]5[-_ ]?haiku\b/i, price: { input: 0.1, cached: 0.01, cacheWrite: 0.125, output: 0.5 } },
  { pattern: /^claude[-_ ]?opus[-_ ]?4[.-][5-8]\b|^claude[-_ ]?4[.-][5-8][-_ ]?opus\b/i, price: { input: 5, cached: 0.5, cacheWrite: 6.25, output: 25 } },
  { pattern: /^claude[-_ ]?opus[-_ ]?4(?:[.-][01])?\b|^claude[-_ ]?4(?:[.-][01])?[-_ ]?opus\b/i, price: { input: 15, cached: 1.5, cacheWrite: 18.75, output: 75 } },
  { pattern: /^claude[-_ ]?sonnet[-_ ]?4(?:[.-][056])?\b|^claude[-_ ]?4(?:[.-][056])?[-_ ]?sonnet\b|^claude[-_ ]?3[.-][57][-_ ]?sonnet\b/i, price: { input: 3, cached: 0.3, cacheWrite: 3.75, output: 15 } },
  { pattern: /^claude[-_ ]?haiku[-_ ]?4[.-]5\b|^claude[-_ ]?4[.-]5[-_ ]?haiku\b/i, price: { input: 1, cached: 0.1, cacheWrite: 1.25, output: 5 } },
  { pattern: /^claude[-_ ]?haiku[-_ ]?4(?:[.-]0)?\b|^claude[-_ ]?3[.-]5[-_ ]?haiku\b/i, price: { input: 0.8, cached: 0.08, cacheWrite: 1, output: 4 } },

  // OpenAI
  { pattern: /^gpt[-_ ]?6[.-][23][-_ ]?astra\b/i, price: { input: 8, cached: 0.4, cacheWrite: 10, output: 40 } },
  { pattern: /^gpt[-_ ]?6(?:[.-]0)?[-_ ]?astra\b/i, price: { input: 10, cached: 1, cacheWrite: 10, output: 50 } },
  { pattern: /^gpt[-_ ]?6(?:[.-][012])?[-_ ]?sol\b/i, price: { input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 } },
  { pattern: /^gpt[-_ ]?6(?:[.-][01])?[-_ ]?terra\b/i, price: { input: 1, cached: 0.05, cacheWrite: 1.25, output: 5 } },
  { pattern: /^gpt[-_ ]?6(?:[.-]0)?[-_ ]?luna\b/i, price: { input: 0.1, cached: 0.01, cacheWrite: 0.125, output: 0.5 } },
  { pattern: /^gpt[-_ ]?5[.-]6[-_ ]?sol\b/i, price: { input: 5, cached: 0.5, cacheWrite: 5, output: 30 } },
  { pattern: /^gpt[-_ ]?5[.-]6[-_ ]?terra\b/i, price: { input: 2, cached: 0.2, cacheWrite: 2, output: 12 } },
  { pattern: /^gpt[-_ ]?5[.-]6[-_ ]?luna\b/i, price: { input: 0.2, cached: 0.02, cacheWrite: 0.2, output: 1.2 } },
  { pattern: /^gpt[-_ ]?5[.-][45][-_ ]?pro\b/i, price: { input: 30, cached: 30, cacheWrite: 30, output: 180 } },
  { pattern: /^gpt[-_ ]?5[.-]5\b/i, price: { input: 5, cached: 0.5, cacheWrite: 5, output: 30 } },
  { pattern: /^gpt[-_ ]?5[.-]4[-_ ]?nano\b/i, price: { input: 0.2, cached: 0.02, cacheWrite: 0.2, output: 1.25 } },
  { pattern: /^gpt[-_ ]?5[.-]4[-_ ]?mini\b/i, price: { input: 0.75, cached: 0.075, cacheWrite: 0.75, output: 4.5 } },
  { pattern: /^gpt[-_ ]?5[.-]4\b/i, price: { input: 2.5, cached: 0.25, cacheWrite: 2.5, output: 15 } },
  { pattern: /^gpt[-_ ]?5[.-]2[-_ ]?pro\b/i, price: { input: 21, cached: 21, cacheWrite: 21, output: 168 } },
  { pattern: /^gpt[-_ ]?5[.-][23]\b/i, price: { input: 1.75, cached: 0.175, cacheWrite: 1.75, output: 14 } },
  { pattern: /^gpt[-_ ]?5[-_ ]?pro\b/i, price: { input: 15, cached: 15, cacheWrite: 15, output: 120 } },
  { pattern: /^gpt[-_ ]?5(?:[.-]1)?[-_ ]?(?:codex[-_ ]?)?nano\b/i, price: { input: 0.05, cached: 0.005, cacheWrite: 0.05, output: 0.4 } },
  { pattern: /^gpt[-_ ]?5(?:[.-]1)?[-_ ]?(?:codex[-_ ]?)?mini\b/i, price: { input: 0.25, cached: 0.025, cacheWrite: 0.25, output: 2 } },
  { pattern: /^gpt[-_ ]?5(?:[.-]1)?\b|^codex[-_ ]?mini\b/i, price: { input: 1.25, cached: 0.125, cacheWrite: 1.25, output: 10 } },
  { pattern: /^gpt[-_ ]?4\.1[-_ ]?nano\b/i, price: { input: 0.1, cached: 0.025, cacheWrite: 0.1, output: 0.4 } },
  { pattern: /^gpt[-_ ]?4\.1[-_ ]?mini\b/i, price: { input: 0.4, cached: 0.1, cacheWrite: 0.4, output: 1.6 } },
  { pattern: /^gpt[-_ ]?4\.1\b/i, price: { input: 2, cached: 0.5, cacheWrite: 2, output: 8 } },
  { pattern: /^gpt[-_ ]?4o[-_ ]?mini\b/i, price: { input: 0.15, cached: 0.075, cacheWrite: 0.15, output: 0.6 } },
  { pattern: /^(?:chatgpt[-_ ]?)?gpt[-_ ]?4o\b/i, price: { input: 2.5, cached: 1.25, cacheWrite: 2.5, output: 10 } },
  { pattern: /^o4[-_ ]?mini\b/i, price: { input: 1.1, cached: 0.275, cacheWrite: 1.1, output: 4.4 } },
  { pattern: /^o3[-_ ]?mini\b/i, price: { input: 1.1, cached: 0.55, cacheWrite: 1.1, output: 4.4 } },
  { pattern: /^o3\b/i, price: { input: 2, cached: 0.5, cacheWrite: 2, output: 8 } },
  { pattern: /^o1\b/i, price: { input: 15, cached: 7.5, cacheWrite: 15, output: 60 } },

  // Google Gemini
  { pattern: /^gemini[-_ ]?4[-_ ]?carbon\b/i, price: { input: 4, cached: 0.2, cacheWrite: 4, output: 20 } },
  { pattern: /^gemini[-_ ]?4[-_ ]?neon\b/i, price: { input: 3, cached: 0.15, cacheWrite: 3, output: 15 } },
  { pattern: /^gemini[-_ ]?4[-_ ]?hydrogen\b/i, price: { input: 1.5, cached: 0.075, cacheWrite: 1.5, output: 7.5 } },
  { pattern: /^gemini[-_ ]?(?:4[-_ ]?)?helium\b/i, price: { input: 1.5, cached: 0.075, cacheWrite: 1.5, output: 7.5 } },
  { pattern: /^gemini[-_ ]?3\.8[-_ ]?flash\b/i, price: { input: 0.75, cached: 0.075, cacheWrite: 0.75, output: 3.75 } },
  { pattern: /^gemini[-_ ]?3(?:\.[01])?[-_ ]?pro\b/i, price: { input: 2, cached: 0.2, cacheWrite: 2, output: 12 } },
  { pattern: /^gemini[-_ ]?3(?:\.0)?[-_ ]?flash\b/i, price: { input: 0.5, cached: 0.05, cacheWrite: 0.5, output: 3 } },
  { pattern: /^gemini[-_ ]?2(?:\.0|\.5)?[-_ ]?flash[-_ ]?lite\b/i, price: { input: 0.1, cached: 0.025, cacheWrite: 0.1, output: 0.4 } },
  { pattern: /^gemini[-_ ]?2\.0[-_ ]?flash\b/i, price: { input: 0.1, cached: 0.025, cacheWrite: 0.1, output: 0.4 } },
  { pattern: /^gemini[-_ ]?2\.5[-_ ]?flash\b/i, price: { input: 0.3, cached: 0.03, cacheWrite: 0.3, output: 2.5 } },
  { pattern: /^gemini[-_ ]?2\.5[-_ ]?pro\b/i, price: { input: 1.25, cached: 0.125, cacheWrite: 1.25, output: 10 } },

  // DeepSeek
  { pattern: /^deepseek[-_ ]?v4(?:\.\d+)?[-_ ]?pro\b/i, price: { input: 1.32, cached: 0.044, cacheWrite: 1.32, output: 3.96 } },
  { pattern: /^deepseek[-_ ]?(?:v4(?:\.\d+)?[-_ ]?)?flash\b/i, price: { input: 0.3, cached: 0.006, cacheWrite: 0.3, output: 1.2 } },
  { pattern: /^deepseek[-_ ]?(?:r1|reasoner)\b/i, price: { input: 0.55, cached: 0.14, cacheWrite: 0.55, output: 2.19 } },
  { pattern: /^deepseek[-_ ]?(?:v3(?:[.-][12])?|chat|coder)\b/i, price: { input: 0.27, cached: 0.07, cacheWrite: 0.27, output: 1.1 } },

  // Alibaba Qwen
  { pattern: /^qwen[-_ ]?(?:turbo|flash)\b|^qwen3\.8[-_ ]?flash\b/i, price: { input: 0.15, cached: 0.03, cacheWrite: 0.15, output: 0.47 } },
  { pattern: /^qwen4[-_ ]?max\b/i, price: { input: 1.5, cached: 0.3, cacheWrite: 1.5, output: 4.5 } },
  { pattern: /^qwen3\.8[-_ ]?max\b/i, price: { input: 2, cached: 0.4, cacheWrite: 2, output: 6 } },
  { pattern: /^qwen(?:2\.5|3)?[-_ ]?coder\b/i, price: { input: 0.3, cached: 0.06, cacheWrite: 0.3, output: 1.2 } },
  { pattern: /^qwen(?:3)?[-_ ]?max\b/i, price: { input: 1.6, cached: 0.32, cacheWrite: 1.6, output: 6.4 } },
  { pattern: /^(?:qwen(?:2\.5|3|[-_ ]?plus)|qwq)\b/i, price: { input: 0.4, cached: 0.08, cacheWrite: 0.4, output: 1.6 } },

  // Zhipu GLM
  { pattern: /^glm[-_ ]?5[.-]3[-_ ]?flashx\b/i, price: { input: 0.37, cached: 0.075, cacheWrite: 0.37, output: 1.25 } },
  { pattern: /^glm[-_ ]?5[.-]3[-_ ]?flash\b/i, price: { input: 0.15, cached: 0.03, cacheWrite: 0.15, output: 0.5 } },
  { pattern: /^glm[-_ ]?5[.-]3\b/i, price: { input: 1.4, cached: 0.26, cacheWrite: 1.4, output: 4.4 } },
  { pattern: /^glm[-_ ]?5\b/i, price: { input: 1, cached: 0.2, cacheWrite: 1, output: 3.2 } },
  { pattern: /^glm[-_ ]?4(?:[.-]5)?[-_ ]?(?:air|flash)\b/i, price: { input: 0.2, cached: 0.04, cacheWrite: 0.2, output: 1.1 } },
  { pattern: /^glm[-_ ]?4(?:[.-][567]|[-_ ]?plus)?\b/i, price: { input: 0.6, cached: 0.11, cacheWrite: 0.6, output: 2.2 } },

  // Moonshot Kimi & xAI Grok
  { pattern: /^kimi[-_ ]?k2[.-][67]\b/i, price: { input: 0.95, cached: 0.19, cacheWrite: 0.95, output: 4 } },
  { pattern: /^kimi[-_ ]?k2\b/i, price: { input: 0.6, cached: 0.15, cacheWrite: 0.6, output: 2.5 } },
  { pattern: /^grok[-_ ]?4[.-]7\b/i, price: { input: 2, cached: 0.5, cacheWrite: 2, output: 6 } },
  { pattern: /^grok[-_ ]?(?:3[-_ ]?mini|4[-_ ]?fast)\b/i, price: { input: 0.3, cached: 0.075, cacheWrite: 0.3, output: 0.5 } },
  { pattern: /^grok[-_ ]?[234]\b/i, price: { input: 3, cached: 0.75, cacheWrite: 3, output: 15 } }
]

const FALLBACK_PRICE: ModelPricePerM = { input: 1.5, cached: 0.15, cacheWrite: 1.5, output: 7.5 }

function normalizeCandidate(raw: string | undefined): string | null {
  let s = String(raw || '').trim()
  if (!s || s === '<synthetic>' || s === 'unknown' || s === '未知模型') return null
  if (PRIVATE_PREFIX_RE.test(s) || UNPRICED_ALIAS_RE.test(s)) return null
  if (s.includes('/')) {
    const parts = s.split('/').filter(Boolean)
    s = parts[parts.length - 1] || s
  }
  s = s
    .replace(/^(?:(?:us|eu|ap|global)\.)?(?:anthropic|amazon|google|meta|mistral|deepseek)\./i, '')
    .replace(/\[\d+[km]\]$/i, '')
    .replace(/@[a-z0-9-]+$/i, '')
    .replace(/:(?:beta|latest|thinking|\d+)$/i, '')
    .replace(/-(?:high|medium|low|xhigh|minimal|thinking)$/i, '')
    .replace(/-v\d+$/i, '')
    .replace(/-\d{4}-\d{2}-\d{2}$/, '')
    .replace(/-20\d{6}$/, '')
    .trim()
  if (!s || UNPRICED_ALIAS_RE.test(s)) return null
  return s
}

export function lookupModelPrice(model: string | undefined): { price: ModelPricePerM; priced: boolean } {
  const candidate = normalizeCandidate(model)
  if (!candidate) return { price: FALLBACK_PRICE, priced: false }
  for (const entry of MODEL_PRICING) {
    if (entry.pattern.test(candidate)) {
      return { price: entry.price, priced: true }
    }
  }
  return { price: FALLBACK_PRICE, priced: false }
}

/**
 * Computes estimated API spend and prompt-cache savings in USD.
 * Note: for uncached input tokens we take max(0, input - cached - cacheWrite) when
 * storage totals include cached inside input, or keep input directly when disjoint.
 * In Turn Metrics storage, `input` is non-cached or total depending on provider;
 * we normalize with a safe helper so cache savings never go negative.
 */
export function estimateCostUsd(
  model: string | undefined,
  tokens: {
    uncachedInput: number
    cached: number
    cacheWrite: number
    output: number
  }
): CostEstimate {
  const { price, priced } = lookupModelPrice(model)
  if (!priced) {
    return { actualUsd: 0, savedUsd: 0, baselineUsd: 0, priced: false }
  }
  const uncached = Math.max(0, tokens.uncachedInput)
  const cached = Math.max(0, tokens.cached)
  const cacheWrite = Math.max(0, tokens.cacheWrite)
  const output = Math.max(0, tokens.output)

  const actualUsd =
    (uncached * price.input +
      cached * price.cached +
      cacheWrite * price.cacheWrite +
      output * price.output) /
    1_000_000

  const baselineUsd =
    ((uncached + cached + cacheWrite) * price.input + output * price.output) / 1_000_000

  const savedUsd = Math.max(0, baselineUsd - actualUsd)

  return { actualUsd, savedUsd, baselineUsd, priced: true }
}

export function classifyComplexity(totalTokens: number): {
  level: ComplexityLevel
  label: string
} {
  if (totalTokens >= 5_000_000) return { level: 'heavy', label: '重度' }
  if (totalTokens >= 1_000_000) return { level: 'medium', label: '中等' }
  if (totalTokens >= 200_000) return { level: 'regular', label: '常规' }
  return { level: 'light', label: '轻量' }
}

export function formatSourceLabel(source: string): string {
  switch (source.toLowerCase()) {
    case 'antigravity': return '反重力'
    case 'codex': return 'Codex'
    case 'claude': return 'Claude Code'
    case 'dsh': return 'DeepSeek'
    case 'gemini': return 'Gemini CLI'
    case 'opencode': return 'OpenCode'
    case 'pi': return 'pi'
    case 'hermes': return 'Hermes'
    case 'zcode': return 'ZCode'
    case 'copilot': return 'Copilot'
    default: return source || '未知'
  }
}

export function normalizeUncachedInput(
  inputIncludesCached: boolean,
  input: number,
  cached: number,
  cacheWrite: number
): number {
  const safeInput = Math.max(0, Number(input) || 0)
  const safeCached = Math.max(0, Number(cached) || 0)
  const safeWrite = Math.max(0, Number(cacheWrite) || 0)
  if (inputIncludesCached) {
    return Math.max(0, safeInput - safeCached - safeWrite)
  }
  return safeInput
}
