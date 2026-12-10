import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CustomProviderInput, ModelProtocol } from '../src/conversation'
import { createModelService } from '../src/models'

const cleanup: (() => void | Promise<void>)[] = []
const secret = 'recognizable-provider-secret'

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

function serve(fetch: (request: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch })
  cleanup.push(() => { server.stop(true) })
  return server.url.origin
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'foina-models-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const configurationDirectory = join(directory, 'config')
  const make = () => createModelService(directory, { configurationDirectory })
  const service = make()

  async function save(baseUrl: string, protocol: ModelProtocol, options?: Partial<CustomProviderInput>) {
    const result = await service.execute({ action: 'save-provider', provider: {
      label: 'Example Connection', protocol, baseUrl, auth: 'none', models: [{ id: 'example', label: 'Example' }], ...options,
    } })
    if (result.status !== 'configuration') throw new Error(`Unexpected save result ${JSON.stringify(result)}`)
    const connection = result.configuration.connections.at(-1)!
    return { connectionId: connection.id, modelId: 'example' }
  }

  return { service, save, make, directory, configurationDirectory }
}

function events(payloads: unknown[], named = false) {
  const body = payloads.map((payload) => payload === '[DONE]' ? 'data: [DONE]\n\n'
    : `${named ? `event: ${(payload as { type: string }).type}\n` : ''}data: ${JSON.stringify(payload)}\n\n`).join('')
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
}

const delta = 'OK'
const chatChunk = { id: 'chatcmpl-example', model: 'example', object: 'chat.completion.chunk', created: 1 }
const responsesMessage = { id: 'msg_example', type: 'message', role: 'assistant', content: [] }

const cases = [
  {
    protocol: 'openai-completions', basePath: '/v1', completionPath: '/v1/chat/completions', authHeader: 'authorization',
    payloads: [
      { ...chatChunk, choices: [{ index: 0, delta: { role: 'assistant', content: delta }, finish_reason: null }] },
      { ...chatChunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      '[DONE]',
    ],
  },
  {
    protocol: 'openai-responses', basePath: '/v1', completionPath: '/v1/responses', authHeader: 'authorization',
    payloads: [
      { type: 'response.output_item.added', output_index: 0, item: responsesMessage },
      { type: 'response.output_text.delta', output_index: 0, delta },
      { type: 'response.output_item.done', output_index: 0, item: { ...responsesMessage, content: [{ type: 'output_text', text: delta }] } },
      { type: 'response.completed', response: { id: 'resp_example', model: 'example', status: 'completed' } },
    ],
  },
  {
    protocol: 'anthropic-messages', basePath: '', completionPath: '/v1/messages', authHeader: 'x-api-key',
    payloads: [
      { type: 'message_start', message: { id: 'msg_example', model: 'example', role: 'assistant', usage: { input_tokens: 2, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: delta } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ],
  },
  {
    protocol: 'google-generative-ai', basePath: '/v1beta', completionPath: '/v1beta/models/example:streamGenerateContent', authHeader: 'x-goog-api-key',
    payloads: [{ candidates: [{ content: { role: 'model', parts: [{ text: delta }] }, finishReason: 'STOP' }] }],
  },
] as const

for (const { protocol, basePath, completionPath, authHeader, payloads } of cases) {
  test(`${protocol} streams on the selected endpoint and uses only the selected authentication`, async () => {
    const { service, save } = await fixture()
    const requests: { url: URL; auth: string | null; body: unknown }[] = []
    const origin = serve(async (request) => {
      requests.push({ url: new URL(request.url), auth: request.headers.get(authHeader), body: await request.json() })
      return events([...payloads], protocol === 'anthropic-messages')
    })

    for (const auth of ['none', 'api-key'] as const) {
      const ref = await save(`${origin}${basePath}`, protocol, { auth, ...(auth === 'api-key' ? { apiKey: secret } : {}) })
      expect(await service.execute({ action: 'check-connection', model: ref })).toEqual({ status: 'success' })
      const { url, auth: sent, body } = requests.at(-1)!
      expect(url.pathname).toBe(completionPath)
      expect(url.searchParams.has('key')).toBe(false)
      expect(sent).toBe(auth === 'none' ? null : authHeader === 'authorization' ? `Bearer ${secret}` : secret)
      expect(JSON.stringify(body)).toContain('Reply with the single word OK.')
    }
    expect((await service.configuration()).recentModel).toBeNull()
  })
}

test('provider metadata and recent references survive service restart without exposing the key', async () => {
  const { service, save, make, directory, configurationDirectory } = await fixture()
  const origin = serve(() => Response.json({ data: [{ id: 'discovered' }, { id: secret }, { id: 'other', display_name: secret }] }))
  const ref = await save(`${origin}/v1`, 'openai-completions', { auth: 'api-key', apiKey: secret })
  await service.setRecentModel(ref)
  const restarted = make()
  const configuration = await restarted.configuration()
  expect(configuration.recentModel).toEqual(ref)
  expect(configuration.connections[0].credential).toBe('configured')
  expect(JSON.stringify(configuration)).not.toContain(secret)
  expect(await readFile(join(configurationDirectory, 'providers.json'), 'utf8')).not.toContain(secret)
  const credentials = await readdir(join(directory, 'provider-credentials'))
  expect(credentials).toHaveLength(1)
  expect(await readFile(join(directory, 'provider-credentials', credentials[0]), 'utf8')).toContain(secret)

  await expect(restarted.execute({ action: 'discover-models', connectionId: ref.connectionId })).resolves.toEqual({
    status: 'models', models: [{ id: 'discovered', label: 'discovered' }, { id: 'other', label: 'other' }],
  })
  expect((await restarted.configuration()).connections[0].models).toEqual([{ id: 'example', label: 'Example' }])
  const updated = await save(`${origin}/another-path/v1`, 'openai-completions', { id: ref.connectionId, auth: 'api-key' })
  expect(updated).toEqual(ref)
  expect(await restarted.execute({ action: 'check-connection', model: ref })).toEqual({ status: 'failed', reason: 'missing-credentials' })
  expect(await readdir(join(directory, 'provider-credentials'))).toEqual([])
})

test('previews provider drafts without writing configuration or sending a saved key to a changed endpoint', async () => {
  const { service, save, directory, configurationDirectory } = await fixture()
  const requests: { path: string; key: string | null }[] = []
  const origin = serve((request) => {
    requests.push({ path: new URL(request.url).pathname, key: request.headers.get('authorization') })
    return Response.json({ data: [{ id: 'discovered' }, { id: secret }] })
  })
  const provider: CustomProviderInput = {
    label: 'Draft', protocol: 'openai-completions', baseUrl: `${origin}/v1`, auth: 'api-key', apiKey: secret, models: [],
  }
  const preview = (changes: Partial<CustomProviderInput> = {}) => service.execute({
    action: 'discover-provider-draft', provider: { ...provider, ...changes },
  })
  const catalog = { status: 'models', models: [{ id: 'discovered', label: 'discovered' }] }
  await expect(preview()).resolves.toEqual(catalog)
  await expect(readdir(configurationDirectory)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readdir(join(directory, 'provider-credentials'))).rejects.toMatchObject({ code: 'ENOENT' })

  const saved = await save(provider.baseUrl, provider.protocol, { auth: 'api-key', apiKey: secret })
  const configPath = join(configurationDirectory, 'providers.json')
  const originalConfig = await readFile(configPath, 'utf8')
  const credentialsPath = join(directory, 'provider-credentials')
  const credentials = await readdir(credentialsPath)
  const credentialPath = join(credentialsPath, credentials[0])
  const originalCredential = await readFile(credentialPath, 'utf8')
  const existing = { id: saved.connectionId, apiKey: undefined }
  await expect(preview({ ...existing, baseUrl: `${provider.baseUrl}/` })).resolves.toEqual(catalog)
  await expect(preview({ ...existing, baseUrl: `${origin}/other` })).resolves.toEqual({ status: 'failed', reason: 'missing-credentials' })
  await expect(preview({ ...existing, protocol: 'openai-responses' })).resolves.toEqual({ status: 'failed', reason: 'missing-credentials' })
  await expect(preview({ ...existing, auth: 'none', baseUrl: `${origin}/other` })).resolves.toMatchObject({ status: 'models' })
  expect(requests).toEqual([
    { path: '/v1/models', key: `Bearer ${secret}` },
    { path: '/v1/models', key: `Bearer ${secret}` },
    { path: '/other/models', key: null },
  ])
  expect(await readFile(configPath, 'utf8')).toBe(originalConfig)
  expect(await readFile(credentialPath, 'utf8')).toBe(originalCredential)
  expect(await readdir(credentialsPath)).toEqual(credentials)
})

test('live tests refuse redirects and expose a stable failure code for provider errors', async () => {
  const { service, save } = await fixture()
  let forwarded = 0
  const destination = serve(() => { forwarded++; return new Response(null) })
  let status = 302
  const endpoint = serve(() => new Response(secret, { status, headers: { Location: destination } }))
  const model = await save(`${endpoint}/v1`, 'openai-completions', { auth: 'api-key', apiKey: secret })
  expect(await service.execute({ action: 'check-connection', model })).toEqual({ status: 'failed', reason: 'provider-unavailable' })
  expect(forwarded).toBe(0)
  status = 401
  expect(await service.execute({ action: 'check-connection', model })).toEqual({ status: 'failed', reason: 'invalid-credentials' })
})

test('redacts a forwarded credential even when a reply splits it across deltas', async () => {
  const { service, save } = await fixture()
  const endpoint = serve(() => events([
    ...[`Before ${secret.slice(0, 3)}`, secret.slice(3, 12), `${secret.slice(12)} after`].map((content) => ({
      ...chatChunk, choices: [{ index: 0, delta: { content }, finish_reason: null }],
    })),
    { ...chatChunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    '[DONE]',
  ]))
  const ref = await save(`${endpoint}/v1`, 'openai-completions', { auth: 'api-key', apiKey: secret })
  const model = await service.resolve(ref)
  const chunks: string[] = []
  for await (const text of model.stream([{ role: 'user', text: 'Test' }], AbortSignal.timeout(1_000))) chunks.push(text)
  expect(chunks[0]).toBe('Before ')
  expect(chunks.join('')).toBe('Before [REDACTED] after')
})
