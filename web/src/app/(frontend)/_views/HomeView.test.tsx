import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// Сбой чтения ленты на главной (промт КАРМАНА #789).
//
// Причина. Чтение ленты мягко деградирует к пустому списку (одна сбойная
// выборка не должна ронять страницу), и главная по этому пустому списку
// говорила «Редакция готовит первые новости» — то есть ВРЛА, что новостей на
// сайте нет. Главная — ISR (минута), то есть эта неправда жила в кэше.
//
// Теперь чтение сообщает, что произошло (`failed`), и страница говорит
// правду: «новости сейчас недоступны».

const { findPosts, findGlobal } = vi.hoisted(() => ({
  findPosts: vi.fn(),
  findGlobal: vi.fn(),
}))

vi.mock('payload', () => ({
  getPayload: vi.fn(async () => ({ findGlobal })),
}))
vi.mock('@payload-config', () => ({ default: {} }))
vi.mock('../../../lib/portal', () => ({
  findPosts,
  getSections: vi.fn(async () => []),
  getBanners: vi.fn(async () => []),
}))
// BannerSlot — асинхронный серверный компонент; синхронный renderToStaticMarkup
// не умеет ждать его приостановки. Подменяем пустым (для теста не важно).
vi.mock('../components/BannerSlot', () => ({
  BannerSlot: () => null,
  getFeedBanners: vi.fn(async () => []),
}))

import { HomeView } from './HomeView'

const render = async () => renderToStaticMarkup(await HomeView())

describe('главная: сбой чтения ленты ≠ «новостей нет»', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findGlobal.mockResolvedValue({ title: 'Живём в Малмыже' })
  })

  it('при сбое страница говорит, что новости недоступны', async () => {
    findPosts.mockResolvedValue({ docs: [], totalPages: 0, totalDocs: 0, failed: true })

    const html = await render()
    expect(html).toContain('Новости сейчас недоступны')
    expect(html).not.toContain('Редакция готовит первые новости')
  })

  it('при живой базе и пустой ленте — прежний текст', async () => {
    findPosts.mockResolvedValue({ docs: [], totalPages: 0, totalDocs: 0, failed: false })

    const html = await render()
    expect(html).toContain('Редакция готовит первые новости')
    expect(html).not.toContain('Новости сейчас недоступны')
  })
})
