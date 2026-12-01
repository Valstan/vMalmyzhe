import { describe, expect, it, vi } from 'vitest'

// Базовый URL sitemap (промт КАРМАНА #422).
//
// Причина: sitemap собирал адреса от СВОЕГО baseUrl
// (`NEXT_PUBLIC_SERVER_URL || 'http://localhost:3004'`), а robots.txt — от
// `SITE_URL` из lib/site.ts. Правило базового URL было написано дважды: при
// разных env-значениях robots.txt объявлял один sitemap.xml, а сам
// sitemap.xml — адреса другого сайта (в проде — с портом localhost).

const { find } = vi.hoisted(() => ({
  find: vi.fn(async () => ({ docs: [] })),
}))

vi.mock('payload', () => ({
  getPayload: vi.fn(async () => ({ find })),
}))
vi.mock('../payload.config', () => ({ default: {} }))

describe('sitemap: базовый URL — тот же, что у robots.txt', () => {
  it('адреса собраны от SITE_URL, а не от собственного baseUrl', async () => {
    // Без env- переменной SITE_URL берёт боевой punycode-домен — именно этот
    // случай и расходился с собственным baseUrl sitemap.
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', undefined)
    vi.resetModules()

    const { default: sitemap } = await import('./sitemap')
    const { SITE_URL } = await import('../lib/site')

    const entries = await sitemap()
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) {
      expect(entry.url.startsWith(`${SITE_URL}/`)).toBe(true)
    }
  })
})
