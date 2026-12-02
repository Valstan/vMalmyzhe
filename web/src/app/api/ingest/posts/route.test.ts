import { beforeEach, describe, expect, it, vi } from 'vitest'

// Приём контента: POST /api/ingest/posts — доставка от шлюза ВК в портал.
//
// Проверки по следам находок промта КАРМАНА #412 (разбор:
// docs/brain/sessions/2026-12-01-prompt-412-safe-maintenance.md). Маршрут
// ходит в базу, поэтому база здесь — подставная: проверяем решения маршрута,
// а не работу Payload.

const { find, create, update, remove, logger } = vi.hoisted(() => ({
  find: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('payload', () => ({
  getPayload: vi.fn(async () => ({ find, create, update, delete: remove, logger })),
}))
vi.mock('../../../../payload.config', () => ({ default: {} }))

import { POST } from './route'

type PostDoc = {
  id: number
  title?: string | null
  _status?: string
  date?: string | null
  publishedAt?: string | null
  section?: unknown
  cover?: unknown
  gallery?: unknown
  content?: unknown
  source?: { vkPostId?: string | null } | null
}

// Что отдаёт база: свой пост по vkPostId, «недавние» посты для поиска дубля и
// посты, ссылающиеся на медиа.
let byVkPostId: PostDoc[] = []
let recent: PostDoc[] = []
let referencing: PostDoc[] = []

const setupFind = () => {
  find.mockImplementation(
    async ({ collection, where }: { collection: string; where?: Record<string, unknown> }) => {
      if (collection === 'sections') return { docs: [] }
      if (collection === 'banners') return { docs: [] }
      if (collection === 'pages') return { docs: [] }
      if (where?.['source.vkPostId']) return { docs: byVkPostId }
      if (where?.createdAt) return { docs: recent }
      if (where?.or) return { docs: referencing }
      return { docs: [] }
    },
  )
}

const deliver = async (body: Record<string, unknown>): Promise<Response> =>
  POST(
    new Request('https://portal.example/api/ingest/posts', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-gateway-key': 'delivery-key',
        'x-publish-key': 'publish-key',
      },
      body: JSON.stringify(body),
    }),
  )

const validPost = {
  vkPostId: '-1_2',
  sourceUrl: 'https://vk.com/wall-1_2',
  text: 'Текст новости.',
}

describe('POST /api/ingest/posts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('GATEWAY_KEY_VMALMYZHE', 'delivery-key')
    vi.stubEnv('INGEST_PUBLISH_KEY', 'publish-key')
    byVkPostId = []
    recent = []
    referencing = []
    setupFind()
    create.mockImplementation(async ({ collection }: { collection: string }) =>
      collection === 'media' ? { id: 20 } : { id: 77 },
    )
    update.mockResolvedValue({ id: 5 })
    // Сеть в тестах не нужна: картинка «приезжает» маленькой картинкой.
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(Buffer.from([1, 2, 3]), {
            headers: { 'content-type': 'image/jpeg' },
          }),
      ),
    )
  })

  it('без ключа доставки — 401', async () => {
    const res = await POST(
      new Request('https://portal.example/api/ingest/posts', {
        method: 'POST',
        body: JSON.stringify(validPost),
      }),
    )
    expect(res.status).toBe(401)
    expect(create).not.toHaveBeenCalled()
  })

  it('ссылка на оригинал не с http-схемой — 400, а не ссылка в href на сайте', async () => {
    // Значение sourceUrl уходит в href карточки новости и в JSON-LD.
    const res = await deliver({ ...validPost, sourceUrl: 'javascript:alert(1)' })
    expect(res.status).toBe(400)
    expect(create).not.toHaveBeenCalled()
  })

  it('повторная доставка без даты сохраняет прежние даты поста', async () => {
    byVkPostId = [
      {
        id: 5,
        _status: 'draft',
        date: '2026-11-20T08:00:00.000Z',
        publishedAt: '2026-11-20T08:00:00.000Z',
        section: { id: 2 },
        source: { vkPostId: '-1_2' },
      },
    ]

    const res = await deliver(validPost)
    expect(res.status).toBe(200)
    const data = update.mock.calls[0][0].data
    expect(data.date).toBe('2026-11-20T08:00:00.000Z')
    expect(data.publishedAt).toBe('2026-11-20T08:00:00.000Z')
  })

  it('заменённые медиа удаляются, а те, на которые есть ссылка, — нет', async () => {
    byVkPostId = [
      {
        id: 5,
        _status: 'draft',
        date: '2026-11-20T08:00:00.000Z',
        section: { id: 2 },
        cover: { id: 11 },
        gallery: [{ id: 12 }],
        source: { vkPostId: '-1_2' },
      },
    ]
    // На картинку 12 ссылается другой пост — удалять её нельзя.
    referencing = [{ id: 9, cover: null, gallery: [{ id: 12 }] }]

    const res = await deliver({ ...validPost, images: ['https://cdn.test/a.jpg'] })
    expect(res.status).toBe(200)
    expect(remove).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledWith({ collection: 'media', id: 11 })
  })

  it('неполная доставка картинок: прежние картинки поста остаются, их файлы не трогаем', async () => {
    // Причина (промт КАРМАНА #492): «картинок не приехало» ≠ «у поста нет
    // картинок». Ссылка ВК-CDN протухла (ровно та причина, по которой мы
    // перекладываем картинки к себе), ответ не пришёл, файл не тот тип —
    // доставка неполная. Раньше прежние файлы всё равно освобождались, а пост
    // продолжал на них ссылаться: FK уводил ссылку в null (обложка) или
    // удалял её (галерея) — картинки поста МОЛЧА пропадали.
    byVkPostId = [
      {
        id: 5,
        _status: 'draft',
        date: '2026-11-20T08:00:00.000Z',
        section: { id: 2 },
        cover: { id: 11 },
        gallery: [{ id: 12 }],
        source: { vkPostId: '-1_2' },
      },
    ]
    // Вторая картинка не приезжает: ссылка протухла.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('prohukha')) throw new Error('HTTP 404')
        return new Response(Buffer.from([1, 2, 3]), {
          headers: { 'content-type': 'image/jpeg' },
        })
      }),
    )

    const res = await deliver({
      ...validPost,
      images: ['https://cdn.test/a.jpg', 'https://cdn.test/prohukha.jpg'],
    })
    expect(res.status).toBe(200)

    // Прежние картинки остаются у поста: поля не трогаем (undefined — «поле не
    // передано», Payload берёт прежнее значение).
    const data = update.mock.calls[0][0].data
    expect(data.cover).toBeUndefined()
    expect(data.gallery).toBeUndefined()

    // И их файлы не удаляются.
    const deletedIds = remove.mock.calls.map(([args]) => (args as { id: number }).id)
    expect(deletedIds).not.toContain(11)
    expect(deletedIds).not.toContain(12)

    // А довези и убрать: доставленные файлы в пост не пошли, на них ничего не
    // ссылается — иначе они копились бы на проде.
    expect(deletedIds).toContain(20)

    const json = await res.json()
    expect(json.warnings.join()).toContain('images incomplete')
  })

  it('источник прямо сказал «без картинок» — обложка и галерея снимаются', async () => {
    // Раньше обложка и галерея снимались «undefined» — а для Payload это «поле
    // не передано», то есть прежнее значение. Ссылка оставалась на файлы,
    // которые освобождались, — картинка исчезала с чужого места молча (FK).
    byVkPostId = [
      {
        id: 5,
        _status: 'draft',
        date: '2026-11-20T08:00:00.000Z',
        section: { id: 2 },
        cover: { id: 11 },
        gallery: [{ id: 12 }],
        source: { vkPostId: '-1_2' },
      },
    ]

    const res = await deliver({ ...validPost, images: [] })
    expect(res.status).toBe(200)

    const data = update.mock.calls[0][0].data
    expect(data.cover).toBeNull()
    expect(data.gallery).toEqual([])

    // Прежние файлы освобождаются: картинок у поста больше нет.
    const deletedIds = remove.mock.calls.map(([args]) => (args as { id: number }).id)
    expect(deletedIds).toContain(11)
    expect(deletedIds).toContain(12)
  })

  it('неполная доставка: картинки в ТЕКСТЕ поста остаются прежние', async () => {
    // Причина (промт КАРМАНА #526). Правило «список картинок поста —
    // целое» (#492) жило в полях «обложка» и «галерея», а картинки в ТЕКСТЕ —
    // тоже картинки поста (upload-узлы). Маршрут пересобирал текст из НОВЫХ
    // (частично доставленных) файлов, а потом освобождал их как «не дошедшие
    // до поста»: FK обнулял upload-узел, и картинки в тексте МОЛЧА пропадали —
    // ровно то, что обещание #492 запрещало.
    byVkPostId = [
      {
        id: 5,
        _status: 'draft',
        date: '2026-11-20T08:00:00.000Z',
        section: { id: 2 },
        cover: { id: 11 },
        gallery: [{ id: 11 }, { id: 12 }],
        content: {
          root: {
            type: 'root',
            children: [
              { type: 'paragraph', children: [{ type: 'text', text: 'Текст' }] },
              { type: 'upload', relationTo: 'media', value: 12 },
            ],
          },
        },
        source: { vkPostId: '-1_2' },
      },
    ]
    // Вторая картинка не приезжает: ссылка протухла.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('prohukha')) throw new Error('HTTP 404')
        return new Response(Buffer.from([1, 2, 3]), {
          headers: { 'content-type': 'image/jpeg' },
        })
      }),
    )

    const res = await deliver({
      ...validPost,
      images: ['https://cdn.test/a.jpg', 'https://cdn.test/prohukha.jpg'],
    })
    expect(res.status).toBe(200)

    const data = update.mock.calls[0][0].data
    // Текст ссылается на ПРЕЖНЮЮ картинку (12), а не на новый файл (20),
    // который доставка освободит.
    const content = data.content as {
      root: { children: { type?: string; value?: number }[] }
    }
    const uploads = content.root.children.filter((n) => n.type === 'upload')
    expect(uploads.map((u) => u.value)).toEqual([12])
    expect(uploads.map((u) => u.value)).not.toContain(20)
  })

  it('полная доставка: список картинок поста заменяется целиком', async () => {
    byVkPostId = [
      {
        id: 5,
        _status: 'draft',
        date: '2026-11-20T08:00:00.000Z',
        section: { id: 2 },
        cover: { id: 11 },
        gallery: [{ id: 12 }],
        source: { vkPostId: '-1_2' },
      },
    ]

    await deliver({ ...validPost, images: ['https://cdn.test/a.jpg'] })

    const data = update.mock.calls[0][0].data
    expect(data.cover).toBe(20)
    expect(data.gallery).toEqual([20])
  })

  it('проверка ссылок смотрит и в черновики: файл из несохранённой правки не удаляется', async () => {
    // У постов и страниц есть черновики. Если смотреть только опубликованные
    // версии, картинка из несохранённой правки выглядит свободной — и файл
    // удалился бы под рукой редактора (FK — set null, то есть молча).
    byVkPostId = [
      {
        id: 5,
        _status: 'draft',
        date: '2026-11-20T08:00:00.000Z',
        section: { id: 2 },
        cover: { id: 11 },
        gallery: [],
        source: { vkPostId: '-1_2' },
      },
    ]

    await deliver({ ...validPost, images: ['https://cdn.test/a.jpg'] })

    const pageQueries = find.mock.calls
      .map(([args]) => args as { collection?: string; draft?: boolean })
      .filter((args) => args.collection === 'pages')
    expect(pageQueries.length).toBeGreaterThan(0)
    for (const query of pageQueries) expect(query.draft).toBe(true)

    const postQueries = find.mock.calls
      .map(([args]) => args as { collection?: string; draft?: boolean })
      .filter((args) => args.collection === 'posts' && args.draft !== undefined)
    for (const query of postQueries) expect(query.draft).toBe(true)
  })

  it('дубль по заголовку в другом регистре — пропускается', async () => {
    recent = [
      { id: 9, title: 'Открытие «умной» площадки', source: { vkPostId: '-9_9' } },
    ]

    const res = await deliver({
      ...validPost,
      title: 'ОТКРЫТИЕ «УМНОЙ» ПЛОЩАДКИ',
    })
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.created).toBe(false)
    expect(json.duplicateOf).toBe(9)
    expect(create).not.toHaveBeenCalled()
  })

  it('нестроковый заголовок видео не роняет доставку', async () => {
    const res = await deliver({ ...validPost, videos: [{ url: 'https://vk.com/video-1_2', title: 42 }] })
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.created).toBe(true)
    expect(json.warnings.join()).not.toContain('invalid url')
  })

  it('новый пост создаётся с датой доставки, если источник дату не прислал', async () => {
    const res = await deliver(validPost)
    expect(res.status).toBe(201)
    const data = create.mock.calls.at(-1)?.[0].data
    expect(typeof data.date).toBe('string')
    expect(data.publishedAt).toBe(data.date)
  })

  it('публикация без ключа публикации — пост остаётся черновиком', async () => {
    const res = await POST(
      new Request('https://portal.example/api/ingest/posts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-gateway-key': 'delivery-key' },
        body: JSON.stringify({ ...validPost, publish: true }),
      }),
    )
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.published).toBe(false)
    expect(json.warnings.join()).toContain('publish ignored')
  })

  it('файл, на который ссылается только ТЕКСТ чужого поста, не удаляется', async () => {
    // Причина (промт КАРМАНА #875). Правило «список картинок поста — целое»
    // (#492, #526) живёт в плане доставки, но на стороне ОСВОБОЖДЕНИЯ применялась
    // только его часть: проверка «на файл ещё кто-то ссылается» смотрела на
    // обложку и галерею, а картинки в ТЕКСТЕ поста — нет. Ссылка на картинку в
    // тексте лежит прямо в jsonb (внешнего ключа на неё нет — проверено по схеме
    // БД), поэтому удаление файла не гасило узел: картинка просто исчезала со
    // страницы, молча и без единой ошибки.
    byVkPostId = [
      {
        id: 5,
        _status: 'draft',
        date: '2026-11-20T08:00:00.000Z',
        section: { id: 2 },
        cover: { id: 13 },
        gallery: [],
        source: { vkPostId: '-1_2' },
      },
    ]
    // Чужой пост: картинка 13 — только в ТЕКСТЕ, в обложке и галерее её нет.
    referencing = [
      {
        id: 9,
        cover: null,
        gallery: [],
        content: {
          root: {
            type: 'root',
            children: [{ type: 'upload', relationTo: 'media', value: 13 }],
          },
        },
      },
    ]

    await deliver({ ...validPost, images: ['https://cdn.test/a.jpg'] })

    const deletedIds = remove.mock.calls.map(([args]) => (args as { id: number }).id)
    expect(deletedIds).not.toContain(13)
  })

  it('прежняя картинка, оставшаяся только в тексте, освобождается при полной доставке', async () => {
    // Причина (промт КАРМАНА #875). Список «что освобождаем» брался тоже не
    // полностью: только обложка + галерея. Картинка, которую редактор оставил
    // только в тексте поста, при полной доставке выпадала из текста — а её файл
    // оставался в коллекции навсегда (на проде копились осиротевшие файлы).
    byVkPostId = [
      {
        id: 5,
        _status: 'draft',
        date: '2026-11-20T08:00:00.000Z',
        section: { id: 2 },
        cover: { id: 11 },
        gallery: [{ id: 12 }],
        content: {
          root: {
            type: 'root',
            children: [{ type: 'upload', relationTo: 'media', value: 13 }],
          },
        },
        source: { vkPostId: '-1_2' },
      },
    ]
    referencing = []

    await deliver({ ...validPost, images: ['https://cdn.test/a.jpg'] })

    const deletedIds = remove.mock.calls.map(([args]) => (args as { id: number }).id)
    expect(deletedIds).toContain(13)
  })

  it('картинка, оставшаяся в непересобранном тексте, не освобождается', async () => {
    // Пост без текста и без видео пересобирать нечего — текст остаётся прежним,
    // а значит, остаются и картинки в нём. Освобождать их нельзя: они ещё
    // показываются (промт КАРМАНА #875).
    byVkPostId = [
      {
        id: 5,
        _status: 'draft',
        date: '2026-11-20T08:00:00.000Z',
        section: { id: 2 },
        cover: { id: 11 },
        gallery: [],
        content: {
          root: {
            type: 'root',
            children: [{ type: 'upload', relationTo: 'media', value: 13 }],
          },
        },
        source: { vkPostId: '-1_2' },
      },
    ]
    referencing = []

    await deliver({ vkPostId: '-1_2', sourceUrl: 'https://vk.com/wall-1_2', images: [] })

    const deletedIds = remove.mock.calls.map(([args]) => (args as { id: number }).id)
    expect(deletedIds).not.toContain(13)
  })
})
