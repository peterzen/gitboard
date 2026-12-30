import { test as base, expect, type Page } from '@playwright/test'
import type { Config } from '../src/server/config.ts'
import { startTestServer, type TestServer, TOKEN } from '../test/server.ts'

const test = base.extend<{ config: Partial<Config>; server: TestServer; problems: string[] }>({
  config: [{}, { option: true }],
  server: async ({ config }, use) => {
    const server = await startTestServer(config)
    await use(server)
    await server.stop()
  },
  /** Every page must load without console errors, including blocked scripts. */
  problems: [
    async ({ page }, use) => {
      const problems: string[] = []
      page.on('pageerror', e => problems.push(String(e)))
      page.on('console', m => {
        if (m.type() === 'error') problems.push(m.text())
      })
      await use(problems)
      expect(problems).toEqual([])
    },
    { auto: true },
  ],
})

const card = (page: Page) => page.locator('[data-repo="o/api"]')
const chip = (page: Page) => page.getByRole('status')
const ready = async (page: Page, url: string) => {
  await page.goto(url)
  await expect(card(page)).toContainText(/\d+ PRs?/)
}

test('a webhook reaches the feed and card without a reload', async ({ page, server }) => {
  await ready(page, server.url)
  server.fake.addIssue('o/api', { number: 9, title: 'Fresh issue' })
  await server.webhook('issues', { issue: { number: 9 } })
  const feed = page.getByRole('region', { name: 'Feed' })
  await expect(feed).toContainText('#9 opened')
  await expect(feed.getByRole('img', { name: 'Open issue' })).toBeVisible()
  await expect(card(page)).toContainText('Fresh issue')
  await expect(chip(page)).toContainText('live')
})

test('shows a long title in full on the detail card', async ({ page, server }) => {
  const title = `${'A long title that needs several lines '.repeat(6)}${'x'.repeat(150)}`
  server.fake.addIssue('o/api', { number: 9, title })
  await page.goto(`${server.url}/#/o/api/issue/9`)
  const heading = page.getByRole('heading', { name: title })
  await expect(heading).toBeVisible()
  expect(await heading.evaluate(h => h.scrollWidth <= h.clientWidth && h.scrollHeight <= h.clientHeight)).toBe(true)
})

test('shows errors from GitHub instead of looking live', async ({ page, server }) => {
  await ready(page, server.url)
  server.fake.failNext('auth', 'Bad credentials')
  await server.webhook('issues', { issue: { number: 9 } })
  await expect(chip(page)).toContainText('disconnected')
})

test('reconnects by itself after the server restarts', async ({ page, server, problems }) => {
  await ready(page, server.url)
  await page.route('**/api/events', route => route.fulfill({ status: 502 }))
  await page.evaluate(() => fetch('/api/repos')) // the page itself stays usable
  await page.reload()
  await expect(chip(page)).toContainText('disconnected')
  await page.unroute('**/api/events')
  await expect(chip(page)).toContainText('live', { timeout: 10_000 })
  problems.length = 0 // the browser logs the simulated 502s
})

test('merge from the modal', async ({ page, server }) => {
  server.fake.addPr('o/api', { number: 412, title: 'Fix auth' })
  await ready(page, server.url)
  await page.getByRole('link', { name: 'Fix auth' }).last().click()
  await expect(page.getByRole('link', { name: 'Review changes ↗' })).toHaveAttribute(
    'href',
    'https://github.com/o/api/pull/412/files',
  )
  await page.getByRole('button', { name: 'Squash and merge' }).click()
  await page.getByRole('button', { name: 'Confirm merge' }).dblclick()
  await expect(page.getByRole('dialog')).toContainText('MERGED')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(card(page)).toContainText('0 PRs')
  expect(server.fake.mutations.map(m => m.name)).toEqual(['mergePullRequest'])
})

test('auto-merge can be turned on while checks run, and cancelled', async ({ page, server }) => {
  server.fake.addPr('o/api', { number: 412, title: 'Fix auth', mergeStateStatus: 'BLOCKED', viewerCanEnableAutoMerge: true })
  await page.goto(`${server.url}/#/o/api/pr/412`)
  await page.getByRole('button', { name: 'Enable auto-merge (squash)' }).click()
  await page.getByRole('button', { name: 'Confirm auto-merge' }).click()
  await expect(page.getByText('Auto-merge (squash) turned on by @me')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel auto-merge' }).click()
  await expect(page.getByRole('button', { name: 'Enable auto-merge (squash)' })).toBeVisible()
})

test('a picker opens with its search focused and the selected items first', async ({ page, server }) => {
  const repo = server.fake.repos.get('o/api')!
  repo.labels = ['auth', 'bug', 'ui'].map(name => ({ id: name, name, color: 'd73a4a' }))
  repo.users = ['ana', 'sam'].map(login => ({ id: login, login }))
  server.fake.addIssue('o/api', { number: 88, labels: { nodes: [repo.labels[2]] }, assignees: { nodes: [repo.users[1]] } })
  await page.goto(`${server.url}/#/o/api/issue/88`)
  const names = () => page.getByRole('checkbox').evaluateAll(boxes => boxes.map(b => b.getAttribute('aria-label')))
  for (const [title, order] of [['tags', ['ui', 'auth', 'bug']], ['assignees', ['sam', 'ana']]] as const) {
    await page.getByRole('button', { name: `Edit ${title}` }).click()
    await expect(page.getByRole('textbox', { name: 'Search' })).toBeFocused()
    await expect.poll(names).toEqual(order)
    // Ticking an option must not move it.
    await page.getByRole('checkbox').last().check()
    expect(await names()).toEqual(order)
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByRole('checkbox')).toHaveCount(0)
    await page.getByRole('button', { name: `Edit ${title}` }).click()
    await expect(page.getByRole('textbox', { name: 'Search' })).toBeFocused()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByRole('checkbox')).toHaveCount(0)
  }
})

test('a draft can be marked ready, and turned back into a draft', async ({ page, server }) => {
  server.fake.addPr('o/api', { number: 412, isDraft: true })
  await page.goto(`${server.url}/#/o/api/pr/412`)
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('DRAFT')
  await page.getByRole('button', { name: 'Ready for review' }).click()
  await expect(page.getByRole('button', { name: 'Squash and merge' })).toBeEnabled()
  await expect(dialog).not.toContainText('DRAFT')
  await page.getByRole('button', { name: 'Choose status change' }).click()
  await page.getByText('Convert to draft').click()
  await page.getByRole('button', { name: 'Convert to draft' }).click()
  await expect(dialog).toContainText('DRAFT')
  await expect(page.getByRole('button', { name: 'Ready for review' })).toBeVisible()
})

test('an outdated branch can be rebased', async ({ page, server }) => {
  server.fake.addPr('o/api', { number: 412, mergeStateStatus: 'BEHIND' })
  await page.goto(`${server.url}/#/o/api/pr/412`)
  await page.getByRole('button', { name: 'Choose update method' }).click()
  await page.getByText('Update with rebase').click()
  await page.getByRole('button', { name: 'Rebase branch' }).click()
  await expect(page.getByRole('button', { name: 'Rebase branch' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Squash and merge' })).toBeEnabled()
  expect(server.fake.mutations.map(m => m.input.updateMethod)).toEqual(['REBASE'])
})

test('a cancelled tag edit is forgotten, and a saved one is applied', async ({ page, server }) => {
  server.fake.repos.get('o/api')!.labels = [{ id: 'L1', name: 'bug', color: 'd73a4a' }]
  server.fake.addIssue('o/api', { number: 88 })
  await page.goto(`${server.url}/#/o/api/issue/88`)
  const edit = page.getByRole('button', { name: 'Edit tags' })
  const bug = page.getByRole('checkbox', { name: 'bug' })
  await edit.click()
  await bug.check()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await edit.click()
  await expect(bug).not.toBeChecked()
  await bug.check()
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('dialog')).toContainText('bug')
  expect(server.fake.mutations).toEqual([
    { name: 'addLabelsToLabelable', input: { labelableId: 'ISSUE_88', labelIds: ['L1'] } },
  ])
})

test('a description can be edited, and Esc keeps a changed draft', async ({ page, server }) => {
  server.fake.addIssue('o/api', { number: 88, body: 'Old **text**\r\nline' })
  await page.goto(`${server.url}/#/o/api/issue/88`)
  const dialog = page.getByRole('dialog')
  const field = page.getByRole('textbox', { name: 'Description' })
  const edit = page.getByRole('button', { name: 'Edit description' })
  await edit.click()
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('Old **text**\nline')
  await page.keyboard.press('Escape')
  await expect(field).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await edit.click()
  await field.fill('New **words**')
  await page.keyboard.press('Escape')
  await page.mouse.click(5, 5)
  await expect(field).toHaveValue('New **words**')
  await page.getByRole('button', { name: 'Save description' }).click()
  await expect(field).toHaveCount(0)
  await expect(dialog.locator('strong')).toHaveText('words')
  expect(server.fake.mutations).toEqual([{ name: 'updateIssue', input: { id: 'ISSUE_88', body: 'New **words**' } }])
})

test('the side list stays in view, and comes first on a narrow screen', async ({ page, server }) => {
  const body = 'A long line\n\n'.repeat(100)
  server.fake.addPr('o/api', { number: 412, body })
  server.fake.addIssue('o/api', { number: 88, body })
  for (const [path, label] of [['issue/88', 'Tags'], ['pr/412', 'Checks']] as const) {
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto(`${server.url}/#/o/api/${path}`)
    const side = page.getByRole('complementary').getByText(label, { exact: true })
    await page.getByText('Nothing yet').scrollIntoViewIfNeeded()
    await expect(page.getByText('Nothing yet')).toBeInViewport()
    await expect(side).toBeInViewport()
    await page.setViewportSize({ width: 600, height: 720 })
    const description = page.getByRole('heading', { name: 'Description' })
    expect((await side.boundingBox())!.y).toBeLessThan((await description.boundingBox())!.y)
  }
})

test('a modal link opens directly and Esc closes it', async ({ page, server }) => {
  server.fake.addIssue('o/api', { number: 88, title: 'Login loops' })
  await page.goto(`${server.url}/#/o/api/issue/88`)
  await expect(page.getByRole('dialog')).toContainText('Login loops')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(new URL(page.url()).hash).toBe('')
})

test('the caret expands a card to 15 of each, and back', async ({ page, server }) => {
  for (let n = 1; n <= 20; n++) {
    server.fake.addPr('o/api', { number: 1000 + n })
    server.fake.addIssue('o/api', { number: 2000 + n })
  }
  await ready(page, server.url)
  const rows = card(page).locator('[data-item]')
  await card(page).getByRole('button', { name: 'Show more' }).click()
  await expect(rows).toHaveCount(30)
  await card(page).getByRole('button', { name: 'Show fewer' }).click()
  await expect(rows).toHaveCount(6)
})

test('View all shows closed and merged items', async ({ page, server }) => {
  server.fake.addPr('o/api', { number: 5, title: 'Shipped', state: 'MERGED' })
  server.fake.addIssue('o/api', { number: 6, title: 'Solved', state: 'CLOSED' })
  await page.goto(`${server.url}/#/o/api/all`)
  const dialog = page.getByRole('dialog')
  await page.getByRole('button', { name: 'Closed' }).click()
  await expect(dialog).toContainText('Shipped')
  await expect(dialog).toContainText('merged')
  await expect(dialog.getByRole('link', { name: 'Shipped' })).toHaveCSS('text-decoration-line', 'line-through')
  await page.getByRole('tab', { name: 'Issues 1' }).click()
  await dialog.getByRole('link', { name: 'Solved' }).click()
  await expect(page.getByRole('button', { name: 'Reopen' })).toBeVisible()
})

test('uploaded images show in descriptions and comments', async ({ page, server }) => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  const id = '5814ad3c-0000-4000-8000-000000000001'
  server.fake.attachments.set(id, { type: 'image/png', data: Buffer.from(png, 'base64') })
  const body = `![shot](https://github.com/user-attachments/assets/${id})`
  const comment = { author: { login: 'ana' }, createdAt: new Date().toISOString(), body }
  server.fake.addIssue('o/api', { number: 88, body, comments: { nodes: [comment] } })
  await page.goto(`${server.url}/#/o/api/issue/88`)
  const images = page.getByRole('img', { name: 'shot' })
  await expect(images).toHaveCount(2)
  await expect
    .poll(() => images.evaluateAll(list => list.map(i => (i as HTMLImageElement).naturalWidth)))
    .toEqual([1, 1])
})

test('a comment can be written with a pasted image', async ({ page, server }) => {
  server.fake.addIssue('o/api', { number: 88 })
  await page.goto(`${server.url}/#/o/api/issue/88`)
  const field = page.getByRole('textbox', { name: 'Add a comment' })
  const paste = (text = '') =>
    field.evaluate(async (el, text) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 3, height: 2 })
      const blob = await new Promise<Blob>(done => canvas.toBlob(b => done(b!)))
      const data = new DataTransfer()
      data.items.add(new File([blob], 'image.png', { type: 'image/png' }))
      if (text) data.setData('text/plain', text)
      return el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, text)
  await field.fill('Before  after')
  await field.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(7, 7))
  await paste()
  await expect(field).toHaveValue(/^Before !\[image\]\(https:\/\/github\.com\/user-attachments\/assets\/[\w-]+\) after$/)
  await page.keyboard.type('!')
  await expect(field).toHaveValue(/\)! after$/)
  // Text copied from an office app comes with a picture of itself, and is pasted as text.
  expect(await paste('text')).toBe(true)
  expect(server.fake.attachments.size).toBe(1)
  // A draft must survive Esc and a click outside.
  await page.keyboard.press('Escape')
  await page.mouse.click(5, 5)
  await expect(field).toHaveValue(/^Before/)
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
  await expect(field).toHaveValue('')
  await expect(page.getByRole('dialog')).toContainText('Comments (1)')
  await expect
    .poll(() => page.getByRole('img', { name: 'image' }).evaluate(i => (i as HTMLImageElement).naturalWidth))
    .toBe(3)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('changing repos updates the board', async ({ page, server }) => {
  server.fake.addRepo('o/web')
  await ready(page, server.url)
  await page.getByRole('button', { name: 'Repos' }).click()
  await page.getByRole('checkbox', { name: 'o/web' }).check()
  await page.getByRole('checkbox', { name: 'o/api' }).uncheck()
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-repo="o/web"]')).toContainText('No open items')
  await expect(card(page)).toHaveCount(0)
})

test('the page never receives the token', async ({ page, server }) => {
  const bodies: Promise<string>[] = []
  page.on('response', r => {
    if (!r.url().endsWith('/api/events')) bodies.push(r.text().catch(() => ''))
  })
  server.fake.addPr('o/api', { number: 412 })
  await page.goto(`${server.url}/#/o/api/pr/412`)
  await expect(page.getByRole('dialog')).toContainText('OPEN')
  const stream = await server.stream()
  const first = JSON.stringify(await stream.next())
  stream.close()
  expect(bodies.length).toBeGreaterThan(3)
  for (const body of [first, ...(await Promise.all(bodies))]) expect(body).not.toContain(TOKEN)
})

test.describe('with a short refresh', () => {
  test.use({ config: { refreshMs: 1_000 } })

  test('a missed webhook is recovered by the refresh and says so', async ({ page, server }) => {
    test.setTimeout(40_000)
    await ready(page, server.url)
    await server.webhook('issues', { issue: { number: 1 } }) // proves the app is installed
    server.fake.addIssue('o/api', {
      number: 9,
      title: 'Missed issue',
      createdAt: new Date(Date.now() + 6_000).toISOString(), // well after that webhook
    })
    await expect(card(page)).toContainText('Missed issue')
    await expect(chip(page)).toContainText('webhooks quiet, refreshing every 1s', { timeout: 20_000 })
    await server.webhook('issues', { issue: { number: 9 } })
    await expect(chip(page)).toContainText('live')
  })
})

const row = (page: Page, number: number) => card(page).locator(`[data-item="${number}"]`)
const closeModal = async (page: Page) => {
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
}
const commentAs = async (server: TestServer, number: number, login: string) => {
  const comment = { author: { login }, createdAt: new Date().toISOString(), body: `From ${login}` }
  server.fake.repos.get('o/api')!.items.get(number)!.comments.nodes.push(comment)
  await server.webhook('issue_comment', { issue: { number } })
}

test('flags a new comment until the item is opened, also after a reload', async ({ page, server }) => {
  await ready(page, server.url)
  server.fake.addIssue('o/api', { number: 9, title: 'Watched' })
  await server.webhook('issues', { issue: { number: 9 } })
  const dot = row(page, 9).getByTitle(/new/i)
  await expect(dot).toHaveAttribute('title', 'New')
  await expect(page.getByRole('region', { name: 'Feed' }).getByTitle('New', { exact: true })).toBeVisible()
  await dot.click() // the dot is part of the row's link
  await expect(page.getByRole('dialog')).toContainText('Watched')
  await expect(dot).toHaveCount(0)
  await closeModal(page)

  await commentAs(server, 9, 'sam')
  await expect(dot).toHaveAttribute('title', '1 new comment')
  await page.reload()
  await expect(dot).toHaveAttribute('title', '1 new comment')
  await dot.click()
  await expect(page.getByRole('dialog')).toContainText('From sam')
  await expect(dot).toHaveCount(0)
  await page.goto(server.url)
  await page.reload()
  await expect(row(page, 9)).toBeVisible()
  await expect(dot).toHaveCount(0)
})

test("doesn't flag your own comment", async ({ page, server }) => {
  await ready(page, server.url)
  server.fake.addIssue('o/api', { number: 9, title: 'Mine' })
  await server.webhook('issues', { issue: { number: 9 } })
  await row(page, 9).getByRole('link').click()
  await page.getByRole('textbox', { name: 'Add a comment' }).fill('Hello')
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('listitem')).toContainText('Hello')
  await closeModal(page)
  await expect(row(page, 9)).toBeVisible()
  await expect(row(page, 9).getByTitle(/new/i)).toHaveCount(0)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true })

  test('every view fits the width of the screen', async ({ page, server, problems }) => {
    const labels = ['bug', 'stage:specification', 'area:frontend-browse'].map(name => ({ id: name, name, color: 'd73a4a' }))
    const title = 'feat(browse): offer the grid button on wider areas, capped by the column count'
    const item = { title, body: `\`${'x'.repeat(200)}\``, labels: { nodes: labels } }
    server.fake.addPr('o/api', { ...item, number: 1818, mergeStateStatus: 'BLOCKED', viewerCanEnableAutoMerge: true })
    server.fake.addIssue('o/api', { ...item, number: 1838 })
    // A phone widens the page to whatever sticks out, so that's what to check.
    const fits = async () => {
      await expect.poll(() => page.evaluate(() => [innerWidth, document.documentElement.scrollWidth])).toEqual([360, 360])
    }
    await ready(page, server.url)
    server.fake.failNext('auth', 'Bad credentials')
    await server.webhook('issues', { issue: { number: 1838 } })
    await expect(chip(page)).toContainText('disconnected') // the longer texts must not widen the bar
    await fits()
    await chip(page).tap()
    await expect(page.getByText('GitHub quota')).toBeInViewport()

    for (const [path, text] of [['pr/1818', 'Description'], ['issue/1838', 'Description'], ['all', title]] as const) {
      await page.goto(`${server.url}/#/o/api/${path}`)
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByText(text).first()).toBeVisible()
      await fits()
      await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeInViewport({ ratio: 1 })
      await expect.poll(async () => (await dialog.locator('.v-card').first().boundingBox())!.width).toBe(360)
    }
    problems.length = 0 // the fake GitHub's failure may be logged
  })
})
