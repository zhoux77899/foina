import { expect, test } from 'bun:test'
import type { AgentModelOutput } from '../src/agent-model'
import { customRunModel } from '../src/model-adapter'

const option = { id: 'offline', label: 'Offline' }
const signal = new AbortController().signal
const tools = [{ name: 'read_file', description: 'Read a text file', parameters: {
  type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false,
} }]
const chatChunk = { id: 'chatcmpl-example', model: option.id, object: 'chat.completion.chunk', created: 1 }

function events(payloads: unknown[]) {
  const body = payloads.map((payload) => `data: ${payload === '[DONE]' ? payload : JSON.stringify(payload)}\n\n`).join('')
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
    const call = await model.turn!({ messages: [user], tools }, signal, (event) => outputs.push(event))
    expect(outputs).toEqual([{ type: 'text', delta: 'Checking the project.' }])
    expect(call).toMatchObject({ role: 'assistant', text: 'Checking the project.', calls: [
      { id: 'call_read', name: 'read_file', arguments: { path: 'README.md' } },
    ] })
    expect(requests[0].tools).toMatchObject([{ type: 'function', function: { name: 'read_file' } }])

    const result = await model.turn!({ messages: [user, call, {
      role: 'tool', callId: 'call_read', name: 'read_file', text: 'Fixture read result', isError: false,
    }], tools }, signal, () => {})
    expect(result.text).toBe('Done.')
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
    const turn = await first.turn!({ messages: [user], tools }, signal, (event) => outputs.push(event))
    expect(outputs).toEqual([{ type: 'thinking', delta: 'Public summary' }, { type: 'text', delta: 'Ready.' }])
    expect(turn.providerReplay?.json).toContain('native-continuation')

    const input = { messages: [user, turn, { role: 'user' as const, text: 'Continue.' }], tools }
    await first.turn!(input, signal, () => {})
    expect(requests[1].input.some(({ type }) => type === 'reasoning')).toBe(true)

    const current = customRunModel('openai-responses', baseUrl, 'fixture', option, 'other-api-key', 'second')
    await current.turn!(input, signal, () => {})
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
    const turn = await model.turn!({ messages: [{ role: 'user', text: 'Read a file.' }], tools }, signal, (event) => output.push(event.delta))
    expect(output.join('')).toBe('Echo [REDACTED].')
    expect(turn.calls).toEqual([{ id: 'call_read', name: 'read_file', arguments: {}, invalid: true }])
    expect(turn.providerReplay).toBeUndefined()
    expect(JSON.stringify(turn)).not.toContain(credential)
  } finally {
    server.stop(true)
  }
})
