// Cloud environments: a named link to a ThinkIac page, opened in its
// own in-app window, with the header — like the fixed Cloud, never in
// the system browser. The link is validated so it cannot be any arbitrary
// page: a thinkiac.cloud host is trusted as-is, any other host must
// prove it serves a ThinkIac page (title or metadata naming ThinkIac).
// The fetch itself lives in the main process; these helpers are pure so
// they are unit-testable.

export const DEFAULT_CLOUD_URL = 'https://thinkiac.cloud/view/auth'

export function isThinkiacCloudHost(hostname) {
  const host = String(hostname || '').toLowerCase()
  return host === 'thinkiac.cloud' || host.endsWith('.thinkiac.cloud')
}

export function validateCloudEnvironmentUrl(raw) {
  let url
  try {
    url = new URL(String(raw || '').trim())
  } catch {
    return { valid: false, reason: 'Enter a valid link (https://…).' }
  }
  if (url.protocol !== 'https:') return { valid: false, reason: 'The link must use https.' }
  if (url.username || url.password) return { valid: false, reason: 'The link must not contain credentials.' }
  return { valid: true, url: url.href, trustedHost: isThinkiacCloudHost(url.hostname) }
}

// A fetched page counts as ThinkIac when its <title> names ThinkIac, or
// when its metadata does. The check reads at most the first 200 KB, so a
// huge page cannot stall validation.
export function hasThinkiacMarker(html) {
  const text = String(html || '')
  const title = /<title[^>]*>([\s\S]{0,500}?)<\/title>/i.exec(text)
  if (title && /thinkiac/i.test(title[1])) return true
  const head = text.slice(0, 200_000)
  return /<meta[^>]+content="[^"]*thinkiac[^"]*"/i.test(head)
}
