import { SdkError } from '../core/sdk-error'
import type { HandlerAuthParams } from '../types/handler'
import type { B24OAuthEndpointOptions } from '../types/auth'
import { CLOUD_OAUTH_HOSTS, validatedEndpoints } from './endpoints'

type InstallAuth = Pick<HandlerAuthParams, 'access_token' | 'member_id' | 'domain' | 'client_endpoint' | 'server_endpoint'>

const VERIFY_REQUEST_TIMEOUT = 10_000

async function postWithToken(url: string, token: string) {
  const response = await fetch(url, {
    method: 'POST',
    body: new URLSearchParams({ auth: token }),
    redirect: 'error',
    signal: AbortSignal.timeout(VERIFY_REQUEST_TIMEOUT)
  })
  if (!response.ok) throw new Error('Unexpected status')
  return response.json()
}

/** Verify the install access token, portal identity and administrator rights before persisting the event. */
export async function verifyInstallEvent(auth: InstallAuth, clientId: string, options: B24OAuthEndpointOptions = {}): Promise<void> {
  const rejected = () => new SdkError({
    code: 'JSSDK_OAUTH_INSTALL_NOT_VERIFIED', description: 'Could not verify the installation with the authorization server', status: 0
  })
  if (!clientId || !auth || typeof auth.access_token !== 'string' || !auth.access_token
    || typeof auth.member_id !== 'string' || !auth.member_id) throw rejected()
  const { portal, issuer } = validatedEndpoints(auth.domain, auth.client_endpoint, auth.server_endpoint, options)
  // A private issuer may verify installations only in a deployment pinned to
  // one portal and one issuer, with that application's own credentials and store.
  const cloud = CLOUD_OAUTH_HOSTS.includes(issuer)
  if (!cloud && (options.allowedOAuthHosts?.length !== 1 || options.allowedPortalHosts?.length !== 1)) throw rejected()
  try {
    const { result, error } = await postWithToken('https://' + issuer + '/rest/app.info', auth.access_token)
    const install = result?.install
    const memberId = install?.member_id
    if (error || result?.client_id !== clientId || (typeof memberId !== 'string' && typeof memberId !== 'number')
      || String(memberId) !== auth.member_id) throw rejected()
    const installHost = typeof install.domain === 'string' && install.domain ? install.domain : undefined
    const installEndpoint = typeof install.client_endpoint === 'string'
      ? install.client_endpoint
      : installHost && 'https://' + installHost + '/rest/'
    if (!installEndpoint) throw rejected()
    const confirmed = validatedEndpoints(installHost ?? portal, installEndpoint, auth.server_endpoint, options)
    if (confirmed.portal !== portal) throw rejected()
    const profile = await postWithToken('https://' + portal + '/rest/profile', auth.access_token)
    if (profile?.error || profile?.result?.ADMIN !== true) throw rejected()
  } catch {
    // Transport errors may contain the request configuration or response.
    throw rejected()
  }
}
