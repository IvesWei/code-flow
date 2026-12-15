import { formatModelIdentifier, parseModelIdentifier, type AiModelOption } from '../../shared/ai.js'
import { AiProviderError } from './errors.js'
import type { AiAuthContext, AiRouteContext, AiRouteDecision, AiRouteRule, AiRouteTarget, LlmProvider } from './types.js'

function matchesRule(rule: AiRouteRule, context: AiRouteContext): boolean {
  if (rule.capability && rule.capability !== context.capability) return false
  if (rule.role && rule.role !== context.role) return false
  if (rule.requiresVision !== undefined && Boolean(context.requirements?.vision) !== rule.requiresVision) return false
  return Boolean(rule.capability || rule.role || rule.requiresVision !== undefined)
}

function ruleSpecificity(rule: AiRouteRule): number {
  return (rule.capability ? 4 : 0) + (rule.role ? 2 : 0) + (rule.requiresVision !== undefined ? 1 : 0)
}

function isEnabledOption(option: AiModelOption): boolean {
  return !option.policy || option.policy === 'enabled'
}

export class ModelRouter {
  constructor(private readonly rules: readonly AiRouteRule[] = []) {}

  private toTarget(
    identifier: string,
    providers: ReadonlyMap<string, LlmProvider>,
    catalog: readonly AiModelOption[],
    auth: AiAuthContext,
    context: AiRouteContext,
    strict: boolean,
  ): AiRouteTarget | undefined {
    const parsed = parseModelIdentifier(identifier)
    const needsVision = Boolean(context.requirements?.vision)
    const needsAgentSession = context.requirements?.runtime === 'agent-session'

    if (parsed.isAuto) {
      return undefined
    }

    const provider = providers.get(parsed.providerId)
    if (!provider || !provider.isAvailable(auth)) {
      if (strict) {
        throw new AiProviderError(
          'MODEL_UNAVAILABLE',
          parsed.providerId === 'copilot'
            ? 'Copilot 模型需要有效的 GitHub 登录态，请先登录或切换到已配置的其他 AI 供应商'
            : `AI 供应商 "${parsed.providerId}" 未配置或不可用，请检查服务端环境变量配置`,
          { providerId: parsed.providerId, model: parsed.modelId },
        )
      }
      return undefined
    }

    if (needsAgentSession && provider.kind !== 'copilot') {
      if (strict) {
        throw new AiProviderError(
          'CAPABILITY_UNSUPPORTED',
          '当前工作台依赖有状态本地 Agent 运行时，目前仅支持 Copilot 模型或自动选择',
          { providerId: provider.id, model: parsed.modelId },
        )
      }
      return undefined
    }

    const canonical = formatModelIdentifier(parsed.providerId, parsed.modelId)
    const option = catalog.find(item => item.id === canonical || (item.provider === parsed.providerId && item.id === parsed.modelId))

    if (option) {
      if (!isEnabledOption(option)) {
        if (strict) {
          throw new AiProviderError('MODEL_UNAVAILABLE', '当前账号或配置不可使用所选模型，请重新选择', {
            providerId: provider.id,
            model: parsed.modelId,
          })
        }
        return undefined
      }
      if (needsVision && !option.vision) {
        if (strict) {
          throw new AiProviderError('CAPABILITY_UNSUPPORTED', '所选模型不支持设计截图，请选择支持图片的模型', {
            providerId: provider.id,
            model: parsed.modelId,
          })
        }
        return undefined
      }
    } else if (strict && parsed.modelId !== 'auto' && catalog.some(item => item.provider === parsed.providerId)) {
      throw new AiProviderError('MODEL_UNAVAILABLE', `供应商 "${provider.label}" 中未找到模型 "${parsed.modelId}"，请重新选择`, {
        providerId: provider.id,
        model: parsed.modelId,
      })
    }

    return {
      providerId: provider.id,
      modelId: parsed.modelId,
      canonicalId: canonical,
      ...(option ? { option } : {}),
    }
  }

  resolve(
    context: AiRouteContext,
    providers: ReadonlyMap<string, LlmProvider>,
    catalog: readonly AiModelOption[],
    auth: AiAuthContext,
    defaultModel = 'auto',
  ): AiRouteDecision {
    const requested = context.preferredModel?.trim() || defaultModel || 'auto'
    const parsedRequested = parseModelIdentifier(requested)
    const allowFallback = context.idempotent === true
    const matchedRule = [...this.rules]
      .filter(rule => matchesRule(rule, context))
      .sort((a, b) => ruleSpecificity(b) - ruleSpecificity(a))[0]

    // 1. Explicit model chosen by user or caller
    if (!parsedRequested.isAuto) {
      const primary = this.toTarget(requested, providers, catalog, auth, context, true)!
      const fallbacks: AiRouteTarget[] = []
      if (allowFallback && matchedRule?.fallbacks?.length) {
        for (const fb of matchedRule.fallbacks) {
          const target = this.toTarget(fb, providers, catalog, auth, context, false)
          if (target && target.canonicalId !== primary.canonicalId) fallbacks.push(target)
        }
      }
      return {
        primary,
        fallbacks,
        reason: `explicit:${primary.canonicalId}`,
        ...(matchedRule?.id ? { matchedRule: matchedRule.id } : {}),
      }
    }

    // 2. Auto mode: consult route rules first
    if (matchedRule) {
      const candidates = [matchedRule.primary, ...(matchedRule.fallbacks ?? [])]
      const resolvedTargets: AiRouteTarget[] = []
      for (const candidate of candidates) {
        const target = this.toTarget(candidate, providers, catalog, auth, context, false)
        if (target && !resolvedTargets.some(existing => existing.canonicalId === target.canonicalId)) {
          resolvedTargets.push(target)
        }
      }
      if (resolvedTargets.length > 0) {
        return {
          primary: resolvedTargets[0],
          fallbacks: allowFallback ? resolvedTargets.slice(1) : [],
          reason: `rule:${matchedRule.id ?? matchedRule.capability ?? matchedRule.role ?? 'matched'}`,
          matchedRule: matchedRule.id ?? matchedRule.capability ?? matchedRule.role,
        }
      }
    }

    // 3. Default auto strategy: keep Copilot `auto` when Copilot is available to preserve existing UX
    const copilot = providers.get('copilot')
    if (copilot?.isAvailable(auth)) {
      const primary: AiRouteTarget = {
        providerId: 'copilot',
        modelId: 'auto',
        canonicalId: 'auto',
      }
      const fallbacks: AiRouteTarget[] = []
      if (allowFallback) {
        for (const option of catalog) {
          if (option.provider === 'copilot') continue
          if (!isEnabledOption(option)) continue
          if (context.requirements?.vision && !option.vision) continue
          if (context.requirements?.tools && option.tools === false) continue
          if (context.requirements?.runtime === 'agent-session' && !option.supportsAgentSession) continue
          const target = this.toTarget(option.id, providers, catalog, auth, context, false)
          if (target) {
            fallbacks.push(target)
            break
          }
        }
      }
      return { primary, fallbacks, reason: 'default:copilot-auto' }
    }

    // 4. Fallback when Copilot is not logged in / disabled: pick first capable configured provider model
    const capable = catalog.filter(option => {
      if (!isEnabledOption(option)) return false
      if (context.requirements?.vision && !option.vision) return false
      if (context.requirements?.tools && option.tools === false) return false
      if (context.requirements?.runtime === 'agent-session' && !option.supportsAgentSession) return false
      const provider = providers.get(option.provider)
      return Boolean(provider?.isAvailable(auth))
    })

    if (capable.length > 0) {
      const primary: AiRouteTarget = {
        providerId: capable[0].provider,
        modelId: parseModelIdentifier(capable[0].id).modelId,
        canonicalId: capable[0].id,
        option: capable[0],
      }
      const fallbacks = allowFallback
        ? capable.slice(1, 3).map(option => ({
          providerId: option.provider,
          modelId: parseModelIdentifier(option.id).modelId,
          canonicalId: option.id,
          option,
        }))
        : []
      return { primary, fallbacks, reason: `default:first-capable:${primary.canonicalId}` }
    }

    throw new AiProviderError(
      'MODEL_UNAVAILABLE',
      '没有可用的 AI 模型，请登录 GitHub Copilot 或配置第三方 AI 供应商环境变量',
    )
  }
}
