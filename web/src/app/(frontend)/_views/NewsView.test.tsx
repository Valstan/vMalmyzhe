import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// Ложный 404 на странице пагинации ленты (промт КАРМАНА #789).
//
// Причина. Правило «сбой чтения на detail-странице кидает, а не даёт ложный
// 404» (lib/withRetry.ts) закрыли для рубрики (промт КАРМАНА #725), а чтение
// САМОЙ ленты осталось исключением: `findPosts` глотал ошибку и отдавал пустой
// список — неотличимо от «постов нет». Дальше страница решала по пустому
// списку: «страницы нет» → notFound() → ЛОЖНЫЙ 404, закэшированный ISR'ом на
// минуту. То есть минутный сбой БД уводил страницу ленты в 404 — ровно то,
// чего правило требовало не допускать.
//
// Теперь чтение ленты сообщает, что произошло: «постов нет» (failed: false)
// или «не прочиталось» (failed: true). 404 — только в первом случае.

const { notFound } = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
}))

const { findPosts } = vi.hoisted(() => ({
  findPosts: vi.fn(),
}))

vi.mock('next/navigation', () => ({ notFound }))
vi.mock('../../../lib/portal', () => ({
  findPosts,
  getSections: vi.fn(async () => []),
  getSectionBySlug: vi.fn(async () => null),
  getBanners: vi.fn(async () => []),
  POSTS_PER_PAGE: 20,
}))

import { NewsView } from './NewsView'

const render = async (page: number) =>
  renderToStaticMarkup(await NewsView({ page }))

describe('страница пагинации ленты: сбой чтения ≠ «страницы нет»', () => {
  beforeEach(() => {
    notFound.mockClear()
    findPosts.mockReset()
  })

  it('сбой чтения — НЕ 404 (иначе ISR закэшировал бы ложную 404)', async () => {
    findPosts.mockResolvedValue({ docs: [], totalPages: 0, totalDocs: 0, failed: true })

    await expect(render(2)).resolves.toBeTypeOf('string')
    expect(notFound).not.toHaveBeenCalled()
  })

  it('при сбое страница говорит, что лента недоступна, а не «новостей нет»', async () => {
    findPosts.mockResolvedValue({ docs: [], totalPages: 0, totalDocs: 0, failed: true })

    const html = await render(2)
    expect(html).toContain('недоступна')
    expect(html).not.toContain('Пока нет новостей')
  })

  it('страница за пределами ленты (чтение удалось, постов нет) — 404, как прежде', async () => {
    findPosts.mockResolvedValue({ docs: [], totalPages: 3, totalDocs: 50, failed: false })

    await expect(render(99)).rejects.toThrow('NEXT_NOT_FOUND')
    expect(notFound).toHaveBeenCalled()
  })

  it('первая страница при сбое — не 404 (как и прежде)', async () => {
    findPosts.mockResolvedValue({ docs: [], totalPages: 0, totalDocs: 0, failed: true })

    await expect(render(1)).resolves.toBeTypeOf('string')
    expect(notFound).not.toHaveBeenCalled()
  })
})
