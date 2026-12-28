import { expect, it } from 'vitest'
import { loadConfig } from './config.ts'

const required = { GITHUB_TOKEN: 't', GITHUB_ORG: 'o', GITHUB_WEBHOOK_SECRET: 's' }

it('names every missing variable', () => {
  expect(() => loadConfig({})).toThrow(/GITHUB_TOKEN[\s\S]*GITHUB_ORG[\s\S]*GITHUB_WEBHOOK_SECRET/)
})

it('applies defaults, treating empty values as unset', () => {
  expect(loadConfig({ ...required, PORT: '' })).toEqual({
    token: 't',
    org: 'o',
    webhookSecret: 's',
    host: '127.0.0.1',
    port: 4000,
    webhookPort: 4001,
    allowedHosts: ['localhost', '127.0.0.1'],
    apiUrl: 'https://api.github.com',
    webUrl: 'https://github.com',
    uploadUrl: 'https://uploads.github.com',
    dataDir: 'data',
    refreshMs: 60_000,
  })
})

it('adds HOST and ALLOWED_HOSTS to the allowed names', () => {
  const c = loadConfig({ ...required, HOST: '10.0.0.5', ALLOWED_HOSTS: 'Board.lan, pi' })
  expect(c.allowedHosts).toEqual(['localhost', '127.0.0.1', '10.0.0.5', 'board.lan', 'pi'])
})

it.each(['5', '1.5', 'soon'])('rejects REFRESH_SECONDS=%s', REFRESH_SECONDS => {
  expect(() => loadConfig({ ...required, REFRESH_SECONDS })).toThrow(/REFRESH_SECONDS/)
})

it('never prints the token', () => {
  let message = ''
  try {
    loadConfig({ GITHUB_TOKEN: 'ghp_secret' })
  } catch (e) {
    message = String(e)
  }
  expect(message).toContain('GITHUB_ORG')
  expect(message).not.toContain('ghp_secret')
})
it('keeps an Enterprise token away from github.com', () => {
  const env = { GITHUB_TOKEN: 't', GITHUB_ORG: 'o', GITHUB_WEBHOOK_SECRET: 's', GITHUB_API_URL: 'https://git.corp.test/api' }
  expect(loadConfig(env)).toMatchObject({ webUrl: 'https://git.corp.test', uploadUrl: null })
})
