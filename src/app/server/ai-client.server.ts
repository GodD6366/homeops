/**
 * AI 模型调用接口
 * 业务层通过抽象接口调用，不直接关心具体模型名
 */
import { getAIConfig } from './ai-config.server';

interface ChatCompletionOptions {
  maxTokens?: number;
  timeoutMs?: number;
}

async function callChatCompletion(
  model: string,
  messages: Array<{ role: string; content: string }>,
  temperature: number = 0.7,
  options: ChatCompletionOptions = {},
): Promise<string> {
  const { baseUrl, apiKey } = await getAIConfig();
  const url = `${baseUrl}/chat/completions`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature,
      ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
    }),
    ...(options.timeoutMs ? { signal: AbortSignal.timeout(options.timeoutMs) } : {}),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`API 调用失败 (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  return data.choices[0].message.content;
}

/** 调用快速模型（适用于简单任务：短信解析等） */
export async function callFastModel(
  messages: Array<{ role: string; content: string }>,
  temperature: number = 0.3,
): Promise<string> {
  const { fastModel } = await getAIConfig();
  return callChatCompletion(fastModel, messages, temperature);
}

/** 调用文本模型（适用于通用文本任务：通知处理、意图识别等） */
export async function callTextModel(
  messages: Array<{ role: string; content: string }>,
  temperature: number = 0.7,
  options: ChatCompletionOptions = {},
): Promise<string> {
  const { textModel } = await getAIConfig();
  return callChatCompletion(textModel, messages, temperature, options);
}

/** 调用多模态模型（适用于视觉/图像任务） */
export async function callVisionModel(
  messages: Array<{ role: string; content: string }>,
  temperature: number = 0.7,
): Promise<string> {
  const { vlmModel } = await getAIConfig();
  if (!vlmModel) throw new Error('多模态模型未配置');
  return callChatCompletion(vlmModel, messages, temperature);
}

/** AI 连接测试：用当前配置发送最小请求验证可用性。 */
export async function testAIConnection(): Promise<{ ok: boolean; message: string; model?: string; latencyMs?: number }> {
  try {
    const { baseUrl, apiKey, textModel, fastModel } = await getAIConfig();
    const model = textModel || fastModel;
    if (!model) return { ok: false, message: '未配置文本模型' };
    const url = `${baseUrl}/chat/completions`;
    const startedAt = Date.now();
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 1,
        temperature: 0,
      }),
    });
    const latencyMs = Date.now() - startedAt;
    if (!response.ok) {
      const errorText = (await response.text()).slice(0, 300);
      return { ok: false, message: `调用失败 (${response.status}): ${errorText}` };
    }
    return { ok: true, message: `连接成功（${latencyMs}ms）`, model, latencyMs };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '连接失败' };
  }
}
