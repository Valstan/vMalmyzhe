import { beforeEach, describe, expect, it, vi } from 'vitest'

// /llms.txt — карта сайта для языковых моделей: сбой чтения базы — НЕ
// «материалов нет».
//
// Причина (промт КАРМАНА #895). Канал глотал ошибку базы и отдавал 200 с
// почти пустым файлом (и кэшем на 15 минут): для модели это выглядело как
// «на сайте нет ничего» — и ответы по порталу пустели.

const { find } = vi.hoisted(() => ({ find: vi.fn() }))

vi.mock('payload', () => ({
  getPayload: vi.fn(async () => ({ find })),
}))
vi.mock('@payload-config', () => ({ default: {} }))

import { GET } from './route'

const post = {
  id: 1,
  title: 'Открытие площадки',
  slug: 'otkrytie-ploshchadki',
  date: '2026-12-01T08:00:00.000Z',
  publishedAt: '2026-12-01T08:00:00.000Z',
  section: { title: 'Новости' },
  content: { root: { children: [{ type: 'text', text: 'Текст новости' }] } },
}

const setupFind = () => {
  find.mockImplementation(async ({ collection }: { collection: string }) => {
    if (collection === 'sections') return { docs: [{ title: 'Новости', slug: 'novosti' }] }
    return { docs: [post] }
  })
}

describe('GET /llms.txt', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupFind()
  })

  it('карта сайта для моделей собирает разделы и материалы', async () => {
    const res = await GET()
    const body = await res.text()

    expect(res.status).toBe(200)
    expect(body).toContain('## Разделы')
    expect(body).toContain('## Свежие материалы')
    expect(body).toContain('Открытие площадки')
  })

  it('сбой чтения базы — 503, а не «материалов нет»', async () => {
    find.mockRejectedValue(new Error('ECONNREFUSED 127.0.0.1:5432'))

    const res = await GET()
    const body = await res.text()

    expect(res.status).toBe(503)
    expect(body).not.toContain('## Свежие материалы')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })
})
