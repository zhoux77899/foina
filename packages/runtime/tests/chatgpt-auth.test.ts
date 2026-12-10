import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { createChatGptAuth } from '../src/chatgpt-auth'
import { createModelService } from '../src/models'

const issuer = 'https://auth.openai.com'
const resource = 'https://api.openai.com/v1'
const credentialsMarker = 'test-secret-marker'
const planScope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
const cleanup: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const remove of cleanup.splice(0).reverse()) await remove()
})

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'foina-chatgpt-auth-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const publicJwk = { ...await exportJWK(publicKey), kid: 'test-key', alg: 'RS256', use: 'sig' }
  const identityRequests = new Map<string, {
    authorization: URL; subject: string; scope: string; nonce: string; expiresIn: number; emailVerified: boolean;
  }>()
  const refreshes: string[] = []
  const revocations: string[] = []
  let tokenCalls = 0
  let clock = Date.now()
  let refreshGate: Promise<void> | undefined

  const mockFetch: typeof globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? new URL(input.url) : new URL(input)
    const form = init?.body as URLSearchParams | undefined
    if (url.href === `${issuer}/.well-known/jwks.json`) return Response.json({ keys: [publicJwk] })
    if (url.href === `${issuer}/.well-known/openid-configuration`) {
      return Response.json({ issuer, revocation_endpoint: `${issuer}/api/accounts/oauth/revoke` })
    }
    if (url.href === `${issuer}/api/accounts/oauth/revoke`) {
      expect(form?.get('token_type_hint')).toBe('refresh_token')
      revocations.push(form!.get('token')!)
      return new Response(null)
    }
    if (url.href === `${resource}/models`) {
      expect(new Headers(init?.headers).get('authorization')).toContain(credentialsMarker)
      return Response.json({ models: [
        { slug: 'listed', display_name: 'Listed Model', visibility: 'list' },
        { slug: 'hidden', display_name: 'Hidden Model', visibility: 'hidden' },
      ] })
    }
    if (url.href !== `${issuer}/api/accounts/oauth/token` || !form) throw new Error('Unexpected request')
    expect(form.get('resource')).toBe(resource)
    if (form.get('grant_type') === 'refresh_token') {
      const refreshToken = form.get('refresh_token')!
      refreshes.push(refreshToken)
      if (refreshGate) await refreshGate
      return Response.json({
        access_token: `${credentialsMarker}-renewed`, refresh_token: `${credentialsMarker}-replacement`,
        token_type: 'Bearer', expires_in: 3600,
      })
    }

    tokenCalls++
    const code = form.get('code')!
    const { authorization, subject, scope, nonce, expiresIn, emailVerified } = identityRequests.get(code)!
    expect(form.get('grant_type')).toBe('authorization_code')
    expect(form.get('redirect_uri')).toBe(authorization.searchParams.get('redirect_uri'))
    expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url'))
      .toBe(authorization.searchParams.get('code_challenge'))
    const idToken = await new SignJWT({ nonce, name: 'Example User', email: 'user@example.test', email_verified: emailVerified })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(issuer).setAudience(form.get('client_id')!).setSubject(subject)
      .setIssuedAt().setExpirationTime('1h').sign(privateKey)

    return Response.json({
      id_token: idToken, scope,
      ...(scope.includes('chatgpt.tokens.use.direct') ? {
        access_token: `${credentialsMarker}-first`, refresh_token: `${credentialsMarker}-refresh`,
        token_type: 'Bearer', expires_in: expiresIn,
      } : {}),
    })
  }

  function open(attemptTimeout?: number) {
    const auth = createChatGptAuth(directory, { fetch: mockFetch, now: () => clock, attemptTimeout })
    cleanup.push(auth.dispose)
    return auth
  }

  const auth = open()
  async function receive(
    attempt: Awaited<ReturnType<typeof auth.start>>,
    code: string,
    clientId?: string,
    overrides: Partial<{ subject: string; scope: string; nonce: string; expiresIn: number; emailVerified: boolean }> = {},
  ) {
    const authorization = new URL(attempt.authorizationUrl)
    const callback = new URL(authorization.searchParams.get('redirect_uri')!)
    const state = authorization.searchParams.get('state')!
    callback.search = new URLSearchParams({ code, state, ...(clientId ? { client_id: clientId } : {}) }).toString()
    identityRequests.set(code, {
      authorization, subject: 'same-user', scope: planScope,
      nonce: authorization.searchParams.get('nonce')!, expiresIn: 3600, emailVerified: true, ...overrides,
    })
    const response = await fetch(callback)
    expect(response.status).toBe(200)
    expect(await response.text()).not.toContain(code)
    for (let poll = 0; poll < 300; poll++) {
      const status = auth.status(attempt.attemptId)
      if (status.state !== 'pending') return status
      await delay(10)
    }
    throw new Error('ChatGPT sign-in did not finish')
  }

  return {
    auth, open, receive, refreshes, revocations, directory,
    get tokenCalls() { return tokenCalls },
    tick(milliseconds: number) { clock += milliseconds },
    pauseRefresh() {
      const gate = Promise.withResolvers<void>()
      refreshGate = gate.promise
      cleanup.push(gate.resolve)
      return gate.resolve
    },
  }
}

test('restores and reconnects isolated ChatGPT registrations by stable ID', async () => {
  const { auth, receive, open, revocations, directory } = await fixture()
  const signIn = await auth.start()
  const authorization = new URL(signIn.authorizationUrl)
  const callback = new URL(authorization.searchParams.get('redirect_uri')!)
  expect(authorization.origin).toBe(issuer)
  expect(authorization.searchParams.get('agent_name_hint')).toBe('Foina')
  expect(authorization.searchParams.get('client_id')).toBe('dynamic_agent_client')
  expect(authorization.searchParams.get('ext_agent_host_id')).toMatch(/^urn:uuid:/)
  expect(callback.hostname).toBe('127.0.0.1')

  callback.searchParams.set('state', 'é'.repeat(authorization.searchParams.get('state')!.length))
  callback.searchParams.set('error', 'access_denied')
  expect((await fetch(callback)).status).toBe(400)
  expect(auth.status(signIn.attemptId)).toEqual({ state: 'pending' })

  const first = await receive(signIn, 'first-code', 'oaiapp_workspace_one')
  const second = await receive(await auth.start(), 'second-code', 'oaiapp_workspace_two', { emailVerified: false })
  expect(first.state).toBe('connected')
  expect(second.state).toBe('connected')
  if (first.state !== 'connected' || second.state !== 'connected') throw new Error('Expected two connections')
  expect(first.accountId).not.toBe(second.accountId)
  const accounts = await open().listAccounts()
  expect(accounts.map(({ id }) => id)).toEqual([first.accountId, second.accountId])
  expect(accounts[0].name).not.toBe(accounts[1].name)
  expect(JSON.stringify(accounts)).not.toContain(credentialsMarker)
  expect(await auth.listModels(first.accountId)).toEqual([{ id: 'listed', name: 'Listed Model' }])
  const modelConfiguration = await createModelService(directory, { auth }).configuration()
  expect(modelConfiguration.connections[0]).toMatchObject({ id: first.accountId, email: 'user@example.test', accountId: 'same-user' })
  expect(modelConfiguration.connections[1]).toMatchObject({ id: second.accountId, label: accounts[1].name, accountId: 'same-user' })
  expect(modelConfiguration.connections[1]).not.toHaveProperty('email')
  expect(JSON.stringify(modelConfiguration)).not.toContain(credentialsMarker)

  const wrongAccount = await receive(await auth.start(first.accountId), 'wrong-account', undefined, { subject: 'different-user' })
  expect(wrongAccount).toEqual({ state: 'failed', error: 'invalid-response' })
  expect(await auth.resolveAccess(first.accountId)).toBe(`${credentialsMarker}-first`)

  expect(await auth.disconnect(first.accountId)).toEqual({ revoked: true })
  expect(revocations).toEqual([`${credentialsMarker}-refresh`])
  expect((await auth.listAccounts()).map(({ state }) => state)).toEqual(['signed-out', 'connected'])
  const signInAgain = await auth.start(first.accountId)
  const returning = new URL(signInAgain.authorizationUrl)
  expect(returning.searchParams.get('client_id')).toBe('oaiapp_workspace_one')
  expect(returning.searchParams.get('ext_agent_host_id')).toBe(authorization.searchParams.get('ext_agent_host_id'))
  expect(returning.searchParams.has('agent_name_hint')).toBe(false)
  expect(await receive(signInAgain, 'third-code')).toEqual(first)
  const storeText = await readFile(join(directory, 'chatgpt-auth.json'), 'utf8')
  expect(storeText).toContain(credentialsMarker)
})

test('rotates a refresh token once for simultaneous requests and persists its replacement', async () => {
  const { auth, receive, open, refreshes, revocations, tick } = await fixture()
  const login = await receive(await auth.start(), 'refresh-code', 'oaiapp_refresh', { expiresIn: 10 })
  if (login.state !== 'connected') throw new Error('Expected refresh fixture to connect')
  const { accountId } = login
  tick(20_000)
  expect(await Promise.all([auth.resolveAccess(accountId), auth.resolveAccess(accountId)])).toEqual([
    `${credentialsMarker}-renewed`, `${credentialsMarker}-renewed`,
  ])
  expect(refreshes).toEqual([`${credentialsMarker}-refresh`])
  const reopened = open()
  expect(await reopened.resolveAccess(accountId)).toBe(`${credentialsMarker}-renewed`)
  await reopened.disconnect(accountId)
  expect(revocations).toEqual([`${credentialsMarker}-replacement`])
  await expect(open().resolveAccess(accountId)).rejects.toMatchObject({ code: 'not-connected' })
})

test('sign-out waits for token rotation and denies the pending new access', async () => {
  const { auth, receive, refreshes, revocations, tick, pauseRefresh } = await fixture()
  const login = await receive(await auth.start(), 'sign-out-code', 'oaiapp_sign_out', { expiresIn: 10 })
  if (login.state !== 'connected') throw new Error('Expected sign-out fixture to connect')
  tick(20_000)
  const resume = pauseRefresh()
  const access = auth.resolveAccess(login.accountId).catch((error: unknown) => error)
  for (let poll = 0; poll < 300 && !refreshes.length; poll++) await delay(10)
  expect(refreshes).toEqual([`${credentialsMarker}-refresh`])
  const signOut = auth.disconnect(login.accountId)
  resume()
  expect(await access).toMatchObject({ code: 'not-connected' })
  expect(await signOut).toEqual({ revoked: true })
  expect(revocations).toEqual([`${credentialsMarker}-replacement`])
})

test('rejects invalid identity, handles declined sharing, and accepts cancellation', async () => {
  const current = await fixture()
  const { auth, receive } = current
  const badNonce = await receive(await auth.start(), 'invalid-code', 'oaiapp_invalid', { nonce: 'bad-nonce' })
  expect(badNonce).toEqual({ state: 'failed', error: 'invalid-response' })
  expect(await auth.listAccounts()).toEqual([])

  const declined = await receive(await auth.start(), 'declined-code', 'oaiapp_declined', { scope: 'openid profile email' })
  expect(declined).toEqual({ state: 'declined' })
  const [registration] = await auth.listAccounts()
  expect(registration.state).toBe('signed-out')
  await expect(auth.resolveAccess(registration.id)).rejects.toMatchObject({ code: 'not-connected' })

  const pending = await auth.start(registration.id)
  expect(auth.cancel(pending.attemptId)).toEqual({ state: 'canceled' })
  expect(auth.status(pending.attemptId)).toEqual({ state: 'canceled' })
  expect(current.tokenCalls).toBe(2)
})

test('reports expired attempts after the browser deadline or a Runtime restart', async () => {
  const { open } = await fixture()
  const auth = open(250)
  const pending = await auth.start()
  expect(auth.status(pending.attemptId)).toEqual({ state: 'pending' })
  expect(open().status(pending.attemptId)).toEqual({ state: 'failed', error: 'authorization-expired' })
  await delay(300)
  expect(auth.status(pending.attemptId)).toEqual({ state: 'failed', error: 'authorization-expired' })
})
