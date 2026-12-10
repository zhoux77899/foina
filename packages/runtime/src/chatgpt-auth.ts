import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { renameSync } from 'node:fs'
import { lstat, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose'
import { isRecord } from './protocol'

const issuer = 'https://auth.openai.com'
const resource = 'https://api.openai.com/v1'
const dynamicClient = 'dynamic_agent_client'
const planScope = 'chatgpt.tokens.use.direct'
const scopes = `openid profile email offline_access resource.invoke ${planScope}`
const callbackPath = '/auth/callback'
const authTimeout = 5 * 60_000
const requestTimeout = 10_000
const documentLimit = 2 * 1024 * 1024

export type ChatGptAuthErrorCode = 'not-connected' | 'reauthorization-required' | 'access-denied'
  | 'invalid-response' | 'provider-unavailable' | 'provider-rate-limited' | 'storage' | 'authorization-expired'

export class ChatGptAuthError extends Error {
  constructor(readonly code: ChatGptAuthErrorCode) {
    super(`ChatGPT: ${code}`)
    this.name = 'ChatGptAuthError'
  }
}

export interface ChatGptAccount {
  id: string
  name: string
  email?: string
  readonly accountId?: string
  state: 'connected' | 'reauthorization-required' | 'signed-out'
}

export interface ChatGptModel {
  id: string
  name: string
}

export type ChatGptAuthStatus =
  | { state: 'pending' | 'declined' | 'canceled' }
  | { state: 'connected'; accountId: string }
  | { state: 'failed'; error: ChatGptAuthErrorCode }

interface Credentials {
  accessToken: string
  refreshToken: string
  idToken: string
  scope: string
  refreshAfter: number
}

interface Registration extends Omit<ChatGptAccount, 'accountId'> {
  clientId: string
  subject: string
  credentials?: Credentials
}

interface AuthStore {
  hostId: string
  registrations: Registration[]
}

interface Attempt {
  controller: AbortController
  accountId?: string
  status: ChatGptAuthStatus
  server: Server
  timeout: NodeJS.Timeout
  received: boolean
}

interface Options {
  fetch?: typeof globalThis.fetch
  now?: () => number
  attemptTimeout?: number
}

const callbackMessages = {
  en: {
    accepted: 'Return to Foina to finish connecting your ChatGPT account.',
    invalid: 'Foina could not use this ChatGPT sign-in callback.',
  },
  zh: {
    accepted: '请返回 Foina 完成 ChatGPT 账号连接。',
    invalid: 'Foina 无法使用这次 ChatGPT 登录回调。',
  },
}

function publicAccount({ id, name, email, subject, state }: Registration): ChatGptAccount {
  return { id, name, ...(email ? { email } : {}), accountId: subject, state }
}

function randomValue() {
  return randomBytes(32).toString('base64url')
}

function isText(value: unknown, maxLength = 16_384): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength
}

function parseCredential(value: unknown): value is Credentials {
  return isRecord(value) && isText(value.accessToken) && isText(value.refreshToken)
    && isText(value.idToken) && isText(value.scope, 2048)
    && value.scope.split(/\s+/).includes(planScope)
    && typeof value.refreshAfter === 'number' && Number.isFinite(value.refreshAfter)
}

function parseRegistration(value: unknown): value is Registration {
  return isRecord(value) && isText(value.id, 128) && isText(value.name, 384) && isText(value.subject, 512)
    && isText(value.clientId, 512) && value.clientId !== dynamicClient
    && (value.email === undefined || isText(value.email, 320))
    && (value.state === 'connected' ? parseCredential(value.credentials)
      : (value.state === 'signed-out' || value.state === 'reauthorization-required') && value.credentials === undefined)
}

function parseStore(value: unknown): AuthStore {
  if (!isRecord(value) || !isText(value.hostId, 64) || !/^urn:uuid:[a-f\d-]{36}$/.test(value.hostId)
    || !Array.isArray(value.registrations) || !value.registrations.every(parseRegistration)
    || new Set(value.registrations.map(({ id }) => id)).size !== value.registrations.length
    || new Set(value.registrations.map(({ clientId }) => clientId)).size !== value.registrations.length) {
    throw new ChatGptAuthError('storage')
  }
  return { hostId: value.hostId, registrations: value.registrations }
}

function statusError(error: unknown): ChatGptAuthErrorCode {
  return error instanceof ChatGptAuthError ? error.code : 'provider-unavailable'
}

async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new ChatGptAuthError('invalid-response')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > documentLimit) {
        void reader.cancel().catch(() => undefined)
        throw new ChatGptAuthError('invalid-response')
      }
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8')) as unknown
  } catch (error) {
    throw new ChatGptAuthError(error instanceof SyntaxError ? 'invalid-response' : statusError(error))
  } finally {
    reader.releaseLock()
  }
}

function readTokens(value: unknown, now: number, previous?: Credentials): Credentials {
  if (!isRecord(value)) throw new ChatGptAuthError('invalid-response')
  const scope = value.scope ?? previous?.scope
  const idToken = previous?.idToken ?? value.id_token
  if (!isText(idToken) || (scope !== undefined && typeof scope !== 'string')) {
    throw new ChatGptAuthError('invalid-response')
  }
  if (!scope?.split(/\s+/).includes(planScope)) throw new ChatGptAuthError('access-denied')
  if (!isText(scope, 2048) || !isText(value.access_token) || !isText(value.refresh_token)
    || typeof value.expires_in !== 'number' || !Number.isSafeInteger(value.expires_in) || value.expires_in <= 0
    || value.expires_in > 86_400 || (value.token_type !== undefined && value.token_type !== 'Bearer')) {
    throw new ChatGptAuthError('invalid-response')
  }
  const lifetime = value.expires_in * 1000
  return {
    accessToken: value.access_token,
    refreshToken: value.refresh_token,
    idToken,
    scope,
    refreshAfter: now + lifetime - Math.min(120_000, lifetime / 5),
  }
}

function callbackReply(request: IncomingMessage, response: ServerResponse, accepted: boolean) {
  const language = request.headers['accept-language']?.startsWith('zh') ? 'zh' : 'en'
  response.writeHead(accepted ? 200 : 400, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'",
    'Referrer-Policy': 'no-referrer',
    'Content-Language': language,
  })
  response.end(callbackMessages[language][accepted ? 'accepted' : 'invalid'])
}

export function createChatGptAuth(directory: string, options: Options = {}) {
  const fetcher = options.fetch ?? globalThis.fetch
  const now = options.now ?? Date.now
  const path = join(directory, 'chatgpt-auth.json')
  const attempts = new Map<string, Attempt>()
  const accountQueues = new Map<string, Promise<unknown>>()
  const signingOut = new Set<string>()
  let loaded: Promise<AuthStore> | undefined
  let store: AuthStore | undefined
  let writeQueue: Promise<unknown> = Promise.resolve()
  let activeAttempt: string | undefined
  let revocationEndpoint: URL | undefined

  async function load(): Promise<AuthStore> {
    if (store) return store
    loaded ??= (async () => {
      try {
        const info = await lstat(path)
        if (!info.isFile() || info.size > documentLimit || (process.platform !== 'win32'
          && (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0))) throw new ChatGptAuthError('storage')
        return store = parseStore(JSON.parse(await readFile(path, 'utf8')) as unknown)
      } catch (error) {
        if (!isRecord(error) || error.code !== 'ENOENT') throw new ChatGptAuthError('storage')
        return store = { hostId: `urn:uuid:${randomUUID()}`, registrations: [] }
      }
    })().catch((error: unknown) => {
      loaded = undefined
      throw error
    })
    return loaded
  }

  function update(change: (current: AuthStore) => AuthStore, signal?: AbortSignal) {
    const write = writeQueue.then(async () => {
      const current = await load()
      const next = change(current)
      const temporaryPath = `${path}.${randomUUID()}.tmp`
      try {
        const data = `${JSON.stringify(next)}\n`
        if (Buffer.byteLength(data) > documentLimit) throw new ChatGptAuthError('storage')
        await writeFile(temporaryPath, data, { encoding: 'utf8', flag: 'wx', mode: 0o600, flush: true })
        signal?.throwIfAborted()
        renameSync(temporaryPath, path)
        store = next
      } catch {
        await rm(temporaryPath, { force: true }).catch(() => undefined)
        throw new ChatGptAuthError('storage')
      }
      return next
    })
    writeQueue = write.catch(() => undefined)
    return write
  }

  function forAccount<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const result = (accountQueues.get(id) ?? Promise.resolve()).then(operation, operation)
    accountQueues.set(id, result)
    const clear = () => {
      if (accountQueues.get(id) === result) accountQueues.delete(id)
    }
    void result.then(clear, clear)
    return result
  }

  function save(registration: Registration, signal?: AbortSignal) {
    return update((current) => {
      const registrations = current.registrations.slice()
      const index = registrations.findIndex(({ id }) => id === registration.id)
      if (index < 0) registrations.push(registration)
      else registrations[index] = registration
      return { ...current, registrations }
    }, signal)
  }

  async function request(url: URL, init: RequestInit = {}): Promise<Response> {
    const timeout = AbortSignal.timeout(requestTimeout)
    try {
      return await fetcher(url, {
        ...init,
        redirect: 'error',
        signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
      })
    } catch {
      throw new ChatGptAuthError('provider-unavailable')
    }
  }

  const keys = createRemoteJWKSet(new URL('/.well-known/jwks.json', issuer), {
    [customFetch]: (url, init) => request(new URL(url), init),
  })

  async function exchange(body: URLSearchParams, signal?: AbortSignal): Promise<unknown> {
    const response = await request(new URL('/api/accounts/oauth/token', issuer), { method: 'POST', body, signal })
    if (response.ok) return readJson(response)
    if (response.status === 429) throw new ChatGptAuthError('provider-rate-limited')
    if (response.status >= 500) throw new ChatGptAuthError('provider-unavailable')
    const error = await readJson(response).catch(() => undefined)
    if (isRecord(error) && error.error === 'invalid_grant') throw new ChatGptAuthError('reauthorization-required')
    throw new ChatGptAuthError('invalid-response')
  }

  function finish(id: string, state: ChatGptAuthStatus) {
    const attempt = attempts.get(id)
    if (!attempt || attempt.status.state !== 'pending') return
    attempt.status = state
    clearTimeout(attempt.timeout)
    attempt.server.close()
    attempt.server.closeAllConnections()
    if (activeAttempt === id) activeAttempt = undefined
  }

  function cancel(id: string): ChatGptAuthStatus {
    const attempt = attempts.get(id)
    if (attempt?.status.state === 'pending') {
      attempt.controller.abort()
      finish(id, { state: 'canceled' })
    }
    return status(id)
  }

  function status(id: string): ChatGptAuthStatus {
    return attempts.get(id)?.status ?? { state: 'failed', error: 'authorization-expired' }
  }

  async function device() {
    const state = await load()
    // Persist the installation identity before the browser can register it with OpenAI.
    await update((current) => current)
    return state.hostId
  }

  async function start(accountId?: string) {
    for (const [previousId, attempt] of attempts) {
      if (attempts.size < 32) break
      if (attempt.status.state !== 'pending') attempts.delete(previousId)
    }
    const id = randomUUID()
    const { registrations } = await load()
    const previous = registrations.find((account) => account.id === accountId)
    if (accountId && (!previous || signingOut.has(accountId))) throw new ChatGptAuthError('not-connected')
    const hostId = await device()
    if (activeAttempt) cancel(activeAttempt)
    const controller = new AbortController()
    const state = randomValue()
    const nonce = randomValue()
    const verifier = randomValue()
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    let callbackUrl: URL

    async function complete(code: string, clientId: string) {
      try {
        const token = await exchange(new URLSearchParams({
          grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier,
          redirect_uri: callbackUrl.href, resource,
        }), controller.signal)
        if (!isRecord(token) || !isText(token.id_token)) throw new ChatGptAuthError('invalid-response')
        const { payload } = await jwtVerify(token.id_token, keys, {
          issuer, audience: clientId, algorithms: ['RS256'], requiredClaims: ['sub', 'exp', 'nonce'],
        }).catch((error: unknown) => {
          throw error instanceof ChatGptAuthError ? error : new ChatGptAuthError('invalid-response')
        })
        if (payload.nonce !== nonce || !isText(payload.sub, 512)
          || (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== clientId)
          || (previous && previous.subject !== payload.sub)) {
          throw new ChatGptAuthError('invalid-response')
        }
        controller.signal.throwIfAborted()
        const existing = (await load()).registrations.find((account) => account.clientId === clientId)
        if (existing && existing.subject !== payload.sub) throw new ChatGptAuthError('invalid-response')
        const email = isText(payload.email, 320) && payload.email_verified === true ? payload.email : undefined
        const displayName = isText(payload.name, 256) ? payload.name : email
        const accountId = (previous ?? existing)?.id ?? randomUUID()
        const label = (previous ?? existing)?.name ?? `${displayName ?? 'ChatGPT'} · ${accountId.slice(0, 8)}`
        const registration = { id: accountId, name: label, email, clientId, subject: payload.sub }

        await forAccount(accountId, async () => {
          controller.signal.throwIfAborted()
          let credentials: Credentials
          try {
            credentials = readTokens(token, now())
          } catch (error) {
            if (statusError(error) === 'access-denied' && !previous && !existing) {
              await save({ ...registration, state: 'signed-out' }, controller.signal)
            }
            throw error
          }
          await save({ ...registration, state: 'connected', credentials }, controller.signal)
          finish(id, { state: 'connected', accountId })
        })
      } catch (error) {
        const code = statusError(error)
        finish(id, code === 'access-denied' ? { state: 'declined' } : { state: 'failed', error: code })
      }
    }

    const server = createServer({ requestTimeout: 5_000, headersTimeout: 5_000 }, (request, response) => {
      if (request.method !== 'GET' || request.headers.host !== callbackUrl.host || !request.url?.startsWith('/')) {
        return callbackReply(request, response, false)
      }
      let url: URL
      try {
        url = new URL(request.url, callbackUrl)
      } catch {
        return callbackReply(request, response, false)
      }
      const returnedState = url.searchParams.get('state')
      if (url.origin !== callbackUrl.origin || url.pathname !== callbackPath || attempt.received
        || !returnedState || returnedState.length !== state.length || !/^[\w-]+$/.test(returnedState)
        || !timingSafeEqual(Buffer.from(returnedState), Buffer.from(state))) return callbackReply(request, response, false)

      const oauthError = url.searchParams.get('error')
      const code = url.searchParams.get('code')
      const returnedClientId = url.searchParams.get('client_id')
      const clientId = returnedClientId ?? previous?.clientId
      if (oauthError) {
        attempt.received = true
        response.once('finish', () => finish(id, oauthError === 'access_denied'
          ? { state: 'declined' } : { state: 'failed', error: 'invalid-response' }))
        callbackReply(request, response, true)
        return
      }
      if (!isText(code, 4096) || !isText(clientId, 512) || clientId === dynamicClient
        || (previous && clientId !== previous.clientId)) return callbackReply(request, response, false)

      attempt.received = true
      callbackReply(request, response, true)
      void complete(code, clientId)
    })
    server.unref()
    const timeout = setTimeout(() => {
      controller.abort()
      finish(id, { state: 'failed', error: 'authorization-expired' })
    }, options.attemptTimeout ?? authTimeout)
    timeout.unref()
    const attempt: Attempt = { controller, accountId, status: { state: 'pending' }, server, timeout, received: false }
    attempts.set(id, attempt)
    activeAttempt = id
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.once('close', reject)
        server.listen({ host: '127.0.0.1', port: 0, exclusive: true, signal: controller.signal }, resolve)
      })
      const address = server.address()
      if (!address || typeof address === 'string') throw new ChatGptAuthError('provider-unavailable')
      callbackUrl = new URL(`http://127.0.0.1:${address.port}${callbackPath}`)
      server.on('error', () => finish(id, { state: 'failed', error: 'provider-unavailable' }))
    } catch {
      finish(id, { state: 'failed', error: 'provider-unavailable' })
      throw new ChatGptAuthError('provider-unavailable')
    }

    const authorization = new URL('/api/accounts/authorize', issuer)
    authorization.search = new URLSearchParams({
      client_id: previous?.clientId ?? dynamicClient,
      ext_agent_host_id: hostId, response_type: 'code', redirect_uri: callbackUrl.href,
      scope: scopes, resource, state, nonce, code_challenge: challenge, code_challenge_method: 'S256',
      ...(previous ? {} : { agent_name_hint: 'Foina' }),
    }).toString()
    // Account selection remains available without putting a retained ID token in a browser URL.
    return { attemptId: id, authorizationUrl: authorization.href }
  }

  async function resolveAccess(id: string, signal?: AbortSignal): Promise<string> {
    return forAccount(id, async () => {
      signal?.throwIfAborted()
      const registration = (await load()).registrations.find((account) => account.id === id)
      if (signingOut.has(id) || !registration || registration.state === 'signed-out') {
        throw new ChatGptAuthError('not-connected')
      }
      const { credentials } = registration
      if (!credentials) throw new ChatGptAuthError('reauthorization-required')
      if (credentials.refreshAfter > now()) return credentials.accessToken

      try {
        // Finish a rotating refresh even when its initiating Run is canceled.
        const token = await exchange(new URLSearchParams({
          grant_type: 'refresh_token', client_id: registration.clientId,
          refresh_token: credentials.refreshToken, resource,
        }))
        const replacement = readTokens(token, now(), credentials)
        await save({ ...registration, credentials: replacement })
        signal?.throwIfAborted()
        if (signingOut.has(id)) throw new ChatGptAuthError('not-connected')
        return replacement.accessToken
      } catch (error) {
        if (statusError(error) === 'access-denied' || statusError(error) === 'reauthorization-required') {
          await save({ ...registration, state: 'reauthorization-required', credentials: undefined })
          throw new ChatGptAuthError('reauthorization-required')
        }
        throw error
      }
    })
  }

  async function getRevocationEndpoint(): Promise<URL> {
    if (revocationEndpoint) return revocationEndpoint
    const response = await request(new URL('/.well-known/openid-configuration', issuer))
    if (!response.ok) throw new ChatGptAuthError('provider-unavailable')
    const metadata = await readJson(response)
    if (!isRecord(metadata) || metadata.issuer !== issuer || !isText(metadata.revocation_endpoint, 2048)) {
      throw new ChatGptAuthError('invalid-response')
    }
    const endpoint = URL.parse(metadata.revocation_endpoint)
    if (!endpoint || endpoint.origin !== issuer || endpoint.username || endpoint.password || endpoint.hash || endpoint.search) {
      throw new ChatGptAuthError('invalid-response')
    }
    return revocationEndpoint = endpoint
  }

  async function revoke(registration: Registration, credentials: Credentials): Promise<boolean> {
    for (const pause of [0, 250, 500]) {
      if (pause) await delay(pause)
      try {
        const response = await request(await getRevocationEndpoint(), {
          method: 'POST',
          body: new URLSearchParams({ token: credentials.refreshToken, token_type_hint: 'refresh_token', client_id: registration.clientId }),
        })
        void response.body?.cancel().catch(() => undefined)
        if (response.status < 500 && response.status !== 429) return response.status === 200
      } catch {
        // A transient failure can be retried while the latest refresh token is still available.
      }
    }
    return false
  }

  function disconnect(id: string): Promise<{ revoked: boolean }> {
    const attempt = activeAttempt && attempts.get(activeAttempt)
    if (attempt && attempt.accountId === id && activeAttempt) cancel(activeAttempt)
    signingOut.add(id)
    return forAccount(id, async () => {
      try {
        const registration = (await load()).registrations.find((account) => account.id === id)
        if (!registration || registration.state === 'signed-out') return { revoked: true }
        const revoked = !registration.credentials || await revoke(registration, registration.credentials)
        await save({ ...registration, state: 'signed-out', credentials: undefined })
        return { revoked }
      } finally {
        signingOut.delete(id)
      }
    })
  }

  async function listModels(id: string, signal?: AbortSignal): Promise<ChatGptModel[]> {
    const access = await resolveAccess(id, signal)
    const response = await request(new URL(`${resource}/models`), { headers: { Authorization: `Bearer ${access}` }, signal })
    if (response.status === 401 || response.status === 403) throw new ChatGptAuthError('reauthorization-required')
    if (response.status === 429) throw new ChatGptAuthError('provider-rate-limited')
    if (!response.ok) throw new ChatGptAuthError('provider-unavailable')
    const result = await readJson(response)
    if (!isRecord(result) || !Array.isArray(result.models)) throw new ChatGptAuthError('invalid-response')
    const models = new Map<string, ChatGptModel>()
    for (const model of result.models) {
      if (isRecord(model) && model.visibility === 'list' && isText(model.slug, 256)
        && isText(model.display_name, 256) && !models.has(model.slug)) {
        models.set(model.slug, { id: model.slug, name: model.display_name })
      }
    }
    return [...models.values()]
  }

  return {
    start, status, cancel, resolveAccess, listModels, disconnect,
    async listAccounts(): Promise<ChatGptAccount[]> {
      return (await load()).registrations.map(publicAccount)
    },
    dispose() {
      if (activeAttempt) cancel(activeAttempt)
    },
  }
}
