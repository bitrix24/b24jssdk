import { afterEach, describe, expect, it, vi } from 'vitest'
import { verifyInstallEvent } from '../../../packages/jssdk/src/oauth'

const auth = {
  access_token: 'install-access', member_id: 'member-one', domain: 'portal.bitrix24.com',
  client_endpoint: 'https://portal.bitrix24.com/rest/', server_endpoint: 'https://oauth.bitrix.info/rest/'
}
const install = { member_id: auth.member_id, client_endpoint: auth.client_endpoint }
const clientId = 'local.example'
const result = { client_id: clientId, install }
const answers = (info: unknown, profile: unknown = { result: { ID: '1', ADMIN: true } }) =>
  vi.fn(async (url: string) => Response.json(url.endsWith('/app.info') ? info : profile))

afterEach(() => vi.unstubAllGlobals())

describe('verifyInstallEvent', () => {
  it.each(['oauth.bitrix.info', 'oauth.bitrix24.tech'])('checks application and portal with %s', async (issuer) => {
    const request = answers({ result })
    vi.stubGlobal('fetch', request)
    await verifyInstallEvent({ ...auth, server_endpoint: 'https://' + issuer }, clientId)
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      'https://' + issuer + '/rest/app.info',
      'https://portal.bitrix24.com/rest/profile'
    ])
    for (const [, init] of request.mock.calls as unknown as [string, RequestInit & { body: URLSearchParams }][]) {
      expect(init.method).toBe('POST')
      expect(init.redirect).toBe('error')
      expect([...init.body]).toEqual([['auth', auth.access_token]])
    }
  })

  it('accepts a numeric member_id and an installation reported by domain only', async () => {
    vi.stubGlobal('fetch', answers({ result: { ...result, install: { member_id: 42, domain: auth.domain } } }))
    await verifyInstallEvent({ ...auth, member_id: '42' }, clientId)
  })

  it.each([
    { result: { ID: '7', ADMIN: false } },
    { result: { ID: '7' } },
    { error: 'insufficient_scope' }
  ])('rejects a token of a user who is not a portal administrator', async (profile) => {
    vi.stubGlobal('fetch', answers({ result }, profile))
    await expect(verifyInstallEvent(auth, clientId)).rejects.toMatchObject({ code: 'JSSDK_OAUTH_INSTALL_NOT_VERIFIED' })
  })

  it.each([
    { ...result, client_id: 'other' },
    { ...result, install: { ...install, member_id: 'other' } },
    { ...result, install: { ...install, domain: 'other.bitrix24.com' } },
    { ...result, install: { ...install, client_endpoint: 'https://other.bitrix24.com/rest/' } },
    { ...result, install: {} }
  ])('rejects a response for a different or incomplete installation', async (answer) => {
    const request = answers({ result: answer })
    vi.stubGlobal('fetch', request)
    await expect(verifyInstallEvent(auth, clientId)).rejects.toMatchObject({ code: 'JSSDK_OAUTH_INSTALL_NOT_VERIFIED' })
    expect(request).toHaveBeenCalledOnce()
  })

  it.each([new Response(null, { status: 401 }), new Response('invalid JSON'), Response.json({ error: 'expired_token' })])(
    'fails closed on an unsuccessful app.info response', async (response) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
      await expect(verifyInstallEvent(auth, clientId)).rejects.toMatchObject({ code: 'JSSDK_OAUTH_INSTALL_NOT_VERIFIED' })
    }
  )

  it('does not contact an unapproved issuer or mismatched portal', async () => {
    const request = vi.fn()
    vi.stubGlobal('fetch', request)
    await expect(verifyInstallEvent({ ...auth, server_endpoint: 'https://other.example.org' }, clientId)).rejects.toThrow()
    await expect(verifyInstallEvent({ ...auth, domain: 'other.bitrix24.com' }, clientId)).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })

  it('requires a dedicated portal and issuer to verify privately issued tokens', async () => {
    const request = answers({ result })
    vi.stubGlobal('fetch', request)
    const event = { ...auth, server_endpoint: 'https://private.example.org' }
    const options = { allowedOAuthHosts: ['private.example.org'] }
    await expect(verifyInstallEvent(event, clientId, options)).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
    await verifyInstallEvent(event, clientId, { ...options, allowedPortalHosts: [auth.domain] })
    expect(request.mock.calls[0]?.[0]).toBe('https://private.example.org/rest/app.info')
  })
})
