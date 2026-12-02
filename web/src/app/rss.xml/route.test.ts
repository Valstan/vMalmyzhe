import { beforeEach, describe, expect, it, vi } from 'vitest'

// Машинные каналы портала: сбой чтения базы — НЕ «новостей нет».
//
// Причина (промт КАРМАНА #895). rss.xml глотал ошибку базы и отдавал 200 с
// ПУСТОЙ лентой — да ещё с кэшем на 15 минут. Для агрегатора это выглядело
// как «портал перестал публиковать»: лента пустая, кэш её залип, и обновление
// новостей в выдаче останавливалось. Правило «не знаем» и «нет» — разные вещи
// (lib/portal.ts, промт КАРМАНА #789) — на машинных каналах не действовало.

const { find } = vi.hoisted(() => ({ find: vi.fn() }))

vi.mock('payload', () => ({
  getPayload: vi.fn(async () => ({ find })),
}))
// @payload-config — алиас tsconfig на конфиг Payload; в юнит-тестах он не
// нужен (иначе тянется за БД), поэтому подменяем пустым.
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

describe('GET /rss.xml', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('лента отдаёт опубликованные новости', async () => {
    find.mockResolvedValue({ docs: [post] })

    const res = await GET()
    const body = await res.text()

    expect(res.status).toBe(200)
    expect(body).toContain('<item>')
    expect(body).toContain('Открытие площадки')
    expect(body).toContain('/news/otkrytie-ploshchadki')
  })

  it('сбой чтения базы — 503, а не пустая лента', async () => {
    // Раньше здесь был `catch { console.error }` → 200 с пустым <channel> и
    // кэшем на 15 минут. Агрегатор принимал это за «новостей нет».
    find.mockRejectedValue(new Error('ECONNREFUSED 127.0.0.1:5432'))

    const res = await GET()
    const body = await res.text()

    expect(res.status).toBe(503)
    expect(body).not.toContain('<rss')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })
})
