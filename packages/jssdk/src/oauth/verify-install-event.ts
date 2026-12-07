import { SdkError } from '../core/sdk-error'
import type { HandlerAuthParams } from '../types/handler'
import type { B24OAuthEndpointOptions } from '../types/auth'
import { cloudOAuthHosts, validatedEndpoints } from './endpoints'

type InstallAuth = Pick<HandlerAuthParams, 'access_token' | 'member_id' | 'domain' | 'client_endpoint' | 'server_endpoint'>

/** Verify the install access token and portal identity before persisting the event. */
export async function verifyInstallEvent(auth: InstallAuth, clientId: string, options: B24OAuthEndpointOptions = {}): Promise<void> {
  const rejected = () => new SdkError({
    code: 'JSSDK_OAUTH_INSTALL_NOT_VERIFIED', description: 'Could not verify the installation with the authorization server', status: 0
  })
  if (!clientId || !auth || typeof auth.access_token !== 'string' || !auth.access_token
    || typeof auth.member_id !== 'string' || !auth.member_id) throw rejected()
  const { portal, issuer } = validatedEndpoints(auth.domain, auth.client_endpoint, auth.server_endpoint, options)
  // A private issuer may verify installations only in a deployment pinned to
  // one portal and one issuer, with that application's own credentials and store.
  const cloud = cloudOAuthHosts.includes(issuer)
  if (!cloud && (options.allowedOAuthHosts?.length !== 1 || options.allowedPortalHosts?.length !== 1)) throw rejected()
  try {
    const response = await fetch('https://' + issuer + '/rest/app.info', {
      method: 'POST',
      body: new URLSearchParams({ auth: auth.access_token }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    })
    if (!response.ok) throw rejected()
    const { result, error } = await response.json()
    const install = result?.install
    if (error || result?.client_id !== clientId || install?.member_id !== auth.member_id
      || typeof install?.client_endpoint !== 'string') throw rejected()
    const confirmed = validatedEndpoints(install.domain ?? portal, install.client_endpoint, auth.server_endpoint, options)
    if (confirmed.portal !== portal) throw rejected()
  } catch {
    // Transport errors may contain the request configuration or response.
    throw rejected()
  }
}
