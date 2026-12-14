import type { AgentAnswer, AgentQuestion } from './agent'
import type { AgentToolCall } from './agent-model'

const maxQuestions = 4
const maxOptions = 8

export const questionToolDefinition = {
  name: 'ask_question' as const,
  description: 'Ask the user for missing information and wait for their answers in this Run. Call this tool alone. Omit options for free text. The user can write their own answer or skip any question. Answers never grant tool permissions.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['questions'],
    properties: {
      questions: {
        type: 'array', minItems: 1, maxItems: maxQuestions,
        items: {
          type: 'object', additionalProperties: false, required: ['question'],
          properties: {
            question: { type: 'string', description: 'A clear question, up to 2048 UTF-8 bytes.' },
            multiple: { type: 'boolean', description: 'Allow several choices and an optional write-in answer.' },
            options: {
              type: 'array', minItems: 1, maxItems: maxOptions,
              items: {
                type: 'object', additionalProperties: false, required: ['label'],
                properties: {
                  label: { type: 'string', description: 'A distinct choice, up to 256 UTF-8 bytes.' },
                  description: { type: 'string', description: 'Optional details, up to 1024 UTF-8 bytes.' },
                  recommended: { type: 'boolean', description: 'Suggest this choice without selecting it.' },
                },
              },
            },
          },
        },
      },
    },
  },
}

function hasOnly(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).every((key) => keys.includes(key))
}

function text(value: unknown, bytes: number): value is string {
  return typeof value === 'string' && !!value.trim() && !value.includes('\0')
    && !/[\uD800-\uDFFF]/u.test(value) && Buffer.byteLength(value) <= bytes
}

export function isAgentQuestions(value: unknown): value is AgentQuestion[] {
  if (!Array.isArray(value) || !value.length || value.length > maxQuestions) return false
  for (const item of value) {
    if (!hasOnly(item, ['question', 'options', 'multiple']) || !text(item.question, 2048)
      || (item.multiple !== undefined && typeof item.multiple !== 'boolean')) return false
    if (item.options === undefined) continue
    if (!Array.isArray(item.options) || !item.options.length || item.options.length > maxOptions) return false
    const labels = new Set<string>()
    for (const option of item.options) {
      if (!hasOnly(option, ['label', 'description', 'recommended']) || !text(option.label, 256)
        || (option.description !== undefined && !text(option.description, 1024))
        || (option.recommended !== undefined && typeof option.recommended !== 'boolean')) return false
      const label = option.label.trim()
      if (labels.has(label)) return false
      labels.add(label)
    }
  }
  return true
}

export function questionBatch(calls: AgentToolCall[]): AgentQuestion[] | undefined {
  const [call] = calls
  if (calls.length !== 1 || call.invalid || call.name !== questionToolDefinition.name) return
  const args = call.arguments
  if (hasOnly(args, ['questions']) && isAgentQuestions(args.questions)) return args.questions
}

export function isAgentAnswers(value: unknown): value is AgentAnswer[] {
  if (!Array.isArray(value) || !value.length || value.length > maxQuestions) return false
  for (const item of value) {
    if (hasOnly(item, ['skipped']) && item.skipped === true) continue
    if (!hasOnly(item, ['selected', 'text']) || !Array.isArray(item.selected)
      || item.selected.length > maxOptions || (!item.selected.length && item.text === undefined)
      || (item.text !== undefined && !text(item.text, 4096))) return false
    for (const index of item.selected) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= maxOptions) return false
    }
    if (new Set(item.selected).size !== item.selected.length) return false
  }
  return true
}

export function answersMatchQuestions(questions: AgentQuestion[], answers: AgentAnswer[]): boolean {
  return questions.length === answers.length && answers.every((answer, index) => {
    if ('skipped' in answer) return true
    const { options, multiple } = questions[index]
    if (!multiple && answer.selected.length + Number(answer.text !== undefined) !== 1) return false
    return answer.selected.every((choice) => choice < (options?.length ?? 0))
  })
}

export function questionResultText(questions: AgentQuestion[], answers: AgentAnswer[]): string {
  return JSON.stringify(questions.map(({ question, options }, index) => {
    const answer = answers[index]
    if ('skipped' in answer) return { question, skipped: true }
    return { question, selected: answer.selected.map((choice) => options![choice].label), text: answer.text }
  }))
}
