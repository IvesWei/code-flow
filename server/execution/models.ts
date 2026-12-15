import { CopilotClient } from '@github/copilot-sdk'
import type { ModelInfo } from '@github/copilot-sdk'
import { isCopilotModelId, type AiModelOption } from '../../shared/ai.js'
import { getDefaultAiGateway } from '../ai/gateway.js'
import type { AiAuthContext } from '../ai/types.js'

export type ModelCatalogEntry = ModelInfo | AiModelOption

export function defaultModel(): string {
  return process.env.AI_DEFAULT_MODEL?.trim() || process.env.COPILOT_MODEL?.trim() || 'auto'
}

export async function availableModels(token: string): Promise<ModelInfo[]> {
  const client = new CopilotClient({ gitHubToken: token, useLoggedInUser: false })
  try {
    await client.start()
    return await client.listModels()
  } finally {
    await client.stop()
  }
}

export async function availableAiModels(auth: AiAuthContext, signal?: AbortSignal): Promise<AiModelOption[]> {
  return await getDefaultAiGateway().listModels(auth, signal)
}

function isAiModelOption(entry: ModelCatalogEntry): entry is AiModelOption {
  return 'provider' in entry && 'providerKind' in entry
}

export function validateModel(
  modelId: unknown,
  models: readonly ModelCatalogEntry[],
  hasImages: boolean,
  options?: { requireAgentSession?: boolean },
): string {
  if (typeof modelId !== 'string' || !modelId.trim() || modelId.length > 120) throw new Error('请选择 AI 模型')
  const trimmed = modelId.trim()
  if (trimmed === 'auto') return 'auto'
  if (options?.requireAgentSession && !isCopilotModelId(trimmed)) {
    throw new Error('当前工作台依赖有状态本地 Agent 运行时，目前仅支持 Copilot 模型或自动选择')
  }
  const model = models.find((item) => item.id === trimmed)
  if (!model) throw new Error('当前账号不可使用所选模型，请重新选择')

  if (isAiModelOption(model)) {
    if (model.policy && model.policy !== 'enabled') throw new Error('当前账号不可使用所选模型，请重新选择')
    if (options?.requireAgentSession && model.supportsAgentSession === false) {
      throw new Error('当前工作台依赖有状态本地 Agent 运行时，目前仅支持 Copilot 模型或自动选择')
    }
    if (hasImages && !model.vision) throw new Error('所选模型不支持设计截图，请选择支持图片的模型')
    return model.id
  }

  if (model.policy && model.policy.state !== 'enabled') throw new Error('当前账号不可使用所选模型，请重新选择')
  if (hasImages && !model.capabilities.supports.vision) throw new Error('所选模型不支持设计截图，请选择支持图片的模型')
  return model.id
}