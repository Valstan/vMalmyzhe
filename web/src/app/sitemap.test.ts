import { describe, expect, it, vi } from 'vitest'

// Базовый URL sitemap (промт КАРМАНА #422).
//
// Причина: sitemap собирал адреса от СВОЕГО baseUrl
// (`NEXT_PUBLIC_SERVER_URL || 'http://localhost:3004'`), а robots.txt — от
// `SITE_URL` из lib/site.ts. Правило базового URL было написано дважды: при
// разных env-значениях robots.txt объявлял один sitemap.xml, а сам
// sitemap.xml — адреса другого сайта (в проде — с портом localhost).

const { find } = vi.hoisted(() => ({
  find: vi.fn(
    async (_args?: {
      collection?: string
      page?: number
    }): Promise<{ docs: unknown[]; totalPages?: number }> => ({ docs: [] }),
  ),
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

// Полнота карты сайта (промт КАРМАНА #875).
//
// Причина. Сборка брала `limit: 1000` с `pagination: false` — то есть молча
// обрезалась на тысяче постов: всё, что дальше, выпадало из карты сайта, и
// старые новости теряли адрес у робота (а с ними — индексацию). Молчаливого
// обрезания здесь быть не должно: карта сайта — это список всех опубликованных
// адресов.
describe('sitemap: карта не обрезается молча', () => {
  it('собираются ВСЕ опубликованные посты, а не первые 1000', async () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', undefined)
    vi.resetModules()

    const PAGES = 3
    find.mockImplementation(async (args?: { collection?: string; page?: number }) => {
      const collection = args?.collection
      const page = args?.page
      if (collection !== 'posts') return { docs: [], totalPages: 1 }
      const n = page ?? 1
      return {
        docs: [{ slug: `post-${n}`, updatedAt: '2026-12-01T08:00:00.000Z' }],
        totalPages: PAGES,
      }
    })

    const { default: sitemap } = await import('./sitemap')
    const entries = await sitemap()
    const slugs = entries.map((e) => e.url.split('/news/')[1]).filter(Boolean)

    expect(slugs).toEqual(['post-1', 'post-2', 'post-3'])
  })
})

// Честность карты (промт КАРМАНА #895).
//
// Причина. Сбой чтения базы глотался, и робот получал 200 с картой из трёх
// адресов. Для робота это «этих страниц у сайта нет» — и старые новости
// выпадали из индекса. Теперь ошибка пробрасывается: Next ответит 500, робот
// придёт позже, а в журнале видно, что именно сломалось.
describe('sitemap: сбой чтения не выглядит как полная карта', () => {
  it('ошибка базы пробрасывается, а не отдаётся обрезанная карта', async () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', undefined)
    vi.resetModules()
    find.mockRejectedValue(new Error('ECONNREFUSED 127.0.0.1:5432'))

    const { default: sitemap } = await import('./sitemap')

    await expect(sitemap()).rejects.toThrow('ECONNREFUSED')
  })
})
