import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { beforeEach, describe, expect, it, vi } from 'vitest'

// Приём контента: POST /api/ingest/posts — доставка от шлюза ВК в портал.
//
// Проверки по следам находок промта КАРМАНА #412 (разбор:
// docs/brain/sessions/2026-12-01-prompt-412-safe-maintenance.md). Маршрут
// ходит в базу, поэтому база здесь — подставная: проверяем решения маршрута,
// а не работу Payload.
//
// ⚠️ Подставная база обязана отвечать на запросы ПО ТЕМ ЖЕ ПРАВИЛАМ, что и
// Payload (промт КАРМАНА #895). Раньше мок отдавал «ссылающиеся» посты на
// ЛЮБОЙ запрос с `where.or` — то есть на вопрос «кого этот запрос вообще
// выбирает» отвечал «всех». Из-за этого проверка ссылок на медиа проходила
// всегда: картинка, на которую ссылался ТОЛЬКО ТЕКСТ чужого поста, считалась
// занятой — и тест был зелёным при коде, который её удалял. Теперь мок
// отбирает документы по условию запроса, как это делает база.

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

// ── Подставная база ────────────────────────────────────────────────────────

type Row = {
  id: number
  title?: string | null
  _status?: string
  date?: string | null
  publishedAt?: string | null
  createdAt?: string
  section?: unknown
  cover?: unknown
  gallery?: unknown
  content?: unknown
  heroImage?: unknown
  image?: unknown
  source?: { vkPostId?: string | null } | null
}

type Tables = {
  posts: Row[]
  pages: Row[]
  banners: Row[]
}

let db: Tables = { posts: [], pages: [], banners: [] }

// id связи: связь может прийти и объектом, и самим id.
const mediaIdOf = (value: unknown): number | undefined => {
  if (typeof value === 'number') return value
  if (value && typeof value === 'object' && 'id' in value) {
    const id = (value as { id?: unknown }).id
    if (typeof id === 'number') return id
  }
  return undefined
}

const galleryIdsOf = (value: unknown): number[] => {
  if (!Array.isArray(value)) return []
  return value
    .map(mediaIdOf)
    .filter((id): id is number => id !== undefined)
}

// Совпадение с `where.or`: [{cover: {equals: 11}}, {gallery: {equals: 12}}].
const matchesOr = (row: Row, or: unknown): boolean => {
  if (!Array.isArray(or)) return false
  return or.some((clause) => {
    if (!clause || typeof clause !== 'object') return false
    for (const [field, condition] of Object.entries(clause as Record<string, unknown>)) {
      const equals = (condition as { equals?: unknown } | undefined)?.equals
      if (typeof equals !== 'number') continue
      if (field === 'cover' && mediaIdOf(row.cover) === equals) return true
      if (field === 'gallery' && galleryIdsOf(row.gallery).includes(equals)) return true
      if (field === 'heroImage' && mediaIdOf(row.heroImage) === equals) return true
      if (field === 'image' && mediaIdOf(row.image) === equals) return true
    }
    return false
  })
}

// Совпадение с остальными условиями, которые использует маршрут.
const matches = (row: Row, where?: Record<string, unknown>): boolean => {
  if (!where) return true
  const byVkPostId = where['source.vkPostId'] as { equals?: string } | undefined
  if (byVkPostId) {
    return row.source?.vkPostId === byVkPostId.equals
  }
  const createdAt = where.createdAt as { greater_than?: string } | undefined
  if (createdAt) {
    return Boolean(row.createdAt && createdAt.greater_than && row.createdAt > createdAt.greater_than)
  }
  const content = where.content as { exists?: boolean } | undefined
  if (content?.exists === true) {
    return row.content !== null && row.content !== undefined
  }
  if (where.or) return matchesOr(row, where.or)
  return true
}

const setupFind = () => {
  find.mockImplementation(
    async ({
      collection,
      where,
      page,
      limit,
      sort,
    }: {
      collection: string
      where?: Record<string, unknown>
      page?: number
      limit?: number
      sort?: string
    }) => {
      if (collection === 'sections') return { docs: [], totalPages: 1 }
      const table = (db as unknown as Record<string, Row[]>)[collection] ?? []
      const matched = table.filter((row) => matches(row, where))
      // Сортировка — как в базе: «-createdAt» = новые первыми. Подставная база
      // обязана отвечать по тем же правилам, что и Payload (см. начало файла):
      // без сортировки скан дублей видел бы посты в случайном порядке, и
      // «потолок скана» нельзя было бы воспроизвести.
      const sorted =
        sort === '-createdAt'
          ? [...matched].sort((a, b) =>
              (b.createdAt ?? '').localeCompare(a.createdAt ?? ''),
            )
          : matched
      const size = limit ?? sorted.length ?? 0
      const start = ((page ?? 1) - 1) * size
      return {
        docs: sorted.slice(start, start + size),
        totalPages: Math.max(1, Math.ceil(sorted.length / Math.max(size, 1))),
      }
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

// Поле даты в Payload проверяется САМИМ Payload на записи: значение, которое
// не берёт `Date.parse`, отвергается («notValidDate»). Подставная база
// обязана отвечать по тем же правилам (см. начало файла) — иначе отказ поля
// на границе доставки не виден, и проверка ниже проходит на коде, который
// роняет доставку.
const assertPayloadAcceptsDates = (data: { date?: unknown; publishedAt?: unknown }): void => {
  for (const value of [data?.date, data?.publishedAt]) {
    if (typeof value === 'string' && value !== '' && Number.isNaN(Date.parse(value))) {
      throw new Error(`Invalid date: ${value}`)
    }
  }
}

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
    db = { posts: [], pages: [], banners: [] }
    setupFind()
    create.mockImplementation(
      async ({ collection, data }: { collection: string; data?: { date?: unknown } }) => {
        if (collection === 'media') return { id: 20 }
        assertPayloadAcceptsDates(data ?? {})
        return { id: 77 }
      },
    )
    // Обновление поста меняет документ в базе: `undefined` — «поле не
    // передано» (Payload берёт прежнее значение), `null` — «снять поле».
    update.mockImplementation(async ({ id, data }: { id: number; data: Row }) => {
      assertPayloadAcceptsDates(data)
      const doc = db.posts.find((p) => p.id === id)
      if (doc) {
        if (data.cover !== undefined) doc.cover = data.cover
        if (data.gallery !== undefined) doc.gallery = data.gallery
        if (data.content !== undefined) doc.content = data.content
        if (data.title !== undefined) doc.title = data.title
      }
      return { id }
    })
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

  it('тело доставки — не объект: 400, а не падение маршрута', async () => {
    // Причина (промт КАРМАНА #1311). `request.json()` на теле «null»
    // возвращает null — это валидный JSON, — и разбор тела не падал. Падало
    // чтение поля: `body.vkPostId` на null бросает TypeError, и маршрут
    // отвечал 500 на необработанный край. То есть битая доставка выглядела
    // как «сервер сломался», а не как «не то тело».
    for (const body of ['null', '[]', '"текст"', '42']) {
      const res = await POST(
        new Request('https://portal.example/api/ingest/posts', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-gateway-key': 'delivery-key' },
          body,
        }),
      )
      expect(res.status).toBe(400)
    }
    expect(create).not.toHaveBeenCalled()
  })

  it('ссылка на оригинал не с http-схемой — 400, а не ссылка в href на сайте', async () => {
    // Значение sourceUrl уходит в href карточки новости и в JSON-LD.
    const res = await deliver({ ...validPost, sourceUrl: 'javascript:alert(1)' })
    expect(res.status).toBe(400)
    expect(create).not.toHaveBeenCalled()
  })

  it('непригодная дата — 400 с внятной причиной, а не падение доставки', async () => {
    // Причина (промт КАРМАНА #1404). Дата новости и дата публикации приходят
    // от источника (шлюз Сарафана) — то есть ИЗВНЕ — и уходят в поля дат
    // документа. Проверки на границе не было: дату проверял уже Payload, на
    // записи, и отказ приходил непойманным исключением — маршрут доставки его
    // не ловит. То есть публичная граница отвечала 500 («сервер сломался»),
    // новость терялась (пост не создан), и причина не была видна ни
    // оператору, ни шлюзу.
    //
    // Тот же класс, что закрыт для sourceUrl в этом же маршруте.
    for (const body of [
      { ...validPost, date: 'вчера' },
      { ...validPost, date: '2026-13-45' },
      { ...validPost, date: '   ' },
      { ...validPost, publishedAt: 'не дата' },
    ]) {
      const res = await deliver(body)
      expect(res.status).toBe(400)
      expect(create).not.toHaveBeenCalled()
    }
  })

  it('пригодная дата — доставка как прежде: пост создан с этой датой', async () => {
    const res = await deliver({ ...validPost, date: '2026-12-01T10:00:00.000Z' })
    expect(res.status).toBe(201)
    const data = create.mock.calls[0][0].data
    expect(data.date).toBe('2026-12-01T10:00:00.000Z')
  })

  it('пустая дата — это «даты нет», а не отказ (прежнее поведение)', async () => {
    const res = await deliver({ ...validPost, date: '' })
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.warnings.join()).toContain('date missing')
  })

  it('повторная доставка без даты сохраняет прежние даты поста', async () => {
    db.posts = [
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
    db.posts = [
      {
        id: 5,
        _status: 'draft',
        date: '2026-11-20T08:00:00.000Z',
        section: { id: 2 },
        cover: { id: 11 },
        gallery: [{ id: 12 }],
        source: { vkPostId: '-1_2' },
      },
      // На картинку 12 ссылается другой пост — удалять её нельзя.
      { id: 9, cover: null, gallery: [{ id: 12 }] },
    ]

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
    db.posts = [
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

    // Прежние картинки остаются у поста: поля не трогаем (undefined — «поле
    // не передано», Payload берёт прежнее значение).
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

  it('новый пост при неполной доставке: журнал говорит, что остались ДОВЕЗЁННЫЕ картинки', async () => {
    // Причина (промт КАРМАНА #1295). Предупреждение стояло одно на оба случая:
    // «previous pictures kept» — «остались прежние картинки». Для поста, который
    // УЖЕ есть, это правда; для НОВОГО поста прежних картинок нет — там
    // «остались» довезённые, то есть у нового поста НЕПОЛНЫЙ список картинок.
    //
    // Значит, журнал доставки врал: оператор (и шлюз Сарафана) читал
    // «остались прежние» и не видел, что у нового поста картинок меньше, чем
    // прислал источник.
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
    expect(res.status).toBe(201)

    const json = await res.json()
    const warning = json.warnings.join()
    expect(warning).toContain('images incomplete')
    // Прежних картинок у нового поста нет — и журнал не должен говорить, что
    // они «остались».
    expect(warning).not.toContain('previous pictures kept')
    expect(warning).toContain('the new post keeps the delivered pictures')
  })

  it('входящий список картинок ограничен потолком, лишнее — одной строкой в журнал', async () => {
    // Причина (промт КАРМАНА #1361). Правило «входящий список ограничен»
    // было написано дважды: для видео — в библиотеке, для картинок — в маршруте.
    // Копия картинок не была покрыта ни одной проверкой: предупреждение
    // «images truncated to 10» не проверял никто, и работа маршрута (сколько
    // картинок скачано) зависела от размера присланного списка.
    //
    // Теперь правило одно (`lib/ingest.ts::capIncomingList`), и оно видно
    // снаружи: список режется ДО скачивания, лишнее — одной строкой в журнал.
    const fetched: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetched.push(String(url))
        return new Response(Buffer.from([1, 2, 3]), {
          headers: { 'content-type': 'image/jpeg' },
        })
      }),
    )

    const res = await deliver({
      ...validPost,
      images: Array.from({ length: 12 }, (_, i) => `https://cdn.test/${i}.jpg`),
    })
    expect(res.status).toBe(201)

    const json = await res.json()
    expect(json.warnings.join()).toContain('images truncated to 10')
    // Скачаны только первые десять: лишние до прогона не доходят вовсе.
    expect(fetched).toHaveLength(10)
  })

  it('источник прямо сказал «без картинок» — обложка и галерея снимаются', async () => {    // Раньше обложка и галерея снимались «undefined» — а для Payload это «поле
    // не передано», то есть прежнее значение. Ссылка оставалась на файлы,
    // которые освобождались, — картинка исчезала с чужого места молча (FK).
    db.posts = [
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
    db.posts = [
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

  it('неполная доставка БЕЗ текста: содержимое поста не пересобирается', async () => {
    // Причина (промт КАРМАНА #1481). Условие «пересобирать ли текст поста» было
    // «текст || видео || картинки для текста» — то есть пересборка шла и когда
    // доставка не принесла ни текста, ни видео. Но `buildContent` кладёт картинки
    // МЕЖДУ АБЗАЦЕВ: без текста вставить их некуда, и сборка из пустого текста
    // даёт ПУСТЫЙ документ. То есть прежний текст новости и прежние картинки в
    // тексте ПЕРЕЗАПИСЫВАЛИСЬ ПУСТЫМ — молча, без ошибки, — а их файлы оставались
    // (маршрут считал, что они «ещё показываются»). Ровно то, что обещание
    // «список картинок поста — целое» (#492, #526) запрещает.
    db.posts = [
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
              { type: 'paragraph', children: [{ type: 'text', text: 'Прежний текст' }] },
              { type: 'upload', relationTo: 'media', value: 12 },
            ],
          },
        },
        source: { vkPostId: '-1_2' },
      },
    ]
    // Вторая картинка не приезжает: ссылка протухла → план «оставить».
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('prohukha')) throw new Error('HTTP 404')
        return new Response(Buffer.from([1, 2, 3]), {
          headers: { 'content-type': 'image/jpeg' },
        })
      }),
    )

    // Доставка без ТЕКСТА (заголовок есть — иначе доставка отвергнута).
    const res = await deliver({
      vkPostId: '-1_2',
      sourceUrl: 'https://vk.com/wall-1_2',
      title: 'Заголовок',
      images: ['https://cdn.test/a.jpg', 'https://cdn.test/prohukha.jpg'],
    })
    expect(res.status).toBe(200)

    const data = update.mock.calls[0][0].data
    // Содержимое не тронуто: «поле не передано» — Payload берёт прежнее.
    expect(data.content).toBeUndefined()
    // Файл прежней картинки ТЕКСТА остаётся: она ещё показывается.
    const deletedIds = remove.mock.calls.map(([args]) => (args as { id: number }).id)
    expect(deletedIds).not.toContain(12)
  })

  it('отказ записи поста — внятный ответ, и файлы доставки не осиротевают', async () => {
    // Причина (промт КАРМАНА #1481). Запись поста была единственным местом
    // маршрута без обработки отказа: ошибка записи уходила непойманным
    // исключением — публичная граница отвечала «сервер сломался» без причины,
    // новость терялась, и ни оператор, ни шлюз не видели, что произошло.
    // Ровно тот класс, что закрыт в промте КАРМАНА #1404 для непригодной даты.
    create.mockImplementation(async ({ collection }: { collection: string }) => {
      if (collection === 'media') return { id: 20 }
      throw new Error('ECONNREFUSED 127.0.0.1:5432')
    })

    const res = await deliver({ ...validPost, images: ['https://cdn.test/a.jpg'] })
    expect(res.status).toBe(500)
    // Причина — в журнале (оператор её видит), а не в ответе (детали наружу не
    // выдаём).
    expect(logger.error).toHaveBeenCalled()
    const body = (await res.json()) as { error?: string }
    expect(body.error).toBe('post write failed')
    expect(JSON.stringify(body)).not.toContain('ECONNREFUSED')
    // Файл доставки освобождён: пост не записан, на файл никто не ссылается.
    const deletedIds = remove.mock.calls.map(([args]) => (args as { id: number }).id)
    expect(deletedIds).toContain(20)
  })

  it('отказ валидации при записи — 400, а не «сервер сломался»', async () => {
    create.mockImplementation(async ({ collection }: { collection: string }) => {
      if (collection === 'media') return { id: 20 }
      const error = new Error('Invalid date: 2026-13-45') as Error & { status?: number }
      error.status = 400
      throw error
    })

    const res = await deliver({ ...validPost, images: ['https://cdn.test/a.jpg'] })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error?: string }
    expect(body.error).toBe('post rejected by validation')
  })

  it('полная доставка: список картинок поста заменяется целиком', async () => {
    db.posts = [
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
    db.posts = [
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
    // Дата — относительно «сейчас»: окно скана дублей неделя, и дата,
    // «зашитая» в тест, однажды вышла бы за его край (тест краснел бы сам по
    // себе, без всякой поломки).
    db.posts = [
      {
        id: 9,
        title: 'Открытие «умной» площадки',
        createdAt: new Date(Date.now() - 3_600_000).toISOString(),
        source: { vkPostId: '-9_9' },
      },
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

  it('дубль не теряется за пределом первой страницы скана', async () => {
    // Причина (промт КАРМАНА #1160). Скан дублей по заголовку читал посты
    // ОДНИМ запросом с молчаливым потолком `limit: 200`: посты за пределом
    // просто не попадали в скан, то есть дубль (одна и та же новость от
    // другого паблика) переставал ловиться — тихо, без единой ошибки. Ровно
    // тот класс, что проект закрывал для рубрик (#928) и баннеров (#963):
    // правило «выборка берётся целиком, постранично» — одно на проект
    // (lib/pagination.ts), а до скана дублей оно не доехало.
    const now = Date.now()
    // 520 постов — больше одной страницы (PAGE_SIZE = 500).
    const filler = Array.from({ length: 520 }, (_, i) => ({
      id: 1000 + i,
      title: `Новость ${i}`,
      createdAt: new Date(now - (i + 1) * 60_000).toISOString(),
      source: { vkPostId: `-f${i}_1` },
    }))
    // Дубль — самый старый в окне: сортировка «-createdAt» уводит его в конец.
    const dup = {
      id: 9,
      title: 'Открытие «умной» площадки',
      createdAt: new Date(now - 521 * 60_000).toISOString(),
      source: { vkPostId: '-9_9' },
    }
    db.posts = [...filler, dup]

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

  it('пробельный ключ доставки — «не задан»: 503, а не поиск ключа (401)', async () => {
    // Причина (промт КАРМАНА #1134). «Значение задано?» спрашивалось здесь
    // своими словами («значение есть»), а канон проекта (lib/envValue.ts) —
    // пустое или ПРОБЕЛЬНОЕ значение «не задано». Пробельный ключ доставки
    // считался настроенным: маршрут отвечал 401 («нет ключа») вместо 503
    // («доставка не настроена»), то есть искал ключ там, где его нет.
    //
    // Само правило «значение задано» для обоих ключей проверяется у модуля
    // (lib/ingestKeys.test.ts) — там видно и пробельное значение.
    vi.stubEnv('GATEWAY_KEY_VMALMYZHE', '   ')

    const res = await POST(
      new Request('https://portal.example/api/ingest/posts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-gateway-key': '   ' },
        body: JSON.stringify(validPost),
      }),
    )

    expect(res.status).toBe(503)
    expect(create).not.toHaveBeenCalled()
  })

  it('файл, на который ссылается только ТЕКСТ чужого поста, не удаляется', async () => {
    // Причина (промт КАРМАНА #875 и #895). Правило «список картинок поста —
    // целое» (#492, #526) живёт в плане доставки, но на стороне ОСВОБОЖДЕНИЯ
    // применялась только его часть: проверка «на файл ещё кто-то ссылается»
    // выбирала посты по обложке и галерее, а картинки в ТЕКСТЕ поста — нет.
    // Ссылка на картинку в тексте лежит прямо в jsonb (внешнего ключа на неё
    // нет), поэтому удаление файла не гасило узел: картинка просто исчезала со
    // страницы, молча и без единой ошибки.
    //
    // Именно этот тест раньше был ЗЕЛЁНЫМ на сломанном коде: подставная база
    // отдавала «ссылающийся» пост на любой запрос с where.or, то есть
    // отвечала на вопрос «кого этот запрос выбирает» — «всех».
    db.posts = [
      {
        id: 5,
        _status: 'draft',
        date: '2026-11-20T08:00:00.000Z',
        section: { id: 2 },
        cover: { id: 13 },
        gallery: [],
        source: { vkPostId: '-1_2' },
      },
      // Чужой пост: картинка 13 — только в ТЕКСТЕ, в обложке и галерее её нет.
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

  it('файл, на который ссылается только ТЕКСТ чужой страницы, не удаляется', async () => {
    // То же правило — для статических страниц: картинка в тексте страницы не
    // защищена внешним ключом, и её исчезновение выглядит так же тихо.
    db.posts = [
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
    db.pages = [
      {
        id: 3,
        heroImage: null,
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
    db.posts = [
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

    await deliver({ ...validPost, images: ['https://cdn.test/a.jpg'] })

    const deletedIds = remove.mock.calls.map(([args]) => (args as { id: number }).id)
    expect(deletedIds).toContain(13)
  })

  it('картинка, оставшаяся в непересобранном тексте, не освобождается', async () => {
    // Пост без текста и без видео пересобирать нечего — текст остаётся прежним,
    // а значит, остаются и картинки в нём. Освобождать их нельзя: они ещё
    // показываются (промт КАРМАНА #875).
    db.posts = [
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

    await deliver({ vkPostId: '-1_2', sourceUrl: 'https://vk.com/wall-1_2', images: [] })

    const deletedIds = remove.mock.calls.map(([args]) => (args as { id: number }).id)
    expect(deletedIds).not.toContain(13)
  })
})

// Правило «удалить файл картинки» — одно место на проект (промт КАРМАНА #963).
//
// Причина. Правило было написано ДВАЖДЫ в одном маршруте: в ветке «освобождение
// заменённых файлов» и в ветке «доставка неполная, довезенные файлы в пост не
// пошли». Копия копии: правка в одной ветке не доезжала до другой (например,
// «файл удалился — предупреждение в ответе» можно было поменять в одной и
// забыть про другую). Теперь правило одно, а сканер не даёт появиться второй
// копии.

const srcDir = fileURLToPath(new URL('../../../../', import.meta.url))

/** Все исходники проекта (без тестов) — рекурсивно по дереву `src`. */
const collectSources = (dir: string): string[] => {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = `${dir}/${entry.name}`
    if (entry.isDirectory()) {
      out.push(...collectSources(full))
      continue
    }
    if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.tsx')) continue
    if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.test.tsx')) continue
    out.push(full)
  }
  return out
}

const relative = (file: string): string =>
  file
    .slice(srcDir.length)
    .replace(/\\/g, '/')
    .replace(/^\//, '')

/** Код (без комментариев): сканер ищет правило, а не упоминание о нём. */
const codeOf = (file: string): string =>
  readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim()
      return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*')
    })
    .join('\n')

describe('удаление файла картинки — одно место на проект', () => {
  it('правило удаления файла написано в проекте ровно один раз', () => {
    const places = collectSources(srcDir)
      .map((file) => ({
        file: relative(file),
        count: codeOf(file).split("delete({ collection: 'media'").length - 1,
      }))
      .filter((entry) => entry.count > 0)

    expect(places).toEqual([{ file: 'app/api/ingest/posts/route.ts', count: 1 }])
  })
})

// Секреты конвейера доставки — ОДНО место на портал (промт КАРМАНА #1134).
//
// Причина. Правило «значение задано?» спрашивалось в маршруте доставки своими
// словами («значение есть»), а канон проекта (`lib/envValue.ts`) — пустое или
// ПРОБЕЛЬНОЕ значение «не задано». Пробельный ключ публикации считался
// рабочим, то есть право публикации обходилось ключом из одних пробелов.
//
// Теперь чтение обоих ключей живёт в `lib/ingestKeys.ts` (и спрашивает
// канон), а маршрут берёт значение оттуда. Признак копии — прямой read
// `process.env.<КЛЮЧ>`: своим местом остаётся одно.
const INGEST_SECRET_MARKERS = [
  'process.env.GATEWAY_KEY_VMALMYZHE',
  'process.env.INGEST_PUBLISH_KEY',
]

describe('правило «секреты доставки читаются в одном месте» — одно место', () => {
  it('прямой read ключей доставки — только в своём месте', () => {
    const offenders = collectSources(srcDir).filter((file) => {
      const code = codeOf(file)
      return INGEST_SECRET_MARKERS.some((marker) => code.includes(marker))
    })

    expect(offenders.map(relative)).toEqual(['lib/ingestKeys.ts'])
  })
})
