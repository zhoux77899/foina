import { expect, test } from 'bun:test'
import type { AgentModelMessage, AgentModelOutput } from '../src/agent-model'
import { questionResultText } from '../src/agent-questions'
import { agentToolDefinitions } from '../src/agent-tools'
import { reviewCompletion } from '../src/completion-review'
import type { ModelProtocol } from '../src/conversation'
import { customRunModel } from '../src/model-adapter'

const option = { id: 'offline', label: 'Offline' }
const signal = new AbortController().signal
const tools = [{ name: 'read_file', description: 'Read a text file', parameters: {
  type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false,
} }]
const chatChunk = { id: 'chatcmpl-example', model: option.id, object: 'chat.completion.chunk', created: 1 }

function events(payloads: unknown[], named = false) {
  const body = payloads.map((payload) => payload === '[DONE]' ? 'data: [DONE]\n\n'
    : `${named ? `event: ${(payload as { type: string }).type}\n` : ''}data: ${JSON.stringify(payload)}\n\n`).join('')
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
}

function chatEvents(deltas: unknown[], finishReason: string) {
  return events([...deltas.map((delta) => ({ ...chatChunk, choices: [{ index: 0, delta, finish_reason: null }] })),
    { ...chatChunk, choices: [{ index: 0, delta: {}, finish_reason: finishReason }] }, '[DONE]'])
}

test('the Pi adapter sends native tools and correlates subsequent results, with title requests remaining text-only', async () => {
  const requests: { tools?: unknown[]; messages: unknown[] }[] = []
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    requests.push(await request.json() as typeof requests[number])
    if (requests.length === 1) return chatEvents([
      { role: 'assistant', content: 'Checking the project.' },
      { tool_calls: [{ index: 0, id: 'call_read', type: 'function', function: { name: 'read_file', arguments: '{"path":"' } }] },
      { tool_calls: [{ index: 0, function: { arguments: 'README.md"}' } }] },
    ], 'tool_calls')
    return chatEvents([{ role: 'assistant', content: 'Done.' }], 'stop')
  } })
  try {
    const model = customRunModel('openai-completions', `${server.url.origin}/v1`, 'fixture', option)
    const outputs: AgentModelOutput[] = []
    const user = { role: 'user', text: 'Read the project README.' } as const
    const call = await model.turn({ messages: [user], tools }, signal, (event) => outputs.push(event))
    expect(outputs).toEqual([{ type: 'text', delta: 'Checking the project.' }])
    expect(call).toMatchObject({ role: 'assistant', text: 'Checking the project.', stopReason: 'tool-use', calls: [
      { id: 'call_read', name: 'read_file', arguments: { path: 'README.md' } },
    ] })
    expect(requests[0].tools).toMatchObject([{ type: 'function', function: { name: 'read_file' } }])

    const result = await model.turn({ messages: [user, call, {
      role: 'tool', callId: 'call_read', name: 'read_file', text: 'Fixture read result', isError: false,
    }], tools }, signal, () => {})
    expect(result).toMatchObject({ text: 'Done.', stopReason: 'stop' })
    expect(requests[1].messages).toMatchObject([
      { role: 'user', content: user.text },
      { role: 'assistant', tool_calls: [{ id: 'call_read', function: { name: 'read_file' } }] },
      { role: 'tool', tool_call_id: 'call_read', content: 'Fixture read result' },
    ])

    for await (const _text of model.stream([{ role: 'user', text: 'Generate a title.' }], signal)) { /* consume */ }
    expect(requests[2].tools).toBeUndefined()
  } finally {
    server.stop(true)
  }
})

test('a truncated turn keeps visible text and discards even a complete-looking tool request', async () => {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => chatEvents([
    { role: 'assistant', content: 'Checking the project.' },
    { tool_calls: [{ index: 0, id: 'call_read', type: 'function', function: {
      name: 'read_file', arguments: '{"path":"README.md"}',
    } }] },
  ], 'length') })
  try {
    const model = customRunModel('openai-completions', `${server.url.origin}/v1`, 'fixture', option)
    const output: AgentModelOutput[] = []
    const turn = await model.turn({ messages: [{ role: 'user', text: 'Read a file.' }], tools }, signal, (event) => output.push(event))
    expect(turn).toEqual({ role: 'assistant', text: 'Checking the project.', stopReason: 'truncated', calls: [] })
    expect(output).toEqual([{ type: 'text', delta: 'Checking the project.' }])
  } finally {
    server.stop(true)
  }
})

test('a review request declares no tools but reports a provider that requests one anyway', async () => {
  const requests: { tools?: unknown }[] = []
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    requests.push(await request.json() as typeof requests[number])
    return chatEvents([{ tool_calls: [{ index: 0, id: 'call_read', type: 'function', function: {
      name: 'read_file', arguments: '{"path":"README.md"}',
    } }] }], 'tool_calls')
  } })
  try {
    const model = customRunModel('openai-completions', `${server.url.origin}/v1`, 'fixture', option)
    const result = await model.turn({ systemPrompt: 'Review only.', messages: [{ role: 'user', text: 'Candidate answer.' }], tools: [] }, signal, () => {})
    expect(requests[0].tools).toBeUndefined()
    expect(result).toMatchObject({ stopReason: 'tool-use', calls: [{ name: 'read_file' }] })
  } finally {
    server.stop(true)
  }
})

const baseInstructions = 'Stable Foina runtime instructions.'
const taskContext = 'Project guidance for this Run.'
const requestText = 'Read the project README.'
const mainPrompt = `${taskContext}\n\nUser request: ${requestText}`
const questionArgs = { questions: [
  { question: 'Which section?', options: [{ label: 'Setup', recommended: true }, { label: 'Tests' }] },
  { question: 'Any notes?' },
] }
const answerText = questionResultText(questionArgs.questions, [{ selected: [1] }, { selected: [], text: 'Include Windows.' }])
const responsesAnswer = { id: 'msg_answer', type: 'message', role: 'assistant', content: [] }
const protocolCases: {
  protocol: ModelProtocol; basePath: string; respond: (text: string) => Response; first: object; answered: object[]
}[] = [
  {
    protocol: 'openai-completions', basePath: '/v1',
    respond: (text) => chatEvents([{ role: 'assistant', content: text }], 'stop'),
    first: {
      messages: [{ role: 'system', content: baseInstructions }, { role: 'user', content: mainPrompt }],
      tools: agentToolDefinitions.map((tool) => ({ type: 'function', function: tool })),
    },
    answered: [
      { role: 'assistant', tool_calls: [{ id: 'call_ask', function: { name: 'ask_question', arguments: JSON.stringify(questionArgs) } }] },
      { role: 'tool', tool_call_id: 'call_ask', content: answerText },
    ],
  },
  {
    protocol: 'openai-responses', basePath: '/v1',
    respond: (text) => events([
      { type: 'response.output_item.added', output_index: 0, item: responsesAnswer },
      { type: 'response.output_text.delta', output_index: 0, delta: text },
      { type: 'response.output_item.done', output_index: 0, item: { ...responsesAnswer, content: [{ type: 'output_text', text }] } },
      { type: 'response.completed', response: { id: 'resp_example', model: option.id, status: 'completed' } },
    ]),
    first: {
      input: [{ role: 'system', content: baseInstructions }, { role: 'user', content: [{ type: 'input_text', text: mainPrompt }] }],
      tools: agentToolDefinitions.map((tool) => ({ type: 'function', ...tool })),
    },
    answered: [
      { type: 'function_call', call_id: 'call_ask', name: 'ask_question', arguments: JSON.stringify(questionArgs) },
      { type: 'function_call_output', call_id: 'call_ask', output: answerText },
    ],
  },
  {
    protocol: 'anthropic-messages', basePath: '',
    respond: (text) => events([
      { type: 'message_start', message: { id: 'msg_example', model: option.id, role: 'assistant', usage: { input_tokens: 2, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ], true),
    first: {
      system: [{ type: 'text', text: baseInstructions }],
      messages: [{ role: 'user', content: mainPrompt }],
      tools: agentToolDefinitions.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters })),
    },
    answered: [
      { role: 'assistant', content: [{ type: 'tool_use', id: 'call_ask', name: 'ask_question', input: questionArgs }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_ask', content: answerText, is_error: false }] },
    ],
  },
  {
    protocol: 'google-generative-ai', basePath: '/v1beta',
    respond: (text) => events([{ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] }]),
    first: {
      systemInstruction: { parts: [{ text: baseInstructions }] },
      contents: [{ role: 'user', parts: [{ text: mainPrompt }] }],
      tools: [{ functionDeclarations: agentToolDefinitions.map(({ name, description, parameters }) => ({
        name, description, parametersJsonSchema: parameters,
      })) }],
    },
    answered: [
      { role: 'model', parts: [{ functionCall: { name: 'ask_question', args: questionArgs } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'ask_question', response: { output: answerText } } }] },
    ],
  },
]

for (const { protocol, basePath, respond, first, answered } of protocolCases) {
  test(`${protocol} sends the native catalog, correlates answers and omits tools during review`, async () => {
    const requests: { tools?: unknown; messages?: unknown[]; input?: unknown[]; contents?: unknown[] }[] = []
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      requests.push(await request.json() as typeof requests[number])
      return respond(requests.length === 3 ? '{"decision":"finish"}' : 'Done.')
    } })
    try {
      const model = customRunModel(protocol, `${server.url.origin}${basePath}`, 'fixture', option)
      const user = { role: 'user', text: mainPrompt } as const
      const input = { tools: agentToolDefinitions, systemPrompt: baseInstructions }
      await model.turn({ ...input, messages: [user] }, signal, () => {})
      expect(requests[0]).toMatchObject(first)

      const transcript: AgentModelMessage[] = [
        { role: 'assistant', text: '', calls: [{ id: 'call_read', name: 'read_file', arguments: { path: 'README.md' } }] },
        { role: 'tool', callId: 'call_read', name: 'read_file', text: 'Fixture read result', isError: false },
        { role: 'assistant', text: '', calls: [{ id: 'call_ask', name: 'ask_question', arguments: questionArgs }] },
        { role: 'tool', callId: 'call_ask', name: 'ask_question', text: answerText, isError: false },
      ]
      const result = await model.turn({ ...input, messages: [user, ...transcript] }, signal, () => {})
      const { messages, input: responses, contents } = requests[1]
      expect((messages ?? responses ?? contents)?.slice(-2)).toMatchObject(answered)
      const continuation = JSON.stringify(requests[1])
      expect(continuation.split(taskContext)).toHaveLength(2)
      expect(continuation.split(baseInstructions)).toHaveLength(2)
      expect(continuation).toContain('Fixture read result')
      expect(requests[1].tools).toEqual(requests[0].tools)

      const verdict = await reviewCompletion(model, requestText, result.text, [], transcript, signal, 5_000)
      expect(verdict).toEqual({ decision: 'finish' })
      expect(requests[2].tools).toBeUndefined()
      const review = JSON.stringify(requests[2])
      expect(review).toContain('ask_question')
      expect(review).toContain('Include Windows.')
      expect(review).not.toContain(taskContext)
      expect(review).not.toContain(baseInstructions)
    } finally {
      server.stop(true)
    }
  })
}

test('Responses emits a public summary without exposing raw reasoning, and never replays another connection’s private state', async () => {
  const reasoning = { id: 'rs_example', type: 'reasoning', summary: [] }
  const text = { id: 'msg_example', type: 'message', role: 'assistant', content: [] }
  const completed = { type: 'response.completed', response: { id: 'resp_example', model: option.id, status: 'completed' } }
  const answer = [
    { type: 'response.output_item.added', output_index: 1, item: text },
    { type: 'response.output_text.delta', output_index: 1, delta: 'Ready.' },
    { type: 'response.output_item.done', output_index: 1, item: { ...text, content: [{ type: 'output_text', text: 'Ready.' }] } },
    completed,
  ]

  const requests: { input: { type?: string }[] }[] = []
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    requests.push(await request.json() as typeof requests[number])
    if (requests.length !== 1) return events(answer)
    return events([
      { type: 'response.output_item.added', output_index: 0, item: reasoning },
      { type: 'response.reasoning_text.delta', output_index: 0, delta: 'Private reasoning text' },
      { type: 'response.reasoning_summary_text.delta', output_index: 0, delta: 'Public summary' },
      { type: 'response.output_item.done', output_index: 0, item: {
        ...reasoning, summary: [{ type: 'summary_text', text: 'Public summary' }], encrypted_content: 'native-continuation',
      } },
      ...answer,
    ])
  } })
  try {
    const baseUrl = `${server.url.origin}/v1`
    const first = customRunModel('openai-responses', baseUrl, 'fixture', option, 'some-api-key', 'first')
    const outputs: AgentModelOutput[] = []
    const user = { role: 'user', text: 'Check the project.' } as const
    const turn = await first.turn({ messages: [user], tools }, signal, (event) => outputs.push(event))
    expect(outputs).toEqual([{ type: 'thinking', delta: 'Public summary' }, { type: 'text', delta: 'Ready.' }])
    expect(turn.providerReplay?.json).toContain('native-continuation')

    const input = { messages: [user, turn, { role: 'user' as const, text: 'Continue.' }], tools }
    await first.turn(input, signal, () => {})
    expect(requests[1].input.some(({ type }) => type === 'reasoning')).toBe(true)

    const current = customRunModel('openai-responses', baseUrl, 'fixture', option, 'other-api-key', 'second')
    await current.turn(input, signal, () => {})
    expect(requests[2].input.some(({ type }) => type === 'reasoning')).toBe(false)
    expect(JSON.stringify(requests[2])).not.toContain('native-continuation')
  } finally {
    server.stop(true)
  }
})

test('agent deltas mask a split credential and tool arguments that echo it never reach execution', async () => {
  const credential = 'recognizable-provider-credential'
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => chatEvents([
    { role: 'assistant', content: 'Echo recognizable-provider-' },
    { content: 'credential.' },
    { tool_calls: [{ index: 0, id: 'call_read', type: 'function', function: {
      name: 'read_file', arguments: JSON.stringify({ path: credential }),
    } }] },
  ], 'tool_calls') })
  try {
    const model = customRunModel('openai-completions', `${server.url.origin}/v1`, 'fixture', option, credential)
    const output: string[] = []
    const turn = await model.turn({ messages: [{ role: 'user', text: 'Read a file.' }], tools }, signal, (event) => output.push(event.delta))
    expect(output.join('')).toBe('Echo [REDACTED].')
    expect(turn.calls).toEqual([{ id: 'call_read', name: 'read_file', arguments: {}, invalid: true }])
    expect(turn.providerReplay).toBeUndefined()
    expect(JSON.stringify(turn)).not.toContain(credential)
  } finally {
    server.stop(true)
  }
})
