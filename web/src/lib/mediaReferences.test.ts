import { describe, expect, it, vi } from 'vitest'

import type { Payload } from 'payload'

// Медиа, на которые ещё кто-то ссылается (промт КАРМАНА #895).
//
// Правило одно: «картинки поста — целое» (обложка + галерея + картинки в
// ТЕКСТЕ) и то же для страницы. Раньше документы отбирались по признаку
// «у тебя в обложке/галерее стоит вот этот файл», а ссылки считались по
// полному правилу. Отбор оказывался УЖЕ правила: пост (или страница), у
// которого картинка есть только в ТЕКСТЕ, в выборку не попадал, его ссылка
// оставалась невидимой — и файл удалялся, а картинка в тексте исчезала молча.
//
// Отдельный юнит-тест нужен ещё и потому, что мок маршрута отвечает на
// вопросы маршрута: «кого он спрашивает и что отвечает». Правило сбора
// ссылок — общий кусок кода, и его стоит проверять само по себе.

const { find } = vi.hoisted(() => ({ find: vi.fn() }))

import { collectReferencedMediaIds } from './mediaReferences'

const payload = { find } as unknown as Payload

type Doc = {
  id: number
  cover?: unknown
  gallery?: unknown
  heroImage?: unknown
  image?: unknown
  content?: unknown
}

const upload = (id: number) => ({
  root: {
    type: 'root',
    children: [{ type: 'upload', relationTo: 'media', value: id }],
  },
})

const tables: Record<string, Doc[]> = { posts: [], pages: [], banners: [] }

const setupFind = () => {
  find.mockImplementation(
    async ({ collection, page }: { collection: string; page?: number }) => {
      const docs = tables[collection] ?? []
      return { docs, totalPages: 1, page }
    },
  )
}

describe('collectReferencedMediaIds', () => {
  it('картинка, на которую ссылается только ТЕКСТ поста, защищена', async () => {
    tables.posts = [{ id: 9, cover: null, gallery: [], content: upload(13) }]
    tables.pages = []
    tables.banners = []
    setupFind()

    const referenced = await collectReferencedMediaIds(payload, [13])

    expect(referenced.has(13)).toBe(true)
  })

  it('картинка, на которую ссылается только ТЕКСТ страницы, защищена', async () => {
    tables.posts = []
    tables.pages = [{ id: 3, heroImage: null, content: upload(13) }]
    tables.banners = []
    setupFind()

    const referenced = await collectReferencedMediaIds(payload, [13])

    expect(referenced.has(13)).toBe(true)
  })

  it('картинка в обложке баннера защищена', async () => {
    tables.posts = []
    tables.pages = []
    tables.banners = [{ id: 4, image: { id: 13 } }]
    setupFind()

    const referenced = await collectReferencedMediaIds(payload, [13])

    expect(referenced.has(13)).toBe(true)
  })

  it('в ответе — только id из запрошенного списка', async () => {
    // Пост ссылается и на чужой файл (99) — он вне вопроса, и в ответе его
    // быть не должно: вызывающий освобождает файлы из СВОЕГО списка.
    tables.posts = [{ id: 9, cover: { id: 99 }, gallery: [], content: upload(13) }]
    tables.pages = []
    tables.banners = []
    setupFind()

    const referenced = await collectReferencedMediaIds(payload, [13])

    expect([...referenced]).toEqual([13])
  })

  it('выборка не обрезается молча: документ со второй страницы тоже виден', async () => {
    // Причина (промт КАРМАНА #895). Раньше выборка ограничивалась limit: 100
    // при pagination: false — то есть тихо обрезалась. На портале постов
    // сотни, и пост, попавший за предел, переставал защищать свой файл.
    const pageOne: Doc = { id: 1, cover: null, gallery: [], content: upload(1) }
    const pageTwo: Doc = { id: 2, cover: null, gallery: [], content: upload(13) }
    find.mockImplementation(async ({ page }: { page?: number }) =>
      page === 1
        ? { docs: [pageOne], totalPages: 2 }
        : { docs: [pageTwo], totalPages: 2 },
    )

    const referenced = await collectReferencedMediaIds(payload, [13])

    expect(referenced.has(13)).toBe(true)
  })

  it('черновики тоже смотрятся: несохранённая правка редактора защищает файл', async () => {
    // У постов и страниц есть черновики. Без draft их не видно — и файл из
    // несохранённой правки удалился бы под рукой редактора.
    tables.posts = []
    tables.pages = []
    tables.banners = []
    setupFind()

    await collectReferencedMediaIds(payload, [13])

    const queries = find.mock.calls.map(([args]) => args as { collection?: string; draft?: boolean })
    const posts = queries.filter((q) => q.collection === 'posts')
    const pages = queries.filter((q) => q.collection === 'pages')
    expect(posts.length).toBeGreaterThan(0)
    expect(pages.length).toBeGreaterThan(0)
    for (const query of [...posts, ...pages]) expect(query.draft).toBe(true)
  })

  it('пустой список файлов — пустой ответ, без запросов в базу', async () => {
    find.mockClear()

    const referenced = await collectReferencedMediaIds(payload, [])

    expect(referenced.size).toBe(0)
    expect(find).not.toHaveBeenCalled()
  })
})
