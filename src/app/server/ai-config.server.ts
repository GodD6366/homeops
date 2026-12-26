import { getRepositories } from '@/app/server/repositories';

export const DEFAULT_EMBEDDING_MODEL = 'qwen3-embedding:0.6b';

/**
 * AI 基础配置服务
 * 从数据库读取配置。
 */
export interface AIConfig {
  apiKey: string;
  baseUrl: string;
  fastModel: string;
  textModel: string;
  vlmModel: string;
  embeddingModel: string;
}

export async function getAIConfig(): Promise<AIConfig> {
  const dbConfig = await getRepositories().aiConfig.findFirst();

  const apiKey = dbConfig?.apiKey || '';
  const baseUrl = dbConfig?.baseUrl || '';

  if (!apiKey || !baseUrl) {
    throw new Error('AI 配置不完整，请设置 API Key 和 API 地址');
  }

  const textModel = dbConfig?.textModel || '';
  if (!textModel) {
    throw new Error('文本模型未配置');
  }

  return {
    apiKey,
    baseUrl,
    fastModel: dbConfig?.fastModel || textModel,
    textModel,
    vlmModel: dbConfig?.vlmModel || '',
    embeddingModel: dbConfig?.embeddingModel || DEFAULT_EMBEDDING_MODEL,
  };
}

/** 获取脱敏后的配置（仅用于前端展示） */
export async function getMaskedConfig(): Promise<{
  config: Record<string, string>;
  overrides: string[];
}> {
  const dbConfig = await getRepositories().aiConfig.findFirst();

  const config = {
    OPENAI_API_KEY: maskValue(dbConfig?.apiKey ?? ''),
    OPENAI_BASE_URL: dbConfig?.baseUrl ?? '',
    OPENAI_FAST_MODEL: dbConfig?.fastModel ?? '',
    OPENAI_TEXT_MODEL: dbConfig?.textModel ?? '',
    OPENAI_VLM_MODEL: dbConfig?.vlmModel ?? '',
    OPENAI_EMBEDDING_MODEL: dbConfig?.embeddingModel ?? '',
  };
  const overrides = Object.entries(config).filter(([, value]) => value).map(([key]) => key);
  config.OPENAI_EMBEDDING_MODEL ||= DEFAULT_EMBEDDING_MODEL;
  return { config, overrides };
}

function maskValue(value: string): string {
  if (!value || value.length <= 7) {
    return value ? '*'.repeat(value.length) : '';
  }
  return value.slice(0, 3) + '*'.repeat(value.length - 7) + value.slice(-4);
}

/**
 * 将前端字段映射到数据库字段。
 */
export function mapFrontendFieldsToDb(body: Record<string, unknown>): Partial<AIConfig> {
  const fieldMap: Record<string, keyof AIConfig> = {
    OPENAI_API_KEY: 'apiKey',
    OPENAI_BASE_URL: 'baseUrl',
    OPENAI_FAST_MODEL: 'fastModel',
    OPENAI_TEXT_MODEL: 'textModel',
    OPENAI_VLM_MODEL: 'vlmModel',
    OPENAI_EMBEDDING_MODEL: 'embeddingModel',
  };

  const updateData: Partial<AIConfig> = {};
  for (const [frontField, mapper] of Object.entries(fieldMap)) {
    if (!(frontField in body)) continue;
    const rawValue = body[frontField];
    if (mapper === 'apiKey' && typeof rawValue === 'string' && rawValue.includes('*')) continue;
    (updateData as Record<string, string>)[mapper] =
      typeof rawValue === 'string' ? rawValue.trim() : String(rawValue ?? '');
  }
  return updateData;
}
