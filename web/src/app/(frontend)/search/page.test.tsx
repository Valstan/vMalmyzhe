import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// Страница поиска говорит неправду о своей выдаче (промт КАРМАНА #1198).
//
// Два следствия одного и того же — «выдача обрезана молча»:
//
// 1. Страница писала «Найдено: N» по ПОЛНОМУ числу совпадений и показывала
//    первые 50 — без единого слова об обрезании. То же, что закрыто для
//    рубрик (#928), баннеров (#963) и скана дублей (#1160): «первые N»
//    выдавалось за «всё, что нашлось», и до остальных совпадений было не
//    добраться (пагинации по поиску у нас нет — страница под searchParams).
//
// 2. Когда ничего не нашлось, страница говорила «Ничего не нашлось.
//    Попробуйте иначе.» — и тут же список ленты добавлял свой текст пустой
//    ленты («Пока нет новостей.»). Два взаимоисключающих текста об одном
//    состоянии: человек читал «ничего не нашлось» и следом «пока нет
//    новостей» (про ленту, а не про поиск).

const { findPosts } = vi.hoisted(() => ({ findPosts: vi.fn() }))

vi.mock('../../../lib/portal', () => ({ findPosts }))

import SearchPage from './page'

type Posts = { docs: unknown[]; totalDocs: number; failed: boolean }

const render = async (q?: string): Promise<string> =>
  renderToStaticMarkup(
    await SearchPage({ searchParams: Promise.resolve(q === undefined ? {} : { q }) }),
  )

describe('страница поиска: выдача', () => {
  beforeEach(() => {
    findPosts.mockReset()
  })

  it('обрезанная выдача сказана прямо: сколько нашлось и сколько показано', async () => {
    // 137 совпадений, показаны первые 50 — человек должен знать, что это
    // не всё, иначе «Найдено: 137» читается как «137 новостей на странице».
    findPosts.mockResolvedValue({
      docs: Array.from({ length: 50 }, (_, i) => ({ id: i })),
      totalDocs: 137,
      failed: false,
    } satisfies Posts)

    const html = await render('малмыж')
    expect(html).toContain('Найдено: 137')
    expect(html).toContain('показаны первые 50')
  })

  it('выдача, которая поместилась целиком, — без лишнего текста', async () => {
    findPosts.mockResolvedValue({
      docs: [{ id: 1 }, { id: 2 }],
      totalDocs: 2,
      failed: false,
    } satisfies Posts)

    const html = await render('малмыж')
    expect(html).toContain('Найдено: 2')
    expect(html).not.toContain('показаны первые')
  })

  it('пустой результат — один текст, а не два взаимоисключающих', async () => {
    findPosts.mockResolvedValue({ docs: [], totalDocs: 0, failed: false } satisfies Posts)

    const html = await render('малмыж')
    expect(html).toContain('Ничего не нашлось')
    expect(html).not.toContain('Пока нет новостей')
  })

  it('сбой чтения — «поиск недоступен», а не «ничего не нашлось» (поведение прежнее)', async () => {
    findPosts.mockResolvedValue({ docs: [], totalDocs: 0, failed: true } satisfies Posts)

    const html = await render('малмыж')
    expect(html).toContain('Поиск сейчас недоступен')
    expect(html).not.toContain('Ничего не нашлось')
  })

  it('без запроса — форма и никаких счётчиков', async () => {
    findPosts.mockResolvedValue({ docs: [], totalDocs: 0, failed: false } satisfies Posts)

    const html = await render()
    expect(html).toContain('Найти')
    expect(html).not.toContain('Найдено')
    expect(findPosts).not.toHaveBeenCalled()
  })
})
