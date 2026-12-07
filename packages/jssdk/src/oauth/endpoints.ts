import type { B24OAuthEndpointOptions } from '../types/auth'
import { SdkError } from '../core/sdk-error'

export const CLOUD_OAUTH_HOSTS: readonly string[] = ['oauth.bitrix.info', 'oauth.bitrix24.tech']
const CLOUD_PORTAL_ZONES = [
  'com', 'ru', 'by', 'kz', 'ua', 'de', 'eu', 'pl', 'es', 'fr', 'it', 'com.br', 'in', 'vn', 'jp', 'tr',
  'cn', 'co', 'com.tr', 'id', 'mx', 'uk'
]

function invalidEndpoint(): never {
  throw new SdkError({ code: 'JSSDK_OAUTH_INVALID_ENDPOINT', description: 'Unexpected OAuth or portal endpoint', status: 0 })
}

function endpointHost(value: string, allowRoot: boolean): string {
  // Match the wire form first. URL alone normalizes explicit :443, userinfo
  // with an empty username, dot segments and several non-canonical IP forms.
  const match = typeof value === 'string' && /^https:\/\/([a-z0-9.-]+)(\/rest\/*|\/*)$/i.exec(value)
  if (!match || match[0] !== value || (!allowRoot && !match[2]?.startsWith('/rest'))) return invalidEndpoint()
  const host = match[1]!.toLowerCase()
  const labels = host.split('.')
  const validLabels = labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  if (!validLabels || host.length > 253 || labels.length < 2 || !/^[a-z]/.test(labels[labels.length - 1]!)) {
    return invalidEndpoint()
  }
  return host
}

export function validatedEndpoints(
  domain: string, clientEndpoint: string, serverEndpoint: string, options: B24OAuthEndpointOptions, allowIssuerDomain = false
) {
  const portal = endpointHost(clientEndpoint, false)
  const issuer = endpointHost(serverEndpoint, true)
  const portalAllowed = options.allowedPortalHosts === undefined
    ? CLOUD_PORTAL_ZONES.some(zone => portal.endsWith('.bitrix24.' + zone))
    : options.allowedPortalHosts.some(host => host.toLowerCase() === portal)
  const issuers = options.allowedOAuthHosts ?? CLOUD_OAUTH_HOSTS
  // The full OAuth token exchange reports the issuer in domain. Install events report the portal.
  const domainHost = typeof domain === 'string' && domain.replace(/^https?:\/\//i, '').replace(/:(80|443)$/, '').toLowerCase()
  if ((domainHost !== portal && !(allowIssuerDomain && domainHost === issuer))
    || !portalAllowed || !issuers.some(host => host.toLowerCase() === issuer)) return invalidEndpoint()
  return { portal, issuer }
}
