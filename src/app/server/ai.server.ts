import { callFastModel, callTextModel, callVisionModel } from '@/app/server/ai-client.server';

// 短信解析的系统提示词
const SMS_SYSTEM_PROMPT = `你是一个短信解析助手。请分析用户提供的短信内容，提取其中的验证码或取件码信息。

请严格按照以下 JSON 格式返回（不要包含 markdown 标记）：
{
  "type": "verify" | "pick" | "unknow",
  "code": "提取到的验证码或取件码",
  "from": "发送方（可选）",
  "desc": "简短描述（可选）"
}

类型说明：
- verify: 验证码（登录、注册、验证等）
- pick: 取件码（快递、外卖等）
- unknow: 无法确定类型

如果短信中不包含验证码或取件码，type 设为 "unknow"，code 设为空字符串。`;

// 通用消息处理的系统提示词
const NOTICE_SYSTEM_PROMPT = `你是一个消息处理助手。请分析用户提供的内容，生成一个简洁明了的通知消息。

**重要**：你必须同时生成标题和内容，不能省略任何字段。

请严格按照以下 JSON 格式返回（不要包含 markdown 标记）：
{
  "title": "通知标题（必填，简洁明了，包含适当的表情符号）",
  "content": "处理后的内容（必填，可以是字符串或字符串数组）"
}

标题生成规则：
- 错误信息：使用 ❌ 或 ⚠️ 符号，如 "❌ 操作失败"
- 成功信息：使用 ✅ 或 🎉 符号，如 "✅ 保存成功"
- 警告信息：使用 ⚠️ 或 🔔 符号，如 "⚠️ 注意事项"
- 一般通知：使用 🔔 或 📝 符号，如 "🔔 系统通知"
- 标题应该简短有力，通常不超过 20 个字符

内容生成规则：
- 提取关键信息，去除冗余内容
- 如果是列表信息，使用数组格式
- 如果是长文本，适当分段
- 保持内容简洁明了`;

export async function callAIAgent(
  content: string,
  modelType?: 'fast' | 'text' | 'vlm',
) {
  try {
    const messages = [
      { role: 'system', content: NOTICE_SYSTEM_PROMPT },
      { role: 'user', content },
    ];

    let text: string;
    if (modelType === 'fast') {
      text = await callFastModel(messages, 0.7);
    } else if (modelType === 'vlm') {
      text = await callVisionModel(messages, 0.7);
    } else {
      text = await callTextModel(messages, 0.7);
    }

    const parsed = parseJSON(text);
    if (parsed === null) {
      console.error(
        '[callAIAgent] AI 返回内容无法解析为 JSON，原始返回: %s',
        typeof text === 'string' ? text.substring(0, 500) : String(text),
      );
    }
    return parsed;
  } catch (error) {
    console.error('[callAIAgent] 调用失败:', error instanceof Error ? error.message : error);
    if (error instanceof Error && error.stack) {
      console.error('[callAIAgent] 错误堆栈:', error.stack);
    }
    return null;
  }
}

export async function askSMSCodeByAI(
  content: string,
  modelType?: 'fast' | 'text' | 'vlm',
) {
  try {
    const messages = [
      { role: 'system', content: SMS_SYSTEM_PROMPT },
      { role: 'user', content },
    ];

    let text: string;
    if (modelType === 'text') {
      text = await callTextModel(messages, 0.3);
    } else if (modelType === 'vlm') {
      text = await callVisionModel(messages, 0.3);
    } else {
      text = await callFastModel(messages, 0.3);
    }

    const result = parseJSON(text);

    // 如果 AI 无法识别，尝试使用正则表达式作为后备方案
    if (result && result.type === 'unknow' && !result.code) {
      const regexResult = parseMessage(content);
      if (regexResult.success) {
        return {
          type: 'verify',
          code: regexResult.code,
        };
      }
    }

    return result;
  } catch {
    // 失败时使用正则表达式作为后备方案
    const regexResult = parseMessage(content);
    if (regexResult.success) {
      return {
        type: 'verify',
        code: regexResult.code,
      };
    }

    return null;
  }
}

export function parseMessage(message: string) {
  const REG_CODE = /(码|Code)\D*(\d{4,8})/g;
  const regRes = REG_CODE.exec(message);
  if (regRes && regRes[2]) {
    return {
      success: true,
      code: regRes[2],
    };
  }
  return {
    success: false,
  };
}

function parseJSON(text: string) {
  // 判断是否是包含 Markdown 格式的 JSON 数据
  let cleanedText = text;

  // 如果包含 ```json 开头和 ``` 结尾的标记
  if (text.includes('```json')) {
    // 去除 Markdown 格式的 ```json 和 ``` 标记
    cleanedText = text.replace(/```json\n?|\n?```/g, '');
  } else if (text.includes('```')) {
    // 去除普通的 ``` 标记
    cleanedText = text.replace(/```\n?|\n?```/g, '');
  }

  // 尝试提取 JSON（如果前后有其他文字）
  const jsonMatch = cleanedText.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    cleanedText = jsonMatch[0];
  }

  try {
    // 解析为 JSON
    const result = JSON.parse(cleanedText);
    return result;
  } catch {
    return null;
  }
}
