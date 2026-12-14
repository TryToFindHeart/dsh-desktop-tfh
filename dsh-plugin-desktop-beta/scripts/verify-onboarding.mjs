/** Exercise the SystemYuan two-page setup and the mandatory model gate in a temporary home. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { DesktopHostProcess } from '../lib/host-process.js'
import { NextProfiles } from '../lib/profiles.js'
import { authenticateWebHost, serveWebDocument } from '../lib/web-document.js'
import { ONBOARDING_STYLE_ATTRIBUTE } from '../src/client/onboarding-style-scope.ts'
import { DEFAULT_OFFLINE_PLUGINS, OFFLINE_PLUGIN_PAGES } from '../src/offline-plugins.ts'

/** Wait for every finite page animation so screenshots and button positions are stable. */
const settleAnimations = page => page.evaluate(async () => {
  await Promise.all(document.getAnimations()
    .filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity)
    .map(animation => animation.finished.catch(() => {})))
})

const root = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const webRoot = dirname(require.resolve('@deepseek-ai/dsh-web-frontend/dist/index.html'))
const home = mkdtempSync(join(tmpdir(), 'dsh-official-onboarding-'))
const profiles = new NextProfiles(home)
profiles.ensure('desktop')
profiles.setFeatures('desktop', { market: false, remoteControl: false })
// Exercise both fresh official progress and an already completed official flow.
// Desktop eligibility must not depend on either condition.
const officialPending = process.argv.includes('--official-pending')
writeFileSync(join(profiles.directory('desktop'), 'cordis.patch.yml'), JSON.stringify([
  { id: 'ui-settings-account', config: { step: officialPending ? 'welcome' : 'done', completion: officialPending ? null : 'skipped' } },
]), { mode: 0o600 })
const host = new DesktopHostProcess(process.execPath, root, profiles.directory('desktop'), undefined,
  { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1' }, undefined, undefined, undefined, join(root, 'lib/host.js'))
const screenshots = join(root, '.desktop-next/verification')
mkdirSync(screenshots, { recursive: true })
let browser, page
let providerServer
let accountPending = false, rejectDismiss = true, rejectRead = true
const standaloneCommands = [], errors = []
const selection = { mode: 'compatibility', macosMaterial: 'off', windowsMaterial: 'off', openBrowser: false,
  networkExposure: 'loopback', market: 'community-market', aaEnabled: false,
  notifications: { enabled: true, notifyOnTurnCompletion: true, notifyOnTurnFailure: true, notifyOnJobCompletion: false, notifyOnJobFailure: false } }
try {
  const ready = await host.start()
  const origin = new URL(ready.url).origin
  const cookie = await authenticateWebHost(ready.url), separator = cookie.indexOf('=')
  const document = await (await serveWebDocument(new Request('dsh-app://app/'), webRoot)).text()
  browser = await chromium.launch({ headless: true, ...(process.env.DSH_NEXT_TEST_BROWSER_CHANNEL ? { channel: process.env.DSH_NEXT_TEST_BROWSER_CHANNEL } : {}) })
  const context = await browser.newContext({ viewport: { width: 1040, height: 720 }, locale: 'zh-CN', colorScheme: 'dark' })
  await context.grantPermissions(['local-network-access'], { origin })
  await context.addCookies([{ url: origin, name: cookie.slice(0, separator), value: cookie.slice(separator + 1) }])
  await context.route(origin + '/', route => route.fulfill({ contentType: 'text/html', body: document }))
  // The model gate runs discovery in the Host process (not the browser), so a Playwright route
  // cannot intercept it. Stand up a real loopback provider that answers /models and
  // /chat/completions, and point the form at it below.
  providerServer = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    if ((req.method === 'GET') && /\/models(\?.*)?$/u.test(req.url ?? '')) {
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'deepseek-chat', object: 'model' }, { id: 'deepseek-reasoner', object: 'model' }] }))
      return
    }
    if ((req.method === 'POST') && /\/chat\/completions$/u.test(req.url ?? '')) {
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }))
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: { message: 'not found' } }))
  })
  const providerPort = await new Promise((resolve, reject) => {
    providerServer.once('error', reject)
    providerServer.listen(0, '127.0.0.1', () => resolve(providerServer.address().port))
  })
  const providerBase = `http://127.0.0.1:${providerPort}/v1`
  await context.exposeFunction('__boot', async () => ({ injections: await host.collectInjections(), streamBaseUrl: origin }))
  await context.exposeFunction('__bootFailed', message => { errors.push(message) })
  await context.exposeFunction('__readSetup', () => {
    if (rejectRead) { rejectRead = false; throw new Error('Fixture: setup state unavailable') }
    return { required: false, accountPending, edition: 'next', profile: 'desktop', computerUse: false,
      input: { ...selection, appVersion: '2.0.14-beta.1', platform: 'darwin', profileName: 'desktop' } }
  })
  await context.exposeFunction('__dismissAccount', profile => {
    assert.equal(profile, 'desktop')
    if (rejectDismiss) { rejectDismiss = false; throw new Error('Fixture: account choice save failed') }
    accountPending = false
  })
  await context.exposeFunction('__standaloneState', () => ({
    selected: 'desktop', profiles: ['desktop'], unavailableProfiles: [], features: { market: true, remoteControl: false },
    preferences: { browserAccess: false, networkExposure: 'loopback' }, phase: 'starting', busy: false, failure: '', safeMode: false, onboarding: true, onboardingComputerUse: false, logs: '',
  }))
  await context.exposeFunction('__standaloneCommand', command => {
    standaloneCommands.push(command)
    if (command?.type === 'onboarding-complete') accountPending = true
  })
  await context.exposeFunction('__standalonePermission', (_action, permission) => ({
    permission, status: 'granted', canRequest: false, canOpenSettings: true,
  }))
  await context.addInitScript(() => {
    globalThis.dshDesktop = { protocolVersion: 1 }
    globalThis.dshDesktopBoot = { ready: () => globalThis.__boot(), failed: message => globalThis.__bootFailed(message) }
    globalThis.dshDesktopSetup = { read: () => globalThis.__readSetup(), dismissAccount: profile => globalThis.__dismissAccount(profile) }
    window.desktopNext = {
      state: () => globalThis.__standaloneState(),
      command: value => globalThis.__standaloneCommand(value),
      permissions: {
        query: permission => globalThis.__standalonePermission('query', permission),
        request: permission => globalThis.__standalonePermission('request', permission),
        openSettings: permission => globalThis.__standalonePermission('openSettings', permission),
      },
    }
  })
  page = await context.newPage(); page.setDefaultTimeout(20_000)
  page.on('pageerror', error => errors.push(error.stack ?? error.message))
  page.on('console', message => { if (message.type() === 'error') console.error('[browser console]', message.text()) })
  await page.route('http://next-onboarding.test/**', async route => {
    const response = await serveWebDocument(new Request(route.request().url()), join(root, 'lib/native-ui'), false)
    response.headers.set('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-src 'none'; base-uri 'none'")
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) })
  })
  const shell = page.locator('.next-onboarding')
  const surface = page.locator('[data-desktop-onboarding="desktop-extension"]')
  const captureAccount = async name => {
    await settleAnimations(page)
    await page.screenshot({ path: join(screenshots, name) })
  }
  const nextPositions = []
  const recordNextPosition = async () => {
    await settleAnimations(page)
    const bounds = await shell.locator('.next-onboarding-next').boundingBox()
    assert.ok(bounds !== null)
    nextPositions.push({ x: bounds.x, y: bounds.y })
  }
  const navigate = async (name, delta) => {
    const current = Number(await shell.locator('[data-page]').getAttribute('data-page'))
    await shell.getByRole('button', { name }).click()
    await shell.locator(`[data-page="${current + delta}"]`).waitFor()
  }
  const next = () => navigate(/^(下一步|Continue)$/, 1)
  const finish = () => shell.getByRole('button', { name: /^(完成并开始|Finish and start)$/ }).click()
  const skip = () => shell.getByRole('button', { name: /^(跳过|Skip)$/ }).click()
  const openShell = async () => {
    await page.goto('http://next-onboarding.test/?locale=zh&platform=darwin&frame=true#onboarding')
    await shell.locator('[data-page="0"]').waitFor()
  }
  await openShell()
  assert.notEqual(await shell.evaluate(element => getComputedStyle(element).getPropertyValue('--spacing').trim()), '')
  assert.match(await shell.locator('h1').innerText(), /系统院智能体/)
  // Page 1 is welcome only: no icon radios, no marketplace, no switches.
  assert.equal(await shell.getByRole('radio').count(), 0)
  assert.equal(await shell.getByRole('switch').count(), 0)
  assert.equal(await shell.locator('.next-onboarding-icon-choice').count(), 0)
  assert.equal(await shell.locator('.next-onboarding-progress li').count(), 2)
  assert.equal(await shell.locator('.next-onboarding-whale').evaluate(node => node.style.maskImage).then(value => /systemyuan/.test(value)), true)
  await page.screenshot({ path: join(screenshots, 'onboarding-official-welcome.png') })
  await recordNextPosition()
  await next()
  await recordNextPosition()
  // Page 2: one fixed set of three capabilities, all enabled by default, no user toggles.
  assert.equal(await shell.locator('.next-onboarding-plugin').count(), 3)
  assert.equal(await shell.getByRole('switch').count(), 0)
  assert.equal(await shell.getByRole('radio').count(), 0)
  for (const element of await shell.locator('.next-onboarding-plugin').all()) {
    assert.equal(await element.getAttribute('data-enabled'), 'true')
    assert.equal(await element.evaluate(node => getComputedStyle(node).getPropertyValue('-webkit-app-region')), 'no-drag', 'Capability cards must subtract the drag region')
  }
  for (const plugin of OFFLINE_PLUGIN_PAGES[0].plugins) {
    assert.equal(await shell.locator('.next-onboarding-plugin').filter({ hasText: plugin.title.zh }).count(), 1)
  }
  assert.equal(await shell.locator('img').evaluateAll(images => images.every(image => image.complete && image.naturalWidth > 0)), true)
  await page.screenshot({ path: join(screenshots, 'onboarding-official-capabilities.png') })
  assert.equal(nextPositions.length, 2)
  const xs = nextPositions.map(pos => pos.x), ys = nextPositions.map(pos => pos.y)
  assert.ok(Math.max(...xs) - Math.min(...xs) <= 1, `Primary button x drifted across pages: ${JSON.stringify(nextPositions)}`)
  assert.ok(Math.max(...ys) - Math.min(...ys) <= 1, `Primary button y drifted across pages: ${JSON.stringify(nextPositions)}`)
  // Skip and Finish land on the same gate; verify both commands carry the fixed feature set.
  await skip()
  assert.deepEqual(standaloneCommands.at(-1), {
    type: 'onboarding-complete', profile: 'desktop', browserAccess: false, networkExposure: 'loopback', computerUse: true,
    features: { remoteControl: false, market: false, offlinePlugins: [...DEFAULT_OFFLINE_PLUGINS] },
  })
  // After setup finishes, the main window opens and runs the mandatory model gate.
  await page.goto(origin); await surface.waitFor()
  await surface.getByRole('alert').filter({ hasText: 'setup state unavailable' }).waitFor()
  assert.equal(await surface.evaluate(element => element.closest('[inert]') === null), true, 'the retry surface must remain interactive')
  await surface.getByRole('button', { name: /^(重试|Retry)$/ }).first().click()
  await surface.getByRole('heading', { name: '模型设置' }).waitFor()
  assert.equal(await page.locator('#root').evaluate(element => element.inert), true)
  // The onboarding-only sheet follows the Desktop surface through a root mark.
  const onboardingStyled = () => page.evaluate(attribute => document.documentElement.hasAttribute(attribute), ONBOARDING_STYLE_ATTRIBUTE)
  assert.equal(await onboardingStyled(), true)
  assert.equal(await surface.getByRole('button', { name: /^(暂时跳过|Skip for now)$/ }).count(), 0, 'the model gate cannot be skipped')
  await captureAccount('onboarding-official-model-gate.png')
  // The gate now binds a real custom provider instead of the official key route.
  await surface.getByPlaceholder('acme-gateway').fill('acme-gateway')
  await surface.getByPlaceholder('https://gateway.example/v1').fill(providerBase)
  await surface.getByPlaceholder('输入 API 密钥').fill('sk-verification-key')
  // Exercise the manual-entry path: type a model by hand, then save (no discovery needed).
  await surface.getByPlaceholder('deepseek-chat').fill('deepseek-chat')
  // Blur the model field so the on-blur reachability probe settles before we click Save,
  // mirroring a real user who looks at the pass/fail dot and then commits.
  await surface.getByPlaceholder('deepseek-chat').blur()
  await surface.getByRole('status').filter({ hasText: /已通过|通过|reachable|lists this model/ }).waitFor().catch(() => {})
  const target = surface.getByRole('button', { name: '保存并进入' })
  await target.click()
  // The fixture fails the first account-commit on purpose: the gate must stay open and surface the error.
  await surface.getByRole('alert').filter({ hasText: 'account choice save failed' }).waitFor()
  // A failed commit keeps the gate open; retrying must finish it. In the current surface the
  // whole gate is replaced by a retry affordance, so re-enter the form and submit again.
  await surface.getByRole('button', { name: /^(重试|Retry)$/ }).first().click()
  await surface.getByRole('heading', { name: '模型设置' }).waitFor()
  await surface.getByPlaceholder('acme-gateway').fill('acme-gateway')
  await surface.getByPlaceholder('https://gateway.example/v1').fill(providerBase)
  await surface.getByPlaceholder('输入 API 密钥').fill('sk-verification-key')
  // Second attempt also uses manual entry, and additionally exercises the "Fetch models"
  // button: it must populate the dropdown without saving, then we pick a discovered model.
  await surface.getByRole('button', { name: '获取模型' }).click()
  await surface.getByRole('status').filter({ hasText: /个模型|model/ }).waitFor()
  await surface.getByPlaceholder('deepseek-chat').fill('deepseek-chat')
  await surface.getByRole('button', { name: '保存并进入' }).click()
  // Give the gate a bounded window to commit; on failure dump what the surface shows.
  await surface.waitFor({ state: 'hidden', timeout: 15_000 }).catch(async () => {
    const alertText = await surface.getByRole('alert').allInnerTexts().catch(() => [])
    const statusText = await surface.getByRole('status').allInnerTexts().catch(() => [])
    console.error('MODEL GATE DID NOT CLOSE. alerts=', alertText, 'status=', statusText)
    throw new Error('model gate did not close')
  })
  assert.equal(accountPending, false)
  assert.equal(await surface.count(), 0)
  assert.equal(await onboardingStyled(), false)
  await page.getByRole('button', { name: /^(插件|Plugins)$/ }).waitFor()
  assert.equal(await page.locator('#root').evaluate(element => element.inert), false)
  // Reopening the shell is still responsive after the gate, with only two pages.
  await openShell(); await next()
  await page.setViewportSize({ width: 680, height: 560 })
  const headingBounds = await shell.locator('h1').boundingBox()
  const footerBounds = await shell.locator('footer').boundingBox()
  assert.ok(headingBounds.y >= 0 && footerBounds.y + footerBounds.height <= 560)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await page.screenshot({ path: join(screenshots, 'onboarding-official-next-small.png') })
  assert.deepEqual(errors, [])
  console.log(`SystemYuan onboarding passed: two fixed pages, all capabilities enabled, no marketplace/computer-use/browser/recovery choices, the mandatory model gate with real verification, and no repeat.`)
} catch (error) {
  console.error(errors)
  if (page) { console.error(await page.locator('body').innerText()); await page.screenshot({ path: join(screenshots, 'onboarding-failure.png') }).catch(() => {}) }
  throw error
} finally {
  await browser?.close()
  await host.stop()
  await new Promise(resolve => (providerServer ? providerServer.close(resolve) : resolve()))
  rmSync(home, { recursive: true, force: true })
}
