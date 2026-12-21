export type TitleGenerationInput = {
  project?: string | null
  currentTitle?: string | null
  prompt?: string | null
  lastAssistantMessage?: string | null
}

export type TitleGenerationResult = {
  ok: boolean
  title?: string
  model?: string
  error?: string
}

export type TitleGeneratorOptions = {
  baseUrl?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

const DEFAULT_BASE_URL = 'http://127.0.0.1:1234'
const DEFAULT_TIMEOUT_MS = 30_000
const MAX_TITLE_LEN = 40

function trimText(value: string | null | undefined, maxLen: number): string {
  if (typeof value !== 'string') return ''
  const compact = value.replace(/\s+/g, ' ').trim()
  if (compact.length <= maxLen) return compact
  return `${compact.slice(0, maxLen - 1)}…`
}

export function cleanGeneratedTitle(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return ''
  let text = raw
    // Remove reasoning blocks emitted by local thinking models (e.g. Qwen/DeepSeek)
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/<think>[\s\S]*$/gi, ' ')
    .replace(/\r?\n+/g, ' ')
    .trim()

  // Keep only the first non-empty segment if the model emitted extra explanation
  text = text.replace(/^(标题|名称|新标题|Title)\s*[:：]\s*/i, '').trim()
  text = text.replace(/^[`"'“”‘’「」『』《》【】\[\]\s]+/, '').replace(/[`"'“”‘’「」『』《》【】\[\]\s]+$/, '')
  text = text.replace(/[。！!？?；;，,、.]+$/, '').trim()
  text = text.replace(/\s+/g, ' ')

  if (text.length > MAX_TITLE_LEN) {
    text = text.slice(0, MAX_TITLE_LEN).trim()
  }
  return text
}

function modelSizeScore(id: string): number {
  const lower = id.toLowerCase()
  if (/(^|[-_/:])(0\.5b|0\.6b|1b|1\.5b|1\.7b|1\.8b|2b|3b|4b)([-_/:]|$)/.test(lower)) return 0
  if (/(^|[-_/:])(7b|8b|9b)([-_/:]|$)/.test(lower)) return 1
  if (/(^|[-_/:])(12b|14b|15b)([-_/:]|$)/.test(lower)) return 2
  const match = lower.match(/(\d+(?:\.\d+)?)b\b/)
  if (match) {
    const billions = Number(match[1])
    if (Number.isFinite(billions)) return 10 + billions
  }
  return 5
}

export function pickChatModelId(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const data = (payload as { data?: unknown }).data
  if (!Array.isArray(data)) return null
  const candidates: string[] = []
  for (const item of data) {
    if (!item || typeof item !== 'object') continue
    const id = typeof (item as { id?: unknown }).id === 'string' ? (item as { id: string }).id.trim() : ''
    if (!id) continue
    if (/embed|rerank|whisper/i.test(id)) continue
    candidates.push(id)
  }
  if (candidates.length === 0) return null
  candidates.sort((a, b) => modelSizeScore(a) - modelSizeScore(b))
  return candidates[0]
}

function buildUserContext(input: TitleGenerationInput): string {
  const lines: string[] = []
  const project = trimText(input.project, 40)
  const currentTitle = trimText(input.currentTitle, 80)
  const prompt = trimText(input.prompt, 420)
  const reply = trimText(input.lastAssistantMessage, 320)

  if (project) lines.push(`项目：${project}`)
  if (currentTitle) lines.push(`原标题：${currentTitle}`)
  if (prompt) lines.push(`用户首条需求：${prompt}`)
  if (reply) lines.push(`AI 最新回复摘要：${reply}`)

  return lines.join('\n')
}

export async function generateChineseChatTitle(
  input: TitleGenerationInput,
  options: TitleGeneratorOptions = {}
): Promise<TitleGenerationResult> {
  const context = buildUserContext(input)
  if (!context) {
    return { ok: false, error: '缺少可用于生成标题的对话内容' }
  }

  const baseUrl = (options.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const fetchFn = options.fetchImpl ?? fetch

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const modelsRes = await fetchFn(`${baseUrl}/v1/models`, {
      method: 'GET',
      signal: controller.signal
    })
    if (!modelsRes.ok) {
      return {
        ok: false,
        error: `本机 LM Studio 返回异常 (${modelsRes.status})，请先手动输入名称`
      }
    }
    const modelsJson = await modelsRes.json()
    const model = pickChatModelId(modelsJson)
    if (!model) {
      return {
        ok: false,
        error: '本机 LM Studio 未加载可用的对话模型，请先手动输入名称'
      }
    }

    const chatRes = await fetchFn(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 96,
        messages: [
          {
            role: 'system',
            content:
              '/no_think\n你是中文对话标题生成器。根据提供的项目和对话信息，直接输出一个简短、准确、自然的简体中文标题（6 到 18 个字）。不要加引号、书名号、前缀或句号，不要解释，不要输出英文整句（必要的专有名词如 API/MCP/CLI 可保留）。'
          },
          {
            role: 'user',
            content: context
          }
        ]
      })
    })
    if (!chatRes.ok) {
      return {
        ok: false,
        error: `AI 生成标题失败 (${chatRes.status})，请先手动输入名称`
      }
    }
    const chatJson = (await chatRes.json()) as {
      choices?: Array<{ message?: { content?: string } }>
    }
    const raw = chatJson?.choices?.[0]?.message?.content ?? ''
    const title = cleanGeneratedTitle(raw)
    if (!title) {
      return {
        ok: false,
        error: 'AI 未返回有效标题，请重试或手动输入'
      }
    }
    return { ok: true, title, model }
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError'
    return {
      ok: false,
      error: isAbort
        ? '本机 AI 生成超时，请重试或手动输入名称'
        : '本机 LM Studio (127.0.0.1:1234) 未启动或不可达，请先手动输入名称'
    }
  } finally {
    clearTimeout(timer)
  }
}
