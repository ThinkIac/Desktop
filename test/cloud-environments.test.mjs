import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_CLOUD_URL,
  hasThinkiacMarker,
  isThinkiacCloudHost,
  validateCloudEnvironmentUrl,
} from '../electron/cloud-environments.mjs'

test('the default cloud link is the ThinkIac auth view', () => {
  assert.equal(DEFAULT_CLOUD_URL, 'https://thinkiac.cloud/view/auth')
})

test('isThinkiacCloudHost trusts thinkiac.cloud and its subdomains only', () => {
  assert.equal(isThinkiacCloudHost('thinkiac.cloud'), true)
  assert.equal(isThinkiacCloudHost('app.thinkiac.cloud'), true)
  assert.equal(isThinkiacCloudHost('ThinkIac.Cloud'), true)
  assert.equal(isThinkiacCloudHost('thinkiac.cloud.evil.com'), false)
  assert.equal(isThinkiacCloudHost('notthinkiac.cloud'), false)
  assert.equal(isThinkiacCloudHost('example.com'), false)
  assert.equal(isThinkiacCloudHost(''), false)
})

test('validateCloudEnvironmentUrl requires https and no credentials', () => {
  const ok = validateCloudEnvironmentUrl('https://thinkiac.cloud/view/auth')
  assert.equal(ok.valid, true)
  assert.equal(ok.url, 'https://thinkiac.cloud/view/auth')
  assert.equal(ok.trustedHost, true)
  const otherHost = validateCloudEnvironmentUrl('https://example.com/thinkiac')
  assert.equal(otherHost.valid, true)
  assert.equal(otherHost.trustedHost, false)
  assert.equal(validateCloudEnvironmentUrl('http://thinkiac.cloud/view/auth').valid, false)
  assert.equal(validateCloudEnvironmentUrl('https://user:pass@thinkiac.cloud/').valid, false)
  assert.equal(validateCloudEnvironmentUrl('not a link').valid, false)
  assert.equal(validateCloudEnvironmentUrl('').valid, false)
})

test('hasThinkiacMarker accepts a ThinkIac title or metadata, nothing else', () => {
  assert.equal(hasThinkiacMarker('<html><head><title>ThinkIac — Cloud</title></head></html>'), true)
  assert.equal(hasThinkiacMarker('<html><head><title>Login — thinkiac</title></head></html>'), true)
  assert.equal(hasThinkiacMarker('<html><head><meta name="description" content="ThinkIac agents"></head></html>'), true)
  assert.equal(hasThinkiacMarker('<html><head><title>Some random page</title></head><body>hello</body></html>'), false)
  assert.equal(hasThinkiacMarker(''), false)
})
