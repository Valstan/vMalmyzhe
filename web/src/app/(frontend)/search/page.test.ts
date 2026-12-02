import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// Параметр запроса может прийти МАССИВОМ (промт КАРМАНА #467).
//
// Причина. Next.js отдаёт странице `searchParams` как объект, и повторяющийся
// ключ превращается в МАССИВ: `?q=а&q=б` → `q === ['а', 'б']`
// (`searchParamsToUrlQuery` в next/dist/shared/lib/router/utils/querystring.js;
// тип `SearchParams` в next/dist/server/request/search-params.js —
// `{ [key: string]: string | string[] | undefined }`).
//
// Страница поиска читала `q` как строку: `(q ?? '').trim()`. На массиве
// `.trim` — не функция → TypeError → 500 на ПУБЛИЧНОЙ странице поиска.
// Достаточно одного такого адреса (например, из ссылки или робота).
//
// Правило одно на проект: первый параметр — единственное, что читаем.

const { findPosts } = vi.hoisted(() => ({ findPosts: vi.fn() }))

vi.mock('../../../lib/portal', () => ({ findPosts }))

import SearchPage from './page'

describe('страница поиска: параметр q приходит массивом', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findPosts.mockResolvedValue({ docs: [], totalDocs: 0, totalPages: 0 })
  })

  const render = async (q: unknown) =>
    SearchPage({ searchParams: Promise.resolve({ q }) as never })

  it('повторяющийся параметр не роняет страницу', async () => {
    // Раньше здесь был TypeError (q.trim is not a function) → 500.
    await expect(render(['Малмыж', 'афиша'])).resolves.toBeDefined()
  })

  it('поиск идёт по первому значению', async () => {
    await render(['Малмыж', 'афиша'])

    expect(findPosts).toHaveBeenCalledTimes(1)
    expect(findPosts.mock.calls[0][0]).toMatchObject({ q: 'Малмыж' })
  })

  it('обычная строка работает как прежде', async () => {
    await render('Малмыж')

    expect(findPosts).toHaveBeenCalledTimes(1)
    expect(findPosts.mock.calls[0][0]).toMatchObject({ q: 'Малмыж' })
  })

  it('пустой и отсутствующий параметр — поиск не запускается', async () => {
    await render('')
    await render(undefined)

    expect(findPosts).not.toHaveBeenCalled()
  })
})

// Сбой чтения ленты ≠ «ничего не нашлось» (промт КАРМАНА #789).
//
// Причина. Чтение ленты мягко деградирует к пустому списку, и страница поиска
// по этому пустому списку писала «Ничего не нашлось. Попробуйте иначе.» — то
// есть человек, ищущий при живом сайте, читал «ничего не нашлось». Теперь
// сбой виден отдельно (`failed`).
describe('страница поиска: сбой чтения ≠ «ничего не нашлось»', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const renderHtml = async (q: string) =>
    renderToStaticMarkup(await SearchPage({ searchParams: Promise.resolve({ q }) as never }))

  it('при сбое страница говорит, что поиск недоступен', async () => {
    findPosts.mockResolvedValue({ docs: [], totalDocs: 0, totalPages: 0, failed: true })

    const html = await renderHtml('Малмыж')
    expect(html).toContain('Поиск сейчас недоступен')
    expect(html).not.toContain('Ничего не нашлось')
  })

  it('при живом чтении без результатов — прежний текст', async () => {
    findPosts.mockResolvedValue({ docs: [], totalDocs: 0, totalPages: 0, failed: false })

    const html = await renderHtml('Малмыж')
    expect(html).toContain('Ничего не нашлось')
    expect(html).not.toContain('Поиск сейчас недоступен')
  })
})
