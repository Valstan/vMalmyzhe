import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  asText,
  buildContent,
  buildPostData,
  capIncomingList,
  contentMediaIds,
  fetchImage,
  findDuplicateByTitle,
  hasInlineMedia,
  imageExtensionFor,
  isHttpUrl,
  isParseableDate,
  MAX_VIDEOS,
  normalizeTitle,
  normalizeVideos,
  planMediaDelivery,
  postMediaIds,
  resolvePostDate,
  secretMatches,
  selectStaleMediaIds,
  titleFromText,
} from './ingest'

// Дерево исходников портала — для сканера копий (обход lexical-дерева).
const srcDir = fileURLToPath(new URL('..', import.meta.url))

const walk = (dir: string): string[] => {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = `${dir}${entry.name}`
    if (entry.isDirectory()) found.push(...walk(`${full}/`))
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) found.push(full)
  }
  return found
}

// Тесты написаны по следам двух багов, доехавших до прода 2026-08-03 через
// полностью зелёные lint и typecheck (ревизия гейтов #104). Каждый блок ниже —
// не «покрытие ради покрытия», а конкретная поломка, которую гейт не поймал.
// Позже добавлены блоки по промту КАРМАНА #412 — обслуживание контура приёма
// (разбор: docs/brain/sessions/2026-12-01-prompt-412-safe-maintenance.md).

const base = {
  title: 'Заголовок',
  text: 'Первый абзац.\nВторой абзац.',
  vkPostId: '-1_2',
  sourceUrl: 'https://vk.com/wall-1_2',
  videos: [],
  mediaIds: [],
}

describe('публикация: _status, а не только draft', () => {
  // Баг №1: `payload.create({ draft: false })` НЕ публикует — при
  // versions.drafts состояние берётся из data._status. Пост молча оставался
  // черновиком при HTTP 201, публичный API отдавал totalDocs: 0.
  it('publish=true проставляет _status: published', () => {
    const data = buildPostData({ ...base, publish: true })
    expect(data._status).toBe('published')
  })

  it('publish=false не проставляет _status вовсе — остаётся черновик', () => {
    const data = buildPostData({ ...base, publish: false })
    expect(data).not.toHaveProperty('_status')
  })
})

describe('право публиковать отделено от права присылать', () => {
  // Баг №2: флаг publish принимался у любого держателя ключа доставки —
  // общий ключ доказывает «я шлюз», а не «мне можно публиковать» (#107).
  it('пустой заголовок не даёт права', () => {
    expect(secretMatches('', 'настоящий-секрет')).toBe(false)
  })

  it('неверный секрет не даёт права', () => {
    expect(secretMatches('подделка', 'настоящий-секрет')).toBe(false)
  })

  it('ненастроенный секрет на сервере не даёт права никому', () => {
    // Иначе пустой env превратился бы в «пускать всех».
    expect(secretMatches('что угодно', undefined)).toBe(false)
    expect(secretMatches('', undefined)).toBe(false)
  })

  it('верный секрет даёт право', () => {
    expect(secretMatches('настоящий-секрет', 'настоящий-секрет')).toBe(true)
  })
})

describe('даты: публикуем датой оригинала, а не сегодняшней', () => {
  const date = '2026-07-31T09:20:00.000Z'

  it('publishedAt берётся из присланного значения', () => {
    const data = buildPostData({ ...base, publish: true, date, publishedAt: date })
    expect(data.publishedAt).toBe(date)
    expect(data.date).toBe(date)
  })

  it('без publishedAt подставляется дата новости, а не «сегодня»', () => {
    // Пусто → хук populatePublishedAt проставил бы текущую дату, и новость
    // трёхдневной давности выглядела бы свежей.
    const data = buildPostData({ ...base, publish: true, date })
    expect(data.publishedAt).toBe(date)
  })
})

describe('видео', () => {
  it('ссылка на плеер становится узлом link, который умеет рендерить RichText', () => {
    const content = buildContent('Текст.', [{ url: 'https://vk.com/video-1_2', title: 'Ролик' }])
    const nodes = content.root.children
    const last = nodes.at(-1) as unknown as {
      children: { type: string; fields?: { url?: string } }[]
    }
    const link = last.children.find((c) => c.type === 'link')
    expect(link?.fields?.url).toBe('https://vk.com/video-1_2')
  })

  it('абзацы текста сохраняются и видео идёт после них', () => {
    const content = buildContent('Раз.\nДва.', [{ url: 'https://vk.com/video-1_2' }])
    expect(content.root.children).toHaveLength(3)
  })

  it('мусорные ссылки отбрасываются с предупреждением, а не роняют импорт', () => {
    const warnings: string[] = []
    const videos = normalizeVideos(['не-ссылка', 'https://vk.com/video-1_2'], warnings)
    expect(videos).toHaveLength(1)
    expect(warnings[0]).toContain('invalid url')
  })

  it('число видео ограничено', () => {
    const warnings: string[] = []
    const many = Array.from({ length: 9 }, (_, i) => `https://vk.com/video-1_${i}`)
    expect(normalizeVideos(many, warnings)).toHaveLength(5)
    expect(warnings.join()).toContain('truncated')
  })

  it('входящий список видео ограничен: журнал доставки не растёт с его размером', () => {
    // Причина (промт КАРМАНА #1338). Потолок «входящий список ограничен»
    // доезжал до картинок (маршрут режет список ДО обработки), а до видео — нет:
    // список разбирался ЦЕЛИКОМ, и каждая отброшенная запись писалась в
    // журнал доставки отдельной строкой. То есть работа и тело ответа на
    // публичной границе доставки зависели от размера присланного списка.
    //
    // Правило теперь одно: из доставки берём не больше пяти записей, лишние —
    // одной строкой в журнал (ровно как у картинок).
    const small: string[] = []
    const big: string[] = []
    const ten = Array.from({ length: 10 }, () => 'не-ссылка')
    const thousand = Array.from({ length: 1000 }, () => 'не-ссылка')

    expect(normalizeVideos(ten, small)).toHaveLength(0)
    expect(normalizeVideos(thousand, big)).toHaveLength(0)

    // Журнал не растёт вслед за списком — и называет обрезку.
    expect(big.length).toBe(small.length)
    expect(big.join()).toContain('truncated')
  })

  it('нестроковый заголовок видео не роняет доставку', () => {
    // Заголовок приходит от источника и может оказаться числом: `title?.trim()`
    // на числе — TypeError, то есть терялась вся новость, а не один ролик.
    const warnings: string[] = []
    const videos = normalizeVideos([{ url: 'https://vk.com/video-1_2', title: 42 }], warnings)
    expect(videos).toHaveLength(1)
    expect(videos[0].title).toBeUndefined()
    expect(warnings).toHaveLength(0)
  })
})

describe('медиа не перетекают между новостями', () => {
  it('обложка — первый файл своего поста, галерея — ровно его список', () => {
    const data = buildPostData({ ...base, publish: true, mediaIds: [11, 12, 13] })
    expect(data.cover).toBe(11)
    expect(data.gallery).toEqual([11, 12, 13])
  })

  it('без медиа поля пустые, а не унаследованные', () => {
    const data = buildPostData({ ...base, publish: true })
    expect(data.cover).toBeUndefined()
    expect(data.gallery).toBeUndefined()
  })
})

describe('картинки встраиваются в текст, а не копятся в конце (заказ владельца 05.08)', () => {
  it('в текст встраиваются именно переданные медиа (обложка в текст не идёт)', () => {
    // Третий аргумент buildContent — это картинки В ТЕКСТЕ (промт КАРМАНА
    // #526). Раньше он был полным списком, и «первая — обложка» решалось
    // ПОЗИЦИЕЙ, а не правилом; из-за этого правило «список картинок поста —
    // целое» нельзя было распространить на текст.
    const content = buildContent('Раз.\nДва.', [], [12, 13])
    const nodes = content.root.children
    // абзац, upload(12), абзац, upload(13)
    expect(nodes.map((n) => n.type)).toEqual(['paragraph', 'upload', 'paragraph', 'upload'])
    const uploads = nodes.filter((n) => n.type === 'upload') as unknown as { value: number }[]
    expect(uploads.map((u) => u.value)).toEqual([12, 13])
  })

  it('картинки распределяются между абзацами равномерно', () => {
    const content = buildContent('Один.\nДва.\nТри.', [], [12, 13])
    const nodes = content.root.children
    expect(nodes.map((n) => n.type)).toEqual([
      'paragraph',
      'upload',
      'paragraph',
      'upload',
      'paragraph',
    ])
  })

  it('одно фото (только обложка) — upload-узлов в тексте нет', () => {
    const content = buildContent('Текст.', [], [])
    expect(content.root.children.map((n) => n.type)).toEqual(['paragraph'])
  })

  it('обложка в текст не дублируется: buildPostData сам решает, что в текст', () => {
    const data = buildPostData({ ...base, publish: true, mediaIds: [11, 12] })
    const content = data.content as {
      root: { children: { type?: string; value?: number }[] }
    }
    const uploads = content.root.children.filter((n) => n.type === 'upload')
    expect(uploads.map((u) => u.value)).toEqual([12])
  })
})

// Содержимое поста — часть «списка картинок поста» (промт КАРМАНА #1481).
//
// Что было. Условие «пересобирать ли текст поста» было
// «text || videos || inlineMediaIds» — то есть пересборка шла и когда доставка
// не принесла НИ ТЕКСТА, НИ ВИДЕО, а принесла только картинки для текста. Но
// `buildContent` кладёт картинки МЕЖДУ АБЗАЦЕВ: без текста вставить их некуда,
// и сборка из пустого текста даёт ПУСТЫЙ документ. То есть прежнее содержимое
// поста (текст новости и картинки в нём) перезаписывалось ПУСТЫМ — молча, без
// ошибки, — а файлы прежних картинок текста оставались (маршрут считал, что они
// «ещё показываются»). Ровно то, что обещание «список картинок поста — целое»
// (#492, #526) запрещает.
describe('содержимое поста не пересобирается, если пересобирать нечего', () => {
  it('доставка без текста и видео — содержимое прежнее, а не пустое', () => {
    const data = buildPostData({
      ...base,
      text: '',
      publish: true,
      mediaIds: [11, 12],
      inlineMediaIds: [12],
      keepPreviousContent: true,
    })
    // undefined — «поле не передано»: Payload берёт прежнее значение.
    expect(data.content).toBeUndefined()
  })

  it('без этого признака содержимое собирается как прежде (условие прежнее)', () => {
    // Сборка из пустого текста даёт пустой документ — и это видно явно:
    // прежние картинки в тексте выпадают, а текст пропадает.
    const data = buildPostData({
      ...base,
      text: '',
      publish: true,
      mediaIds: [11, 12],
      inlineMediaIds: [12],
    })
    const content = data.content as {
      root: { children: { type?: string; value?: number }[] }
    }
    expect(content.root.children).toEqual([])
  })

  it('с текстом доставки содержимое пересобирается — признак ставит только маршрут', () => {
    // Признак «пересобирать нечего» ставит только маршрут доставки и только
    // для неполной доставки без текста и видео. Если текст пришёл — содержимое
    // пересобирается (текст новый, картинки прежние — правило #526).
    const data = buildPostData({
      ...base,
      publish: true,
      mediaIds: [11, 12],
      inlineMediaIds: [12],
    })
    const content = data.content as {
      root: { children: { type?: string; value?: number }[] }
    }
    const uploads = content.root.children.filter((n) => n.type === 'upload')
    expect(uploads.map((u) => u.value)).toEqual([12])
    expect(content.root.children.map((n) => n.type)).toContain('paragraph')
  })
})

describe('дата без даты: запасное значение — момент доставки (12.09: 379 черновиков с null)', () => {
  const now = '2026-09-12T16:20:00.000Z'
  it('присланная дата важнее запасной', () => {
    expect(resolvePostDate('2026-09-01T00:00:00.000Z', undefined, now)).toBe(
      '2026-09-01T00:00:00.000Z',
    )
  })
  it('без даты — момент доставки, и он же уходит в publishedAt', () => {
    const data = buildPostData({ ...base, publish: true, nowIso: now })
    expect(data.date).toBe(now)
    expect(data.publishedAt).toBe(now)
  })
  it('без даты и без nowIso — как раньше, поле пустое (совместимость)', () => {
    expect(buildPostData({ ...base, publish: true }).date).toBeUndefined()
  })
})

describe('повторная доставка: дата новости не «свежеет» (промт #412)', () => {
  // Источник (шлюз Сарафана) дату обычно не присылает, и запасной датой
  // становился момент доставки. Каждая передоставка делала новость свежей и
  // сдвигала её в начало ленты (лента сортируется по -date).
  const now = '2026-12-01T10:00:00.000Z'
  const existing = { date: '2026-11-20T08:00:00.000Z', publishedAt: '2026-11-20T08:00:00.000Z' }

  it('прежние даты сохраняются, если источник не прислал свою', () => {
    const data = buildPostData({ ...base, publish: true, nowIso: now, existing })
    expect(data.date).toBe('2026-11-20T08:00:00.000Z')
    expect(data.publishedAt).toBe('2026-11-20T08:00:00.000Z')
  })

  it('дата источника важнее прежней', () => {
    const data = buildPostData({
      ...base,
      publish: true,
      nowIso: now,
      existing,
      date: '2026-11-25T08:00:00.000Z',
    })
    expect(data.date).toBe('2026-11-25T08:00:00.000Z')
  })

  it('дата публикации остаётся прежней: момент появления на сайте не переезжает', () => {
    const data = buildPostData({
      ...base,
      publish: true,
      nowIso: now,
      existing,
      date: '2026-11-25T08:00:00.000Z',
    })
    expect(data.publishedAt).toBe('2026-11-20T08:00:00.000Z')
  })

  it('без прежних дат поведение прежнее: запасная дата — момент доставки', () => {
    const data = buildPostData({ ...base, publish: true, nowIso: now })
    expect(data.date).toBe(now)
  })
})

describe('дубль по заголовку от другого паблика', () => {
  it('нормализация: регистр, пробелы, хвосты', () => {
    expect(normalizeTitle('  Открытие «умной»   площадки ')).toBe('открытие «умной» площадки')
    expect(normalizeTitle('ОТКРЫТИЕ «УМНОЙ» ПЛОЩАДКИ')).toBe('открытие «умной» площадки')
  })

  it('другой регистр — тот же дубль', () => {
    // Раньше выборка в базе сужалась точным `equals`, а в Postgres это
    // регистрозависимое сравнение: такой пост до сравнения в коде не доходил.
    const docs = [{ id: 1, title: 'Открытие «умной» площадки', source: { vkPostId: '-9_9' } }]
    expect(findDuplicateByTitle(docs, 'ОТКРЫТИЕ «УМНОЙ» ПЛОЩАДКИ', '-1_2')?.id).toBe(1)
  })

  it('лишний пробел — тот же дубль', () => {
    const docs = [{ id: 2, title: 'Открытие  «умной» площадки', source: { vkPostId: '-9_9' } }]
    expect(findDuplicateByTitle(docs, 'Открытие «умной» площадки', '-1_2')?.id).toBe(2)
  })

  it('свой vkPostId дублем не считается', () => {
    const docs = [{ id: 3, title: 'Открытие «умной» площадки', source: { vkPostId: '-1_2' } }]
    expect(findDuplicateByTitle(docs, 'Открытие «умной» площадки', '-1_2')).toBeUndefined()
  })

  it('другой заголовок — не дубль', () => {
    const docs = [{ id: 4, title: 'Другая новость', source: { vkPostId: '-9_9' } }]
    expect(findDuplicateByTitle(docs, 'Открытие «умной» площадки', '-1_2')).toBeUndefined()
  })
})

describe('освобождение заменённых медиа (промт #412)', () => {
  it('прежние минус новые', () => {
    expect(selectStaleMediaIds([11, 12, 13], [13, 14])).toEqual([11, 12])
  })

  it('обложка и галерея поста — его медиа', () => {
    expect(postMediaIds({ cover: { id: 11 }, gallery: [{ id: 12 }, { id: 13 }] })).toEqual([
      11, 12, 13,
    ])
  })

  it('связь может прийти и просто id', () => {
    expect(postMediaIds({ cover: 11, gallery: [12, 13] })).toEqual([11, 12, 13])
  })
})

describe('пригодность ссылки — одно правило (промт #412)', () => {
  it('http и https — пригодные', () => {
    expect(isHttpUrl('https://vk.com/video-1_2')).toBe(true)
    expect(isHttpUrl('http://cdn.vk.com/a.jpg')).toBe(true)
  })

  it('остальное — не пригодные', () => {
    for (const url of [
      'javascript:alert(1)',
      '//evil.example/a.jpg',
      'data:image/png;base64,AAA',
      'ftp://example.test/a.jpg',
      '/pages/reklama',
      '',
    ]) {
      expect(isHttpUrl(url)).toBe(false)
    }
  })

  it('нестрока — не значение поля', () => {
    expect(asText('текст')).toBe('текст')
    expect(asText(42)).toBeUndefined()
    expect(asText(null)).toBeUndefined()
  })
})

describe('тип картинки: расширение из типа, SVG не храним (промт #412)', () => {
  it('известные растровые типы', () => {
    expect(imageExtensionFor('image/jpeg')).toBe('jpg')
    expect(imageExtensionFor('image/png')).toBe('png')
    expect(imageExtensionFor('image/webp')).toBe('webp')
    expect(imageExtensionFor('image/gif')).toBe('gif')
  })

  it('неизвестный растровый тип — своё расширение, а не «jpg»', () => {
    expect(imageExtensionFor('image/avif')).toBe('avif')
  })

  it('SVG — документ со скриптами, его не храним', () => {
    expect(imageExtensionFor('image/svg+xml')).toBeUndefined()
  })

  // Причина (промт КАРМАНА #1149). Правило было «ровно image/svg+xml», а тип
  // приходит из заголовка Content-Type источника — то есть извне. Любое другое
  // имя того же SVG («image/svg», «image/svg+xml; charset=utf-8») проходило
  // мимо правила, и файл с расширением .svg/.svgxmlcharsetutf8 попадал на наш
  // домен. Канон проекта: «SVG не храним» (docs/brain/LENS.md).
  it('SVG-семейство не храним — ни одно имя типа', () => {
    expect(imageExtensionFor('image/svg')).toBeUndefined()
    expect(imageExtensionFor('image/svg+xml; charset=utf-8')).toBeUndefined()
    expect(imageExtensionFor('image/svg+xml;charset=utf-8')).toBeUndefined()
    expect(imageExtensionFor('image/SVG+XML')).toBeUndefined()
  })

  it('не картинка — не принимается', () => {
    expect(imageExtensionFor('application/pdf')).toBeUndefined()
    expect(imageExtensionFor('text/html')).toBeUndefined()
  })
})

// Правило «тип по существу» — ОДНО место на портал (промт КАРМАНА #1466).
//
// Причина. Правило «какой это тип файла» (снять параметры «; charset=…», привести
// к нижнему регистру) было написано в проекте ТРЕМЯ копиями, и копии разошлись:
//
//   * `lib/mediaTypes.ts::mimeEssence` — полное правило (но приватное, поэтому
//     переиспользовать его было нельзя);
//   * `lib/ingest.ts::imageExtensionFor` — своя копия: приводит к нижнему
//     регистру, но параметры НЕ снимает;
//   * `lib/ingest.ts::fetchImage` — своя копия: параметры снимает, но к нижнему
//     регистру НЕ приводит.
//
// Что из этого было. Внутри одной функции «какой это тип» спрашивалось двумя
// способами: SVG-семейство отсекалось по существу («image/svg+xml; charset=utf-8»
// — тот же SVG), а известные типы и запасной подтип смотрели на строку как есть.
// То есть «image/png; charset=utf-8» давал расширение «pngcharsetutf8» — мусорное
// имя файла. А вторая копия правила отдавала тип в том регистре, в каком его
// прислал источник, — и этот регистр уходит в `mimetype` коллекции Media, где
// список допустимых проверяется РЕГИСТРОЗАВИСИМО ('IMAGE/PNG'.startsWith
// ('image/') — false).
//
// Правило одно на портал: `lib/mediaTypes.ts::mimeEssence`. Сканер копий —
// в `lib/mediaTypes.test.ts`.
describe('тип по существу — одно правило (промт КАРМАНА #1466)', () => {
  const imageUrl = 'https://cdn.test/a.jpg'

  it('расширение не собирается из мусорного подтипа', () => {
    // «image/png; charset=utf-8» — тот же PNG. Прежде расширение получалось
    // «pngcharsetutf8»: параметры не снимались, а подтип выводился из строки
    // как есть (все не-буквы выбрасывались, но остатки оставались).
    expect(imageExtensionFor('image/png; charset=utf-8')).toBe('png')
    expect(imageExtensionFor('image/jpeg;charset=binary')).toBe('jpg')
    expect(imageExtensionFor('image/webp ; charset=utf-8')).toBe('webp')
  })

  it('тип из заголовка источника приводится к существу и к нижнему регистру', async () => {
    // Регистр приходит ИЗВНЕ (заголовок Content-Type источника) и уходит в
    // `mimetype` коллекции Media, где список допустимых типов проверяется
    // РЕГИСТРОЗАВИСИМО, а размеры и уменьшенные копии — по списку точных
    // строк в нижнем регистре ('IMAGE/PNG' там нет).
    const fetchImpl = async () =>
      new Response(Buffer.from([1, 2, 3]), {
        headers: { 'content-type': 'IMAGE/PNG; charset=binary' },
      })

    const image = await fetchImage(imageUrl, { maxBytes: 1024, timeoutMs: 1000, fetchImpl })

    expect(image.mime).toBe('image/png')
  })

  it('без заголовка типа — прежний запасной тип', async () => {
    const fetchImpl = async () => new Response(Buffer.from([1, 2, 3]))

    const image = await fetchImage(imageUrl, { maxBytes: 1024, timeoutMs: 1000, fetchImpl })

    expect(image.mime).toBe('image/jpeg')
  })
})

describe('заголовок из текста — срез по code point’ам (промт #412)', () => {
  const loneSurrogates = (value: string): number =>
    [...value].filter((ch) => {
      const code = ch.codePointAt(0) ?? 0
      return code >= 0xd800 && code <= 0xdfff
    }).length

  it('эмодзи не режется пополам', () => {
    const title = titleFromText('😀😀', 3)
    expect(title).toBe('😀😀')
    expect(loneSurrogates(title)).toBe(0)
  })

  it('длинный текст обрезается с многоточием', () => {
    expect(titleFromText('а'.repeat(100))).toBe(`${'а'.repeat(80)}…`)
  })

  it('короткий текст не трогаем', () => {
    expect(titleFromText('Коротко')).toBe('Коротко')
    expect(titleFromText('')).toBe('')
  })
})

describe('потолок размера картинки — до чтения тела (промт #412)', () => {
  const imageUrl = 'https://cdn.test/a.jpg'

  it('Content-Length больше потолка — тело не читается, но освобождается', async () => {
    // Тело-обманка: ЧТЕНИЕ содержимого — провал теста. Значит, потолок
    // проверяется ДО чтения: раньше файл целиком ложился в память процесса
    // сайта, и только потом проверялся лимит.
    //
    // И при этом тело ОСВОБОЖДАЕТСЯ (промт КАРМАНА #1282): непрочитанное до
    // конца тело держит занятым соединение пула до сборки мусора, а отказов в
    // доставке много (протухшая ссылка ВК-CDN — самая частая причина). То есть
    // «не читать» и «не освобождать» — разные вещи: первое запрещено, второе
    // обязательно.
    let readAttempted = false
    let cancelled = false
    const fakeResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': '99999999', 'content-type': 'image/jpeg' }),
      get body() {
        return {
          cancel: async () => {
            cancelled = true
          },
          getReader: () => {
            readAttempted = true
            throw new Error('тело ответа не должно читаться')
          },
        } as unknown as ReadableStream<Uint8Array>
      },
      arrayBuffer: async () => {
        readAttempted = true
        throw new Error('тело ответа не должно читаться')
      },
    } as unknown as Response
    const fetchImpl = async () => fakeResponse

    await expect(
      fetchImage(imageUrl, { maxBytes: 1024, timeoutMs: 1000, fetchImpl }),
    ).rejects.toThrow(/too large/)
    expect(readAttempted).toBe(false)
    expect(cancelled).toBe(true)
  })

  it('ответ не-OK — тело освобождено, а не брошено', async () => {
    // Тот же класс (промт КАРМАНА #1282): отказ по существу тоже освобождает
    // тело. Раньше тело просто оставалось непрочитанным — соединение пула
    // уходило «в никуда» до сборки мусора.
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(16))
      },
      cancel() {
        cancelled = true
      },
    })
    const fetchImpl = async () =>
      new Response(stream, { status: 404, headers: { 'content-type': 'image/jpeg' } })

    await expect(
      fetchImage(imageUrl, { maxBytes: 1024, timeoutMs: 1000, fetchImpl }),
    ).rejects.toThrow(/HTTP 404/)
    expect(cancelled).toBe(true)
  })

  it('тело без Content-Length больше потолка — обрыв на потоке', async () => {
    const fetchImpl = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(2048))
            controller.enqueue(new Uint8Array(2048))
            controller.close()
          },
        }),
        { headers: { 'content-type': 'image/jpeg' } },
      )

    await expect(
      fetchImage(imageUrl, { maxBytes: 1024, timeoutMs: 1000, fetchImpl }),
    ).rejects.toThrow(/too large/)
  })

  it('обычный файл приезжает байтами и типом', async () => {
    const bytes = Buffer.from([1, 2, 3, 4, 5])
    const fetchImpl = async () =>
      new Response(bytes, { headers: { 'content-type': 'image/png; charset=binary' } })

    const image = await fetchImage(imageUrl, { maxBytes: 1024, timeoutMs: 1000, fetchImpl })
    expect(image.mime).toBe('image/png')
    expect([...image.data]).toEqual([1, 2, 3, 4, 5])
  })

  it('ошибка ответа сервера — понятная причина', async () => {
    const fetchImpl = async () => new Response(null, { status: 404 })
    await expect(
      fetchImage(imageUrl, { maxBytes: 1024, timeoutMs: 1000, fetchImpl }),
    ).rejects.toThrow(/HTTP 404/)
  })
})

// Правило «список картинок поста» — одно место (промт КАРМАНА #492).
//
// Причина: «картинок не приехало» ≠ «у поста нет картинок». Неполная доставка
// (протухшая ссылка ВК-CDN, таймаут, не тот тип файла) не должна ни снимать
// прежние картинки поста, ни освобождать их файлы.
describe('список картинок поста заменяется целиком или не заменяется вовсе', () => {
  it('полная доставка — список заменяется, прежние файлы освобождаются', () => {
    const plan = planMediaDelivery(2, [20, 21])
    expect(plan.outcome).toBe('replace')
    expect(plan.fields.cover).toBe(20)
    expect(plan.fields.gallery).toEqual([20, 21])
    expect(plan.releaseStale).toBe(true)
  })

  it('неполная доставка — прежние картинки остаются, файлы не трогаем', () => {
    const plan = planMediaDelivery(3, [20])
    expect(plan.outcome).toBe('keep')
    // undefined — «поле не передано»: Payload берёт прежнее значение, то есть
    // у поста остаются ТЕ ЖЕ картинки.
    expect(plan.fields.cover).toBeUndefined()
    expect(plan.fields.gallery).toBeUndefined()
    expect(plan.releaseStale).toBe(false)
  })

  it('источник сказал «без картинок» — картинок у поста нет, ссылки снимаются', () => {
    const plan = planMediaDelivery(0, [])
    expect(plan.outcome).toBe('clear')
    // null и [] — «снять обложку и галерею» (undefined означал бы «не передано»).
    expect(plan.fields.cover).toBeNull()
    expect(plan.fields.gallery).toEqual([])
    expect(plan.releaseStale).toBe(true)
  })

  it('источник картинок не упомянул — прежние остаются, файлы не трогаем', () => {
    const plan = planMediaDelivery(null, [])
    expect(plan.outcome).toBe('keep')
    expect(plan.fields.cover).toBeUndefined()
    expect(plan.fields.gallery).toBeUndefined()
    expect(plan.releaseStale).toBe(false)
  })
})

// ТЕКСТ поста — часть того же списка картинок (промт КАРМАНА #526).
//
// Причина. Правило «список картинок поста — целое» (#492) жило в полях
// «обложка» и «галерея». Но картинки в ТЕКСТЕ — тоже картинки поста:
// upload-узлы lexical ссылаются на media. Маршрут пересобирал текст из НОВЫХ
// (частично доставленных) файлов, а потом освобождал их как «не дошедшие до
// поста» — FK обнулял upload-узел, и картинки в тексте МОЛЧА пропадали. То
// же обещание #492 («прежние картинки остаются») для текста не выполнялось.
describe('картинки в тексте поста — часть списка картинок поста', () => {
  it('неполная доставка — в тексте остаются ПРЕЖНИЕ картинки', () => {
    const plan = planMediaDelivery(3, [20], [11, 12])
    expect(plan.outcome).toBe('keep')
    expect(plan.inlineMediaIds).toEqual([11, 12])
  })

  it('полная доставка — в тексте новые картинки (без обложки)', () => {
    const plan = planMediaDelivery(3, [20, 21, 22])
    expect(plan.outcome).toBe('replace')
    expect(plan.inlineMediaIds).toEqual([21, 22])
  })

  it('источник сказал «без картинок» — в тексте картинок нет', () => {
    const plan = planMediaDelivery(0, [], [11, 12])
    expect(plan.outcome).toBe('clear')
    expect(plan.inlineMediaIds).toEqual([])
  })

  it('текст поста ссылается на прежние картинки, а не на удаляемые', () => {
    // Сценарий промта: доставка неполная, новые файлы 20 освободятся, и если
    // текст ссылался бы на 20 — картинка в тексте пропала бы молча.
    const plan = planMediaDelivery(3, [20], [11, 12])
    const data = buildPostData({
      ...base,
      publish: true,
      mediaIds: [20],
      inlineMediaIds: plan.inlineMediaIds,
    })
    const content = data.content as {
      root: { children: { type?: string; value?: number }[] }
    }
    const uploads = content.root.children.filter((n) => n.type === 'upload')
    expect(uploads.map((u) => u.value)).toEqual([11, 12])
    // Файла 20 в тексте нет — его можно спокойно освободить.
    expect(uploads.map((u) => u.value)).not.toContain(20)
  })
})

// Идентификаторы медиа, на которые ссылается текст поста.
describe('contentMediaIds — медиа из текста поста', () => {
  const contentWithUploads = {
    root: {
      type: 'root',
      children: [
        { type: 'paragraph', children: [{ type: 'text', text: 'Текст' }] },
        { type: 'upload', relationTo: 'media', value: 11 },
        { type: 'upload', relationTo: 'media', value: 12 },
      ],
    },
  }

  it('собирает id upload-узлов', () => {
    expect(contentMediaIds(contentWithUploads)).toEqual([11, 12])
  })

  it('понимает развёрнутое значение (объект медиа)', () => {
    const content = {
      root: {
        type: 'root',
        children: [{ type: 'upload', relationTo: 'media', value: { id: 11 } }],
      },
    }
    expect(contentMediaIds(content)).toEqual([11])
  })

  it('понимает старую форму lexical (fields.value)', () => {
    const content = {
      root: {
        type: 'root',
        children: [{ type: 'upload', fields: { relationTo: 'media', value: 11 } }],
      },
    }
    expect(contentMediaIds(content)).toEqual([11])
  })

  it('чужие связи (не media) и мусор игнорируются', () => {
    const content = {
      root: {
        type: 'root',
        children: [
          { type: 'upload', relationTo: 'posts', value: 5 },
          { type: 'paragraph', children: [] },
        ],
      },
    }
    expect(contentMediaIds(content)).toEqual([])
    expect(contentMediaIds(undefined)).toEqual([])
  })

  it('повторяющиеся узлы не дают повторов в списке', () => {
    const content = {
      root: {
        type: 'root',
        children: [
          { type: 'upload', relationTo: 'media', value: 11 },
          { type: 'upload', relationTo: 'media', value: 11 },
        ],
      },
    }
    expect(contentMediaIds(content)).toEqual([11])
  })
})

// Обложка входит и в галерею (так её пишет buildPostData) — значит, список
// медиа поста не должен считать один файл дважды (промт КАРМАНА #526).
describe('postMediaIds — один файл считается один раз', () => {
  it('обложка, входящая в галерею, не дублируется', () => {
    const ids = postMediaIds({ cover: { id: 11 }, gallery: [{ id: 11 }, { id: 12 }] })
    expect(ids).toEqual([11, 12])
  })

  it('прежние минус новые не содержат дубликатов', () => {
    const oldIds = postMediaIds({ cover: { id: 11 }, gallery: [{ id: 11 }, { id: 12 }] })
    expect(selectStaleMediaIds(oldIds, [12])).toEqual([11])
  })
})

// Правила про ТЕКСТ поста — ОДНО место на портал (промт КАРМАНА #1260).
//
// Причина. Обход дерева lexical был написан ДВАЖДЫ: здесь (`contentMediaIds` —
// «какие медиа в тексте») и копией в `app/(frontend)/_views/PostView.tsx`
// (`hasInlineMedia` — «есть ли в тексте картинки»). Копия копии: правка в
// одной не доезжала до другой, и обе знали про lexical разное (одна ловила
// `relationTo === 'media'` и разбирала значение узла, вторая — любой узел
// `upload`).
//
// Теперь обход — один (`lib/ingest.ts::walkLexical`), и оба вопроса задаются
// через него. Поведение прежнее: «есть ли картинки» значит «есть ли узел
// upload», «какие медиа» — «узлы upload на media».
describe('hasInlineMedia — картинки в тексте поста', () => {
  const withUpload = {
    root: {
      type: 'root',
      children: [
        { type: 'paragraph', children: [{ type: 'text', text: 'абзац' }] },
        { type: 'upload', relationTo: 'media', value: 11 },
      ],
    },
  }

  it('текст с картинкой — картинка есть', () => {
    expect(hasInlineMedia(withUpload)).toBe(true)
  })

  it('текст без картинок — картинок нет', () => {
    expect(
      hasInlineMedia({
        root: { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', text: 'x' }] }] },
      }),
    ).toBe(false)
    expect(hasInlineMedia(undefined)).toBe(false)
    expect(hasInlineMedia({})).toBe(false)
  })

  it('правило — одно место: свой обход lexical в другом файле не заводим', () => {
    // Признак копии — свой обход дерева (рекурсия по children с проверкой
    // узла upload). Второй сканер на всё дерево `web/src` — чтобы копия,
    // переименованная иначе, тоже не проскочила.
    const offenders: string[] = []
    for (const file of walk(srcDir)) {
      const rel = file.slice(srcDir.length)
      if (rel === 'lib/ingest.ts') continue
      if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) continue
      const text = readFileSync(file, 'utf8')
      if (/\.some\(walk\)/.test(text)) offenders.push(rel)
      if (/function hasInlineMedia\b/.test(text)) offenders.push(rel)
    }
    expect(offenders).toEqual([])
  })
})

// Правило «входящий список ограничен» — ОДНО место на портал
// (промт КАРМАНА #1361).
//
// Причина. Правило было написано ДВАЖДЫ: для видео — здесь
// (`normalizeVideos`, потолок `MAX_VIDEOS`), для картинок — в маршруте доставки
// (`app/api/ingest/posts/route.ts`, потолок `MAX_IMAGES`).
//
// Копия копии: правка в одной не доезжала до другой. Правило закрывали для
// видео (промт КАРМАНА #1338) — и там же выяснилось, что список надо резать ДО
// разбора, иначе работа и журнал доставки зависят от размера присланного
// списка. Картинки к тому времени остались в маршруте — то есть тот же класс
// («правка в одной копии — не правка, а расхождение») ждал своего захода.
//
// Что от этого было: копия картинок жила В МАРШРУТЕ, а не в библиотеке, то
// есть (1) не была покрыта ни одной проверкой — предупреждение «images
// truncated to 10» не проверял никто; (2) не защищалась сканером копий: до
// этого захода сканера на «входящий список ограничен» просто не было, и
// вторая копия не могла быть замечена.
describe('входящий список ограничен — одно правило на портал', () => {
  // Комментарии — не код: упоминание правила в прозе копией не считается.
  const stripComments = (text: string): string =>
    text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('потолок применяется и предупреждение пишется в одном месте', () => {
    // Признак копии — свой срез списка по потолку (`slice(0, MAX_…`) или своя
    // строка предупреждения («truncated to»). Сканер — на всё дерево `web/src`,
    // чтобы копия, переименованная иначе, тоже не проскочила.
    const offenders: string[] = []
    for (const file of walk(srcDir)) {
      const rel = file.slice(srcDir.length)
      if (rel === 'lib/ingest.ts') continue
      if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) continue
      const text = stripComments(readFileSync(file, 'utf8'))
      if (/slice\(0,\s*MAX_/.test(text)) offenders.push(`${rel} (срез по потолку)`)
      if (/truncated to/.test(text)) offenders.push(`${rel} (строка предупреждения)`)
    }
    expect(offenders).toEqual([])
  })

  it('список режется ДО разбора, лишнее — одной строкой в журнал', () => {
    // Поведение прежнее (промт КАРМАНА #1338): работа и журнал доставки не
    // зависят от размера присланного списка.
    const warnings: string[] = []
    const list = Array.from({ length: 12 }, (_, i) => i)

    const capped = capIncomingList(list, 10, 'images', warnings)

    expect(capped).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(warnings).toEqual(['images truncated to 10'])
  })

  it('список короче потолка — без предупреждения', () => {
    const warnings: string[] = []
    expect(capIncomingList([1, 2], 10, 'images', warnings)).toEqual([1, 2])
    expect(warnings).toEqual([])
  })

  it('список ровно в потолок — без предупреждения', () => {
    const warnings: string[] = []
    expect(capIncomingList([1, 2, 3], 3, 'videos', warnings)).toEqual([1, 2, 3])
    expect(warnings).toEqual([])
  })

  it('видео режутся тем же правилом, что и картинки', () => {
    // Потолок на видео и на картинки — одна величина по смыслу (список
    // ограничен), и одна реализация.
    const warnings: string[] = []
    const videos = normalizeVideos(
      Array.from({ length: 9 }, (_, i) => `https://vk.com/video-1_${i}`),
      warnings,
    )
    expect(videos).toHaveLength(MAX_VIDEOS)
    expect(warnings).toEqual([`videos truncated to ${MAX_VIDEOS}`])
  })
})

// Правило «дата извне — разбираемая дата» — ОДНО место на портал
// (промт КАРМАНА #1404).
describe('isParseableDate', () => {
  it('пригодная дата — да', () => {
    for (const value of [
      '2026-12-01T10:00:00.000Z',
      '2026-12-01',
      '2026-12-01T13:00:00+03:00',
    ]) {
      expect(isParseableDate(value)).toBe(true)
    }
  })

  it('непригодная дата — нет', () => {
    for (const value of ['вчера', '2026-13-45', '   ', 'позавчера в обед']) {
      expect(isParseableDate(value)).toBe(false)
    }
  })

  it('проверка — тем же выражением, что у поля даты в Payload', () => {
    // Иначе «пригодная» по нашей проверке дата отвергалась бы полем, а
    // «непригодная» проходила бы — то есть граница отвечала бы не так, как
    // сама база.
    for (const value of ['2026-12-01T10:00:00.000Z', 'вчера', '   ', '2026-13-45']) {
      expect(isParseableDate(value)).toBe(!Number.isNaN(Date.parse(value)))
    }
  })
})
