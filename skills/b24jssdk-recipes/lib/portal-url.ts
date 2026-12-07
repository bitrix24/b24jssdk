/** Operator-configured host filters for the OAuth installation recipe. */

/**
 * Cloud portal suffixes. A leading dot, so `evil-bitrix24.com` cannot match.
 *
 * **This list is a snapshot and will go stale.** When Bitrix24 opens a region
 * this does not name, installs from it are refused until someone edits this
 * array — and nothing will tell you, because the failure looks like "installs
 * stopped arriving". That is the price of failing closed, taken deliberately:
 * the alternative is accepting an unknown host, which is the hole this exists
 * to shut. An app that knows its own customers should narrow both lists with
 * the environment variables rather than rely on this staying current.
 */
const DEFAULT_ALLOWED_SUFFIXES = [
  '.bitrix24.com',
  '.bitrix24.ru',
  '.bitrix24.by',
  '.bitrix24.kz',
  '.bitrix24.ua',
  '.bitrix24.de',
  '.bitrix24.eu',
  '.bitrix24.pl',
  '.bitrix24.es',
  '.bitrix24.fr',
  '.bitrix24.it',
  '.bitrix24.com.br',
  '.bitrix24.in',
  '.bitrix24.vn',
  '.bitrix24.jp',
  '.bitrix24.tr', '.bitrix24.cn', '.bitrix24.co', '.bitrix24.com.tr', '.bitrix24.id', '.bitrix24.mx', '.bitrix24.uk'
]

/** Cloud OAuth token servers. Not portal hosts — see the header. */
const DEFAULT_ALLOWED_OAUTH_HOSTS = ['oauth.bitrix.info', 'oauth.bitrix24.tech']

/**
 * Hosts an install event may name.
 *
 * `B24_ALLOWED_PORTAL_HOSTS` is a comma-separated list. An entry starting with
 * a dot is a suffix (`.bitrix24.com` matches `acme.bitrix24.com` but not
 * `bitrix24.com` itself and not `evil-bitrix24.com`); anything else is an exact
 * host, which is what a self-hosted deployment wants.
 */
function allowedHosts(variable: string, fallback: string[]): string[] {
  const configured = process.env[variable]
  if (configured === undefined || configured.trim() === '') {
    return fallback
  }

  const entries = configured
    .split(',')
    .map(entry => entry.trim().toLowerCase())
    .filter(entry => entry !== '')

  // A value like `,` is non-empty but parses to nothing, which would refuse
  // every install — an outage that looks like the portal has gone quiet rather
  // than like a typo. Fail loudly at the point of the mistake instead.
  if (entries.length === 0) {
    throw new Error(`${variable} is set but lists no hosts`)
  }

  // `.com` would re-open exactly the hole this file closes: every `*.com` host
  // accepted. A suffix has to name something you control, which means at least
  // two labels after the leading dot.
  for (const entry of entries) {
    if (entry.startsWith('.') && entry.slice(1).split('.').filter(Boolean).length < 2) {
      throw new Error(`${variable} entry "${entry}" is too broad — a suffix must name a domain, not a TLD`)
    }
  }

  return entries
}

/**
 * A syntactically plausible hostname: at least two non-empty labels, each of
 * letters, digits and hyphens.
 *
 * Without the "non-empty label" part, the bare string `.bitrix24.com` passes
 * `endsWith('.bitrix24.com')` and is accepted as a portal. No resolver would
 * answer for it, so it is not a route to an attacker's host — but accepting a
 * value that cannot exist is the kind of gap that becomes one later.
 */
function isPlausibleHost(host: string): boolean {
  const labels = host.split('.')
  return labels.length >= 2 && labels.every(label => /^[a-z0-9-]+$/.test(label))
}

function hostIsAllowed(host: string, allowed: string[]): boolean {
  const lower = host.toLowerCase()
  return allowed.some(entry => (entry.startsWith('.') ? lower.endsWith(entry) : lower === entry))
}

/**
 * The host of a `domain` field, which arrives bare (`acme.bitrix24.com`) rather
 * than as a URL. Returns `null` if it is not a plausible host — an empty
 * string, a URL, something with a slash or a colon in it.
 */
function domainHost(domain: string): string | null {
  if (typeof domain !== 'string') return null
  const lower = domain.toLowerCase()
  return isPlausibleHost(lower) ? lower : null
}

/** One endpoint URL, parsed and shape-checked. Returns `null` if unusable. */
function endpointHost(value: string): string | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }

  // `https:` only — an `http:` endpoint would carry the access token in clear,
  // and anything else (`javascript:`, `file:`) has no business here at all.
  if (url.protocol !== 'https:') {
    return null
  }

  // `https://portal@attacker.example/` parses with host `attacker.example`, so
  // a reader eyeballing the stored value can be fooled even when the check is
  // not. Refuse rather than normalise.
  if (url.username !== '' || url.password !== '') {
    return null
  }

  const host = url.hostname.toLowerCase()
  return isPlausibleHost(host) ? host : null
}

/**
 * Check the portal URLs from an install payload.
 *
 * @returns `null` when they are acceptable, or a reason string naming what
 *   failed. The reason is for the app's own log — do not send it back to the
 *   caller, which would tell a prober which check it tripped.
 */
export function checkPortalUrls(auth: {
  domain: string
  client_endpoint: string
  server_endpoint: string
}): string | null {
  const domain = domainHost(auth.domain)
  if (domain === null) {
    return 'domain is not a plausible host'
  }

  if (!hostIsAllowed(domain, allowedHosts('B24_ALLOWED_PORTAL_HOSTS', DEFAULT_ALLOWED_SUFFIXES))) {
    return 'domain host is not allowed (set B24_ALLOWED_PORTAL_HOSTS for a self-hosted portal)'
  }

  // The portal's own REST endpoint. This one must be the portal, which holds
  // even for a host nobody could have put on a list.
  const clientHost = endpointHost(auth.client_endpoint)
  if (clientHost === null) {
    return 'client_endpoint is not an https URL without credentials'
  }
  if (clientHost !== domain) {
    return 'client_endpoint host does not match domain'
  }

  // The OAuth token server, which on the cloud is shared and is *not* the
  // portal. A dedicated installation must authorize its issuer explicitly.
  const serverHost = endpointHost(auth.server_endpoint)
  if (serverHost === null) {
    return 'server_endpoint is not an https URL without credentials'
  }
  const oauthAllowed = allowedHosts('B24_ALLOWED_OAUTH_HOSTS', DEFAULT_ALLOWED_OAUTH_HOSTS)
  if (!DEFAULT_ALLOWED_OAUTH_HOSTS.includes(serverHost)) {
    const portals = allowedHosts('B24_ALLOWED_PORTAL_HOSTS', DEFAULT_ALLOWED_SUFFIXES)
    if (portals.length !== 1 || portals[0] !== domain || oauthAllowed.length !== 1) {
      return 'a private OAuth server requires one explicitly configured portal and issuer'
    }
  }
  if (!oauthAllowed.includes(serverHost)) {
    return 'server_endpoint is not an allowed OAuth server (set B24_ALLOWED_OAUTH_HOSTS)'
  }

  return null
}

/** Resolve the recipe's configured portal patterns to exact SDK host names. */
export function endpointOptionsFor(domain: string) {
  const hosts = allowedHosts('B24_ALLOWED_PORTAL_HOSTS', DEFAULT_ALLOWED_SUFFIXES)
  return {
    // Preserve exact configured tenants. Only expand suffixes for cloud issuers.
    allowedPortalHosts: hosts.some(host => host.startsWith('.'))
      ? (hostIsAllowed(domain, hosts) ? [domain] : [])
      : hosts,
    allowedOAuthHosts: allowedHosts('B24_ALLOWED_OAUTH_HOSTS', DEFAULT_ALLOWED_OAUTH_HOSTS)
  }
}
