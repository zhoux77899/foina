import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ChatGptAuthError, createChatGptAuth, type ChatGptAuthStatus } from './chatgpt-auth'
import {
  ModelError, type CustomConnection, type CustomProviderInput, type ModelCommand, type ModelCommandResult,
  type ModelConfiguration, type ModelFailure, type ModelOption, type ModelProtocol, type ModelRef, type ModelService, type RunModel,
} from './conversation'
import { chatGptRunModel, customRunModel, guardedProviderFetch, providerFailure } from './model-adapter'
import { isRecord } from './protocol'

type Provider = Omit<CustomConnection, 'credential'> & { credentialId?: string }

type ChatGptAuth = ReturnType<typeof createChatGptAuth>

interface ModelServiceOptions {
  configurationDirectory?: string
  auth?: ChatGptAuth
}

const liveCheckTimeout = 15_000
const maxDocumentBytes = 2 * 1024 * 1024
const maxModels = 1_024
const maxProviders = 128
const protocols: readonly ModelProtocol[] = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai']
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const modelIdPattern = /^[a-z\d._:@-]+(?:\/[a-z\d._:@-]+)*$/i

function isLabel(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value)
}

function isModelId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256 && modelIdPattern.test(value)
    && !value.split('/').some((segment) => segment === '.' || segment === '..')
}

function isOption(value: unknown): value is ModelOption {
  return isRecord(value) && isModelId(value.id) && isLabel(value.label)
}

function isModelList(value: unknown): value is ModelOption[] {
  return Array.isArray(value) && value.length <= maxModels && value.every(isOption)
    && new Set(value.map(({ id }) => id)).size === value.length
}

function isRef(value: unknown): value is ModelRef {
  return isRecord(value) && typeof value.connectionId === 'string' && uuidPattern.test(value.connectionId) && isModelId(value.modelId)
}

function isProviderFields(value: unknown): value is CustomProviderInput {
  return isRecord(value) && isLabel(value.label) && typeof value.baseUrl === 'string' && value.baseUrl.length <= 2_048
    && protocols.includes(value.protocol as ModelProtocol) && (value.auth === 'api-key' || value.auth === 'none')
    && isModelList(value.models)
}

function endpointAddress(input: string): string {
  let url: URL
  try { url = new URL(input.trim()) } catch { throw new ModelError('invalid-configuration') }
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(url.hostname)
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && loopback)
  if (!secure || url.username || url.password || url.search || url.hash) throw new ModelError('invalid-configuration')
  return url.href.replace(/\/+$/, '')
}

function isProvider(value: unknown): value is Provider {
  if (!isProviderFields(value) || !isRecord(value) || value.kind !== 'custom'
    || typeof value.id !== 'string' || !uuidPattern.test(value.id) || value.apiKey !== undefined
    || (value.credentialId !== undefined && (value.auth !== 'api-key' || typeof value.credentialId !== 'string'
      || !uuidPattern.test(value.credentialId)))) return false
  try { return endpointAddress(value.baseUrl) === value.baseUrl } catch { return false }
}

function newProvider(input: CustomProviderInput, existing?: Provider): Provider {
  if (!isProviderFields(input)) throw new ModelError('invalid-configuration')
  return {
    kind: 'custom',
    id: existing?.id ?? randomUUID(),
    label: input.label.trim(),
    protocol: input.protocol,
    baseUrl: endpointAddress(input.baseUrl),
    auth: input.auth,
    models: input.models.map(({ id, label }) => ({ id, label: label.trim() })),
  }
}

function isApiKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 8_192 && /^[\x21-\x7e]+$/.test(value)
}

function suppliedKey(input: CustomProviderInput, provider: Provider): string | undefined {
  const key = input.apiKey?.trim()
  if (provider.auth !== 'api-key' || !key) return undefined
  if (!isApiKey(key) || provider.label.includes(key) || provider.baseUrl.includes(key)
    || provider.models.some(({ id, label }) => id.includes(key) || label.includes(key))) {
    throw new ModelError('invalid-configuration')
  }
  return key
}

async function readDocument(path: string): Promise<unknown> {
  try {
    const stat = await lstat(path)
    if (!stat.isFile() || stat.size > maxDocumentBytes) throw new ModelError('storage')
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return undefined
    throw new ModelError('storage')
  }
}

async function writeDocument(path: string, data: unknown): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    const json = `${JSON.stringify(data)}\n`
    if (Buffer.byteLength(json) > maxDocumentBytes) throw new ModelError('storage')
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(temporary, json, { encoding: 'utf8', mode: 0o600, flag: 'wx', flush: true })
    await rename(temporary, path)
  } catch {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw new ModelError('storage')
  }
}

function authFailure(code: ChatGptAuthError['code']): ModelFailure {
  switch (code) {
    case 'not-connected':
    case 'reauthorization-required': return 'sign-in-required'
    case 'access-denied': return 'authorization-declined'
    case 'authorization-expired': return 'authorization-expired'
    case 'provider-rate-limited': return 'rate-limited'
    case 'storage': return 'storage'
    default: return 'provider-unavailable'
  }
}

function signInResult(status: ChatGptAuthStatus): ModelCommandResult {
  if (status.state === 'declined') return { status: 'failed', reason: 'authorization-declined' }
  if (status.state === 'failed') return { status: 'failed', reason: authFailure(status.error) }
  return { status: status.state }
}

async function readNetworkDocument(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new ModelError('provider-unavailable')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return JSON.parse(Buffer.concat(chunks).toString('utf8'))
      size += value.length
      if (size > maxDocumentBytes) throw new ModelError('provider-unavailable')
      chunks.push(value)
    }
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

async function discoverCustomModels(provider: Provider, apiKey?: string): Promise<ModelOption[]> {
  const { protocol, baseUrl } = provider
  const anthropic = protocol === 'anthropic-messages'
  const gemini = protocol === 'google-generative-ai'
  const url = new URL(`${baseUrl}/${anthropic ? 'v1/' : ''}models`)
  const request = guardedProviderFetch(url.origin, apiKey === undefined)
  const headers = new Headers({ Accept: 'application/json' })
  if (anthropic) headers.set('anthropic-version', '2023-06-01')
  if (apiKey !== undefined) {
    if (anthropic) headers.set('x-api-key', apiKey)
    else if (gemini) headers.set('x-goog-api-key', apiKey)
    else headers.set('authorization', `Bearer ${apiKey}`)
  }
  const signal = AbortSignal.timeout(liveCheckTimeout)
  const models = new Map<string, ModelOption>()
  const seenCursors = new Set<string>()
  const cursorParameter = gemini ? 'pageToken' : anthropic ? 'after_id' : 'after'
  if (anthropic) url.searchParams.set('limit', '100')
  if (gemini) url.searchParams.set('pageSize', '100')

  for (let page = 0; page < 20 && models.size < maxModels; page++) {
    const response = await request(url, { headers, signal })
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      throw new ModelError(providerFailure(response.status))
    }
    const data = await readNetworkDocument(response)
    if (!isRecord(data)) throw new ModelError('provider-unavailable')
    const rows = gemini ? data.models ?? [] : data.data
    if (!Array.isArray(rows)) throw new ModelError('provider-unavailable')
    for (const row of rows) {
      if (!isRecord(row)) continue
      if (gemini && Array.isArray(row.supportedGenerationMethods) && !row.supportedGenerationMethods.includes('generateContent')) continue
      const id = gemini && typeof row.name === 'string' ? row.name.replace(/^models\//, '') : row.id
      const label = gemini ? row.displayName : row.display_name
      if (!isModelId(id) || (apiKey && id.includes(apiKey))) continue
      models.set(id, { id, label: isLabel(label) && (!apiKey || !label.includes(apiKey)) ? label.trim() : id })
      if (models.size === maxModels) break
    }
    const last = rows.at(-1)
    const cursor = gemini ? data.nextPageToken : data.has_more === true ? data.last_id ?? (isRecord(last) && last.id) : undefined
    if (typeof cursor !== 'string' || cursor.length === 0) break
    if (cursor.length > 2_048 || seenCursors.has(cursor) || (apiKey && cursor.includes(apiKey))) {
      throw new ModelError('provider-unavailable')
    }
    seenCursors.add(cursor)
    url.searchParams.set(cursorParameter, cursor)
  }
  return [...models.values()]
}

export function createModelService(directory: string, {
  configurationDirectory = directory, auth = createChatGptAuth(directory),
}: ModelServiceOptions = {}): ModelService & { dispose(): void } {
  const providersPath = join(configurationDirectory, 'providers.json')
  const recentPath = join(directory, 'recent-model.json')
  const credentialsDirectory = join(directory, 'provider-credentials')
  const chatGptModels = new Map<string, ModelOption[]>()
  let writes = Promise.resolve()

  function orderedStorage<T>(operation: () => Promise<T>): Promise<T> {
    const result = writes.then(operation)
    writes = result.then(() => undefined, () => undefined)
    return result
  }

  async function loadProviders(): Promise<Provider[]> {
    const document = await readDocument(providersPath)
    if (document === undefined) return []
    if (!isRecord(document) || document.version !== 1 || !Array.isArray(document.connections)
      || document.connections.length > maxProviders || !document.connections.every(isProvider)
      || new Set(document.connections.map(({ id }) => id)).size !== document.connections.length) throw new ModelError('storage')
    return document.connections
  }

  function credentialPath(credentialId: string) { return join(credentialsDirectory, `${credentialId}.json`) }

  async function loadKey(provider: Provider): Promise<string | undefined> {
    if (!provider.credentialId) return undefined
    const document = await readDocument(credentialPath(provider.credentialId))
    if (document === undefined) return undefined
    if (!isRecord(document) || document.version !== 1 || !isApiKey(document.apiKey)) throw new ModelError('storage')
    return document.connectionId === provider.id && document.baseUrl === provider.baseUrl && document.protocol === provider.protocol
      ? document.apiKey : undefined
  }

  async function saveProvider(input: CustomProviderInput): Promise<void> {
    return orderedStorage(async () => {
      const providers = await loadProviders()
      const existing = input.id === undefined ? undefined : providers.find(({ id }) => input.id === id)
      if (input.id !== undefined ? !existing : providers.length >= maxProviders) throw new ModelError('invalid-configuration')
      const next = newProvider(input, existing)
      const apiKey = suppliedKey(input, next)
      let createdCredential: string | undefined
      if (apiKey) {
        createdCredential = randomUUID()
        await writeDocument(credentialPath(createdCredential), {
          version: 1, connectionId: next.id, baseUrl: next.baseUrl, protocol: next.protocol, apiKey,
        })
        next.credentialId = createdCredential
      } else if (next.auth === 'api-key' && existing?.baseUrl === next.baseUrl && existing.protocol === next.protocol) {
        next.credentialId = existing.credentialId
      }
      const connections = existing ? providers.map((provider) => provider.id === next.id ? next : provider) : [...providers, next]
      try {
        await writeDocument(providersPath, { version: 1, connections })
      } catch (error) {
        if (createdCredential) await rm(credentialPath(createdCredential), { force: true }).catch(() => undefined)
        throw error
      }
      if (existing?.credentialId && existing.credentialId !== next.credentialId) {
        await rm(credentialPath(existing.credentialId), { force: true }).catch(() => undefined)
      }
    })
  }

  async function removeProvider(id: string): Promise<void> {
    return orderedStorage(async () => {
      const providers = await loadProviders()
      const existing = providers.find((provider) => provider.id === id)
      if (!existing) return
      await writeDocument(providersPath, { version: 1, connections: providers.filter((provider) => provider.id !== id) })
      if (existing.credentialId) await rm(credentialPath(existing.credentialId), { force: true }).catch(() => undefined)
    })
  }

  async function lookupCustom(connectionId: string): Promise<{ provider: Provider; apiKey?: string } | undefined> {
    return orderedStorage(async () => {
      const provider = (await loadProviders()).find(({ id }) => id === connectionId)
      if (!provider) return undefined
      const apiKey = await loadKey(provider)
      if (!apiKey && provider.auth === 'api-key') throw new ModelError('missing-credentials')
      return { provider, apiKey }
    })
  }

  async function discoverDraft(input: CustomProviderInput): Promise<ModelOption[]> {
    const { provider, apiKey } = await orderedStorage(async () => {
      const existing = input.id === undefined ? undefined : (await loadProviders()).find(({ id }) => id === input.id)
      if (input.id !== undefined && !existing) throw new ModelError('invalid-configuration')
      const provider = newProvider(input, existing)
      if (provider.auth === 'none') return { provider }

      const key = suppliedKey(input, provider) ?? (existing && existing.baseUrl === provider.baseUrl
        && existing.protocol === provider.protocol ? await loadKey(existing) : undefined)
      if (!key) throw new ModelError('missing-credentials')
      return { provider, apiKey: key }
    })
    return discoverCustomModels(provider, apiKey)
  }

  async function refreshChatGptModels(connectionId: string, signal?: AbortSignal): Promise<ModelOption[]> {
    const models = (await auth.listModels(connectionId, signal))
      .map(({ id, name }) => ({ id, label: name })).filter(isOption).slice(0, maxModels)
    chatGptModels.set(connectionId, models)
    return models
  }

  async function configuration(): Promise<ModelConfiguration> {
    const [[custom, recent], accounts] = await Promise.all([
      orderedStorage(async () => Promise.all([
        Promise.all((await loadProviders()).map(async (provider): Promise<CustomConnection> => ({
          kind: provider.kind, id: provider.id, label: provider.label, protocol: provider.protocol, baseUrl: provider.baseUrl,
          auth: provider.auth, models: provider.models, credential: provider.auth === 'none' ? 'none' : await loadKey(provider) ? 'configured' : 'missing',
        }))),
        readDocument(recentPath),
      ])),
      auth.listAccounts(),
    ])
    const chatgpt = await Promise.all(accounts.map(async ({ id, name, email, accountId, state }) => {
      const connected = state === 'connected'
      const models = connected ? chatGptModels.get(id) ?? await refreshChatGptModels(id).catch(() => []) : []
      return {
        kind: 'chatgpt', id, label: name, ...(email ? { email } : {}), ...(accountId ? { accountId } : {}),
        credential: connected ? 'configured' : 'missing', models,
      } as const
    }))
    const connections = [...custom, ...chatgpt]
    const lastRef = isRecord(recent) && recent.version === 1 && isRef(recent.model) ? recent.model : null
    const recentModel = lastRef && connections.some(({ id, credential, models }) => id === lastRef.connectionId
      && credential !== 'missing' && models.some((model) => model.id === lastRef.modelId)) ? lastRef : null
    return { connections, recentModel }
  }

  async function resolve(ref: ModelRef, signal?: AbortSignal): Promise<RunModel> {
    if (!isRef(ref)) throw new ModelError('invalid-configuration')
    try {
      const custom = await lookupCustom(ref.connectionId)
      if (custom) {
        const { provider, apiKey } = custom
        const option = provider.models.find(({ id }) => id === ref.modelId)
        if (!option) throw new ModelError('model-unavailable')
        return customRunModel(provider.protocol, provider.baseUrl, provider.id, option, apiKey, provider.credentialId)
      }
      if (!(await auth.listAccounts()).some(({ id }) => id === ref.connectionId)) throw new ModelError('model-unavailable')
      const access = await auth.resolveAccess(ref.connectionId, signal)
      const models = chatGptModels.get(ref.connectionId) ?? await refreshChatGptModels(ref.connectionId, signal)
      const option = models.find(({ id }) => id === ref.modelId)
      if (!option) throw new ModelError('model-unavailable')
      return chatGptRunModel(option, access, ref.connectionId)
    } catch (error) {
      if (error instanceof ModelError) throw error
      throw new ModelError(error instanceof ChatGptAuthError ? authFailure(error.code) : 'provider-unavailable')
    }
  }

  return {
    configuration,
    resolve,
    dispose: () => auth.dispose(),
    async setRecentModel(ref) {
      if (!isRef(ref)) throw new ModelError('invalid-configuration')
      await orderedStorage(() => writeDocument(recentPath, { version: 1, model: ref }))
    },
    async execute(command) {
      try {
        switch (command.action) {
          case 'configuration': return { status: 'configuration', configuration: await configuration() }
          case 'save-provider':
            await saveProvider(command.provider)
            return { status: 'configuration', configuration: await configuration() }
          case 'remove-provider':
            await removeProvider(command.connectionId)
            return { status: 'configuration', configuration: await configuration() }
          case 'discover-models': {
            const custom = await lookupCustom(command.connectionId)
            const models = custom ? await discoverCustomModels(custom.provider, custom.apiKey)
              : await refreshChatGptModels(command.connectionId, AbortSignal.timeout(liveCheckTimeout))
            return { status: 'models', models }
          }
          case 'discover-provider-draft': return { status: 'models', models: await discoverDraft(command.provider) }
          case 'check-connection': {
            const signal = AbortSignal.timeout(liveCheckTimeout)
            const model = await resolve(command.model, signal)
            let responded = false
            for await (const text of model.stream([{ role: 'user', text: 'Reply with the single word OK.' }], signal)) {
              responded ||= text.trim() !== ''
            }
            if (!responded) throw new ModelError('provider-unavailable')
            return { status: 'success' }
          }
          case 'start-sign-in': return { status: 'sign-in-started', ...await auth.start(command.connectionId) }
          case 'sign-in-status': return signInResult(auth.status(command.attemptId))
          case 'cancel-sign-in': return signInResult(auth.cancel(command.attemptId))
          case 'sign-out': {
            chatGptModels.delete(command.connectionId)
            const { revoked } = await auth.disconnect(command.connectionId)
            return { status: revoked ? 'success' : 'revocation-unconfirmed' }
          }
        }
      } catch (error) {
        return { status: 'failed', reason: error instanceof ModelError ? error.code
          : error instanceof ChatGptAuthError ? authFailure(error.code) : 'provider-unavailable' }
      }
    },
  }
}
