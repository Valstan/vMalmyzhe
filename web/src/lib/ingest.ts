import { randomBytes, timingSafeEqual } from 'crypto'

import { isSvgImageType, mimeEssence } from './mediaTypes'
import { truncateText } from './text'

// Чистая логика ingest-конвейера, вынесенная из route.ts, чтобы её можно было
// проверить тестами без БД и HTTP. Причина конкретная: 2026-08-03 два бага
// проехали на прод через полностью зелёные lint и typecheck —
//   1) `draft: false` не публикует, состояние берётся из `_status`;
//   2) флаг publish принимался у любого держателя ключа доставки.
// Ни один из них не выражается в системе типов; ловится только поведенческой
// проверкой (ревизия гейтов #104).

export type LexNode = { [k: string]: unknown; type: string; version: number }

// ---------------------------------------------------------------------------
// Правило «входящий список ограничен» — ОДНО место на портал
// (промт КАРМАНА #1361).
//
// Причина. Правило было написано ДВАЖДЫ: для видео — здесь (`normalizeVideos`),
// для картинок — в маршруте доставки (`app/api/ingest/posts/route.ts`).
//
// Копия копии, и ровно тот класс, который проект закрывает уже много раз
// (#875 — адреса ленты, #911 — постраничный сбор, #963 — чтение баннеров,
// #1282 — адреса новости и рубрики): правка в одной копии не доезжала до
// другой. Правило для видео закрывали в промте КАРМАНА #1338 — и там же
// выяснилось, что список надо резать ДО разбора, иначе работа и журнал
// доставки зависят от размера присланного списка. Картинки к тому времени
// остались в маршруте — то есть тот же класс ждал своего захода.
//
// Что из этого было. Копия картинок жила В МАРШРУТЕ, а не в библиотеке:
// (1) не была покрыта ни одной проверкой — предупреждение «images truncated to
// 10» не проверял никто; (2) не защищалась сканером копий — сканера на это
// правило просто не было, и вторая копия не могла быть замечена.
//
// Теперь и потолок, и предупреждение — здесь. Поведение прежнее: список
// режется ДО разбора, лишнее — одной строкой в журнал доставки.
// ---------------------------------------------------------------------------

/** Потолок на входящий список картинок. */
export const MAX_IMAGES = 10

/** Потолок на входящий список видео. */
export const MAX_VIDEOS = 5

/**
 * Ограничить входящий список потолком — ОДНО правило на портал.
 *
 * Список режется ДО разбора записей: работа и журнал доставки не зависят от
 * размера присланного списка. Лишнее — одна строка в журнал (ровно как у
 * картинок: `images truncated to 10`).
 *
 * @param list   входящий список
 * @param limit  потолок
 * @param label  имя списка в строке журнала (`images`, `videos`)
 * @param warnings журнал доставки
 */
export const capIncomingList = <T>(
  list: T[],
  limit: number,
  label: string,
  warnings: string[],
): T[] => {
  if (list.length > limit) {
    warnings.push(`${label} truncated to ${limit}`)
  }
  return list.slice(0, limit)
}

// ---------------------------------------------------------------------------
// Правила границы доставки
//
// Всё, что приходит от источника, проверяется здесь — на границе, до записи
// в базу. Причины конкретные (разбор:
// docs/brain/sessions/2026-12-01-prompt-412-safe-maintenance.md):
//   * нестроковое значение от источника роняло доставку целиком (500);
//   * ссылка без проверки схемы попадала в href на странице новости;
//   * регулярка «пригодная ссылка» была написана двумя копиями.
// ---------------------------------------------------------------------------

// Ссылка пригодна: http(s). Одно правило на картинки, видео и ссылку на
// оригинал (вместо трёх копий регулярки в двух файлах).
export const isHttpUrl = (value: string): boolean => /^https?:\/\//i.test(value)

// Строка из входящего значения: нестрока (число, объект) — не значение поля.
// Причина: `videos[].title` не строка → `title?.trim()` → TypeError,
// `images[].alt` не строка → ошибка валидации Payload, `date` не строка →
// ошибка валидации поля даты. Любой из этих случаев ронял доставку поста
// целиком, а не «привозил новость без одной детали».
export const asText = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined

// Правило «дата извне — разбираемая дата» — ОДНО место на портал.
//
// Причина (промт КАРМАНА #1404). Дата новости и дата публикации приходят от
// источника (шлюз Сарафана) — то есть ИЗВНЕ — и уходят в поля дат документа.
// Проверку этой границы делал только Payload, и уже на записи: поле даты
// отвечает «notValidDate», если `Date.parse` не берёт значение. Отказ приходил
// из глубины ORM непойманным исключением: маршрут доставки его не ловит, и
// публичная граница отвечала 500 — «сервер сломался», а не «не та дата».
// Новость при этом терялась (пост не создан), и причина не была видна ни
// оператору, ни шлюзу.
//
// Тот же класс, что закрыт для `sourceUrl` в этом же маршруте и для значений
// извне на сервисе ЕСА (промты КАРМАНА #789 и #928): значение извне
// проверяется на границе, а не роняет сервис.
//
// Проверка — тем же выражением, что у поля даты в Payload (`Date.parse`),
// чтобы граница отвечала ровно так же, как сама база: иначе «пригодная» по
// нашей проверке дата отвергалась бы полем, а «непригодная» проходила бы.
export const isParseableDate = (value: string): boolean => !Number.isNaN(Date.parse(value))

// Тип картинки → расширение файла.
const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

// Расширение файла картинки по её типу; undefined — тип не принимаем.
//
// Причина: правило было размазано — карта расширений в маршруте и проверка
// «image/*» рядом с ней. Вместе они принимали SVG (документ со скриптами,
// который наш домен отдавать не должен) и называли его `.jpg`.
// Неизвестные растровые типы (AVIF, HEIC) принимаем — расширение выводится из
// типа, а не подставляется «jpg».
export const imageExtensionFor = (mime: string): string | undefined => {
  // «Какой это тип» спрашивается по ОБЩЕМУ правилу (`lib/mediaTypes.ts::mimeEssence`):
  // без параметров («; charset=utf-8») и в нижнем регистре. Прежде здесь была своя
  // копия правила (приведение к нижнему регистру, но параметры НЕ снимались) —
  // и «image/png; charset=utf-8» давал расширение «pngcharsetutf8», мусорное
  // имя файла. Правило одно на портал (промт КАРМАНА #1466).
  const type = mimeEssence(mime)
  if (!type.startsWith('image/')) return undefined
  // SVG — семейством, а не «ровно image/svg+xml» (промт КАРМАНА #1149): тип
  // приходит из Content-Type источника, то есть извне, и «image/svg» либо
  // «image/svg+xml; charset=utf-8» — это тот же SVG под другим именем. Раньше
  // такое имя проходило мимо правила, и SVG попадал на наш домен.
  // Правило одно на портал — lib/mediaTypes.ts.
  if (isSvgImageType(type)) return undefined
  const known = IMAGE_EXTENSIONS[type]
  if (known) return known
  const subtype = type.slice('image/'.length).replace(/[^a-z0-9]/g, '')
  return subtype || undefined
}

// Заголовок из текста поста: срез по code point'ам, а не по code unit'ам.
//
// Причина: `slice()` режет UTF-16 и на границе может оставить «одинокого
// сурогат» (эмодзи) — в базу он уходит как U+FFFD, в заголовке остаётся мусор.
// Правило среза теперь одно на проект (lib/text.ts) — здесь и в lib/lexicalText.
export const titleFromText = (text: string, max = 80): string => {
  if (!text) return ''
  return truncateText(text, max)
}

const textNode = (text: string): LexNode => ({
  type: 'text',
  detail: 0,
  format: 0,
  mode: 'normal',
  style: '',
  text,
  version: 1,
})

const paragraph = (children: LexNode[]): LexNode => ({
  type: 'paragraph',
  direction: null,
  format: '' as const,
  indent: 0,
  version: 1,
  children,
})

// Ссылка на плеер ВК: узел `link` — RichText рендерит его как iframe-плеер,
// если URL распознаётся как видео ВКонтакте.
const videoParagraph = (url: string, title?: string): LexNode =>
  paragraph([
    textNode('🎬 Видео: '),
    {
      type: 'link',
      direction: null,
      format: '' as const,
      indent: 0,
      version: 3,
      fields: { url, newTab: true, linkType: 'custom' },
      children: [textNode(title?.trim() || 'смотреть во ВКонтакте')],
    },
  ])

// Картинка внутри текста: узел `upload` (Lexical block, version 3 — схема
// Payload 3) — RichText рендерит его как <img>, клик открывает галерею поста.
// Ссылается на media-документ, куда ingest переложил файл из ВК.
const imageNode = (mediaId: number): LexNode => ({
  type: 'upload',
  version: 3,
  format: '' as const,
  id: randomBytes(12).toString('hex'),
  fields: {},
  relationTo: 'media' as const,
  value: mediaId,
})

// Текст + видео + картинки → минимальный lexical richText.
//
// Картинки НЕ копятся в конце статьи, а встраиваются между абзацами равномерно
// (заказ владельца 05.08). Видео — ссылками на плеер ВК в конец, в том же
// порядке, в каком пришли из своего поста.
//
// ⚠️ Третий аргумент — ИМЕННО те медиа, которые встраиваются в текст
// (upload-узлы). Раньше здесь передавался полный список, а первое считалось
// обложкой и в текст не попадало, — то есть «какая картинка обложка» решалось
// ПОЗИЦИЕЙ в списке, а не правилом. Из-за этого правило «список картинок поста
// — целое» (#492) нельзя было применить к тексту поста: при неполной доставке
// текст получал ссылки на новые файлы, а правило оставляло прежние (промт
// КАРМАНА #526).
export const buildContent = (
  text: string,
  videos: { url: string; title?: string }[],
  inlineMediaIds: number[] = [],
) => {
  const paragraphs: LexNode[] = text
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => paragraph([textNode(line)]))

  const inlineMedia = inlineMediaIds
  const imagesByPos = new Map<number, LexNode[]>()
  if (paragraphs.length && inlineMedia.length) {
    inlineMedia.forEach((id, j) => {
      // Позиция (индекс абзаца, ПОСЛЕ которого вставляем) — равномерно.
      const pos = Math.min(
        Math.max(Math.ceil(((j + 1) * paragraphs.length) / (inlineMedia.length + 1)) - 1, 0),
        paragraphs.length - 1,
      )
      const bucket = imagesByPos.get(pos) ?? []
      bucket.push(imageNode(id))
      imagesByPos.set(pos, bucket)
    })
  }

  const children: LexNode[] = []
  paragraphs.forEach((p, i) => {
    children.push(p)
    const images = imagesByPos.get(i)
    if (images) children.push(...images)
  })

  for (const video of videos) children.push(videoParagraph(video.url, video.title))

  return {
    root: {
      type: 'root',
      direction: null,
      format: '' as const,
      indent: 0,
      version: 1,
      children,
    },
  }
}

export type IncomingVideo = string | { url: string; title?: string }

// Видео приходят ссылками на плеер ВК — нормализуем и отбрасываем мусор.
//
// ⚠️ Потолок на ВХОДЯЩИЙ список — ОДНО правило на портал (промт КАРМАНА #1338).
//
// Причина. Правило «входящий список ограничен» доезжало до картинок (маршрут
// доставки режет список ДО скачивания: `slice(0, MAX_IMAGES)`), а до видео —
// нет: список разбирался ЦЕЛИКОМ, и каждая отброшенная запись писалась в
// журнал доставки отдельной строкой.
//
// Что из этого следовало. На публичной границе доставки работа и тело ответа
// зависели от размера присланного списка видео: список из тысячи записей —
// это тысяча итераций и тысяча строк в `warnings` (то есть в теле ответа),
// тогда как список картинок той же доставки был ограничен потолком до
// обработки. Ровно тот класс, что проект закрывает для рубрик, баннеров и
// постраничного сбора: «выборка берётся целиком» не значит «обрабатывай
// сколько прислали».
//
// Решение. Из доставки берём не больше MAX_VIDEOS записей, лишние — одной
// строкой в журнал (ровно как у картинок: `images truncated to 10`), и
// разбираются только взятые. Потолок на ПРИНЯТЫЕ видео (MAX_VIDEOS) и потолок
// на ВХОДЯЩИЙ список — одна и та же величина: список режется ДО разбора, а
// принять больше, чем взяли, нельзя.
export const normalizeVideos = (
  raw: unknown,
  warnings: string[],
): { url: string; title?: string }[] => {
  if (!Array.isArray(raw)) return []
  const videos: { url: string; title?: string }[] = []
  // Список из доставки режется ДО разбора записей: работа и журнал доставки
  // не зависят от размера присланного списка. Правило «входящий список
  // ограничен» — одно на портал (`capIncomingList`, промт КАРМАНА #1361);
  // раньше для картинок была копия в маршруте доставки.
  const entries = capIncomingList(raw as IncomingVideo[], MAX_VIDEOS, 'videos', warnings)
  for (const [index, item] of entries.entries()) {
    const url = typeof item === 'string' ? item : item?.url
    if (!url || typeof url !== 'string' || !isHttpUrl(url)) {
      warnings.push(`video ${index}: invalid url`)
      continue
    }
    // Заголовок видео — строка или ничего: нестрока роняла всю доставку
    // (title?.trim() → TypeError), то есть терялась сама новость.
    videos.push({
      url,
      title: asText(typeof item === 'object' ? item?.title : undefined),
    })
  }
  return videos
}

// Constant-time сравнение секрета из заголовка с ожидаемым.
export const secretMatches = (given: string, expected: string | undefined): boolean => {
  if (!expected) return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export type PostDataInput = {
  title: string
  text: string
  vkPostId: string
  sourceUrl: string
  publish: boolean
  videos: { url: string; title?: string }[]
  mediaIds: number[]
  /**
   * Картинки, встраиваемые в ТЕКСТ поста (upload-узлы).
   *
   * По умолчанию — все доставленные, кроме первой (она — обложка). При
   * неполной доставке сюда кладутся ПРЕЖНИЕ картинки текста: правило «список
   * картинок поста — целое» (промт КАРМАНА #526).
   */
  inlineMediaIds?: number[]
  /**
   * Содержимое поста НЕ пересобирать — оставить прежнее (промт КАРМАНА #1481).
   *
   * Когда это так: доставка НЕПОЛНАЯ (список картинок поста не заменяется) и
   * доставка не принесла ни текста, ни видео — то есть пересобирать нечего.
   *
   * Почему это не «мелочь». `buildContent` кладёт картинки в текст МЕЖДУ
   * АБЗАЦЕВ, то есть без текста вставить их НЕКУДА: сборка из пустого текста
   * даёт ПУСТЫЙ документ. То есть прежняя формулировка условия («пересобрать,
   * если есть текст, видео или картинки») в этом случае перезаписывала
   * содержимое поста ПУСТЫМ: прежний текст новости исчезал, и прежние картинки
   * в тексте — тоже, а их файлы оставались (маршрут считал, что они «ещё
   * показываются»). То есть ровно то, что обещание «список картинок поста —
   * целое» (#492, #526) запрещает.
   */
  keepPreviousContent?: boolean
  date?: string
  publishedAt?: string
  sectionId?: number
  // «Сейчас» приёмника — запасная дата, когда источник не прислал свою.
  // Параметр, а не Date.now(): тест фиксирует значение.
  nowIso?: string
  // Прежние даты поста — для повторной доставки (см. resolvePostDate).
  existing?: ExistingPostDates
}

// Прежние даты поста (повторная доставка того же vkPostId).
export type ExistingPostDates = {
  date?: string | null
  publishedAt?: string | null
}

// Дата новости: дата источника → прежняя дата поста (повторная доставка) →
// момент доставки (новый пост).
//
// Причина прежней даты: источник (шлюз Сарафана) дату обычно не присылает
// (12.09: 379 черновиков с date=null), и запасной датой становился момент
// доставки. При повторной доставке это делало новость «свежей» и сдвигало её
// в начало ленты (лента сортируется по -date).
export const resolvePostDate = (
  date: string | undefined,
  existing?: ExistingPostDates,
  nowIso?: string,
): string | undefined => date || existing?.date || nowIso

// Дубль по заголовку: одна новость от разных пабликов района приходит под
// разными vkPostId с одинаковым заголовком классификатора (12.09: 7 из 379).
// Идемпотентность по vkPostId их не ловит. Сравниваем нормализованный
// заголовок; окно по дате — у вызывающего.
export const normalizeTitle = (title: string): string =>
  title.trim().toLowerCase().replace(/\s+/g, ' ')

// Документ поста в том виде, в каком нужен поиску дубля.
export type PostDocLike = {
  id: number | string
  title?: string | null
  source?: { vkPostId?: string | null } | null
}

// Поиск дубля по нормализованному заголовку.
//
// Причина: сравнение нормализованных заголовков было недостижимым — выборка
// в базе сужалась точным `equals`, а в Postgres это `eq`, сравнение строк
// регистрозависимое (см. operatorMap в @payloadcms/drizzle: `equals: eq`,
// `like: ilike`). Значит, до сравнения доходили только дословно совпадающие
// заголовки, а варианты «другой регистр» и «лишний пробел» проходили мимо.
export const findDuplicateByTitle = <T extends PostDocLike>(
  docs: T[],
  title: string,
  vkPostId: string,
): T | undefined => {
  const wanted = normalizeTitle(title)
  return docs.find(
    (doc) => doc.source?.vkPostId !== vkPostId && normalizeTitle(doc.title ?? '') === wanted,
  )
}

// Идентификатор медиа из связи: связь может прийти и объектом (раскрыта), и
// самим id.
export const toMediaId = (value: unknown): number | undefined => {
  if (typeof value === 'number') return value
  if (value && typeof value === 'object' && 'id' in value) {
    const id = (value as { id?: unknown }).id
    if (typeof id === 'number') return id
    if (typeof id === 'string' && /^\d+$/.test(id)) return Number(id)
  }
  return undefined
}

// Медиа поста: обложка + галерея + картинки в ТЕКСТЕ.
//
// ⚠️ Обложка входит и в галерею (так её пишет buildPostData), поэтому без
// защиты от повторов она считалась ДВАжды: и как обложка, и как элемент
// галереи. Дальше это давало две беды (промт КАРМАНА #526):
//   * «прежние минус новые» возвращал обложку дважды — список освобождения
//     содержал дубликат;
//   * проверка ссылок считала один и тот же файл два раза.
//
// Повтор — не два разных файла, а один: убираем.
//
// ⚠️ Картинки в ТЕКСТЕ — часть того же списка (промт КАРМАНА #875). Правило
// «список картинок поста — целое» (#492) применялось на стороне плана
// доставки, а на стороне ОСВОБОЖДЕНИЯ и ПРОВЕРКИ ССЫЛОК — только его часть
// (обложка + галерея). Из-за этого:
//
//   * файл, на который ссылается ТОЛЬКО текст поста, считался свободным и
//     удалялся — а ссылка на картинку в тексте лежит прямо в jsonb (внешнего
//     ключа на неё нет), то есть картинка в тексте исчезала молча, без ошибки;
//   * прежняя картинка, оставшаяся только в тексте, выпадала из списка на
//     освобождение — и её файл оставался в коллекции навсегда.
//
// Теперь список полный — и берётся он ОДНИМ местом (эта функция) в обоих
// местах.
export const postMediaIds = (post: {
  cover?: unknown
  gallery?: unknown
  content?: unknown
}): number[] => {
  const ids: number[] = []
  const push = (id: number | undefined): void => {
    if (id !== undefined && !ids.includes(id)) ids.push(id)
  }
  push(toMediaId(post.cover))
  const gallery = Array.isArray(post.gallery) ? post.gallery : []
  for (const item of gallery) {
    push(toMediaId(item))
  }
  for (const id of contentMediaIds(post.content)) push(id)
  return ids
}

// ── Правила про ТЕКСТ поста (дерево lexical) — ОДНО место ──────────────────
//
// Причина (промт КАРМАНА #1260). Обход дерева lexical был написан ДВАЖДЫ:
// здесь (`contentMediaIds` — «какие медиа в тексте») и в
// `app/(frontend)/_views/PostView.tsx` (`hasInlineMedia` — «есть ли в тексте
// картинки»). Копия копии: правка в одной не доезжала до другой, и обе знали
// про lexical разное (одна ловила `relationTo === 'media'` и разбирала
// значение узла, вторая — любой узел `upload`).
//
// Теперь обход — ОДИН, и оба вопроса задаются через него. Поведение прежнее:
// «есть ли картинки в тексте» по-прежнему значит «есть ли узел upload», а
// «какие медиа в тексте» — по-прежнему «узлы upload на media».

type LexicalNode = {
  type?: unknown
  value?: unknown
  relationTo?: unknown
  fields?: { value?: unknown; relationTo?: unknown }
  children?: unknown
}

/**
 * Обойти дерево lexical — ОДИН обход на проект.
 *
 * `visit` получает каждый узел (включая корень); обход идёт в глубину по
 * `children`.
 */
const walkLexical = (content: unknown, visit: (node: LexicalNode) => void): void => {
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    const n = node as LexicalNode
    visit(n)
    if (Array.isArray(n.children)) n.children.forEach(walk)
  }
  walk((content as { root?: unknown } | null | undefined)?.root)
}

// Медиа, на которые ссылается ТЕКСТ поста (upload-узлы lexical).
//
// Зачем: правило «список картинок поста — целое» (#492) живёт в полях
// «обложка» и «галерея», а картинки в тексте — upload-узлы, и они тоже часть
// того же списка. При неполной доставке прежние картинки текста должны
// остаться (промт КАРМАНА #526), а для этого надо знать, какие именно они.
export const contentMediaIds = (content: unknown): number[] => {
  const ids: number[] = []
  const push = (id: number | undefined): void => {
    if (id !== undefined && !ids.includes(id)) ids.push(id)
  }
  walkLexical(content, (n) => {
    // Узел загрузки: значение — id медиа (Payload 3 держит его в `value`,
    // старая версия lexical — в `fields.value`).
    if (n.type !== 'upload') return
    const value = n.value ?? n.fields?.value
    const relationTo = n.relationTo ?? n.fields?.relationTo
    if (relationTo === 'media') push(toMediaId(value))
  })
  return ids
}

// Есть ли в тексте поста картинки (любой узел upload).
//
// Зачем: новые посты (с 05.08) ingest кладёт фото внутрь текста, старые —
// только в gallery скопом в конце. По наличию узлов upload страница решает,
// показывать ли «хвостовую» галерею (gallery-скоп) — то есть это правило
// «в одном месте», а не по месту.
//
// ⚠️ Отличие от `contentMediaIds` СОХРАНЕНО: здесь «картинка» — это любой
// узел `upload`, а там — узел `upload` на media с разбираемым значением.
export const hasInlineMedia = (content: unknown): boolean => {
  let found = false
  walkLexical(content, (n) => {
    if (n.type === 'upload') found = true
  })
  return found
}

// Медиа, которые после обновления остались не у этого поста: прежние минус
// новые. Ровно эти файлы и подлежат освобождению.
export const selectStaleMediaIds = (oldIds: number[], newIds: number[]): number[] =>
  oldIds.filter((id) => !newIds.includes(id))

// ── Правило «список картинок поста» — одно место ───────────────────────────
//
// Причина (промт КАРМАНА #492). Доставка картинок может быть НЕПОЛНОЙ:
// ссылка ВК-CDN протухла (ровно та причина, по которой мы перекладываем
// картинки к себе), ответ не пришёл, файл не тот тип. И «картинок не
// приехало» — это НЕ «у поста нет картинок».
//
// Раньше эти два случая не различались: если доставка не довезла ни одной
// картинки, маршрут всё равно освобождал прежние файлы (прежние минус новые
// — то есть ВСЕ прежние). Пост при этом продолжал ссылаться на media, которых
// уже нет: внешний ключ уводил ссылку в null (обложка) или удалял её
// (галерея) — то есть картинки поста МОЛЧА пропадали, и пропадали они даже
// тогда, когда доставка была полной, а постер ничего не менял.
//
// Правило: список картинок поста — ЦЕЛОЕ. Он заменяется тогда и только тогда,
// когда доставка довезла каждую картинку, которую прислал источник.
// Иначе — у поста остаются прежние картинки, и их файлы не трогаем.
//
// Три исхода:
//   * «заменить»  — доставка полная: список картинок поста — новый;
//   * «очистить»  — источник прямо сказал, что картинок нет: у поста их нет;
//   * «оставить»  — доставка неполная (или источник картинок не упомянул):
//                   прежние картинки и их файлы остаются как есть.
//
// Про «оставить»: поля обложки и галереи в ответ пишутся `undefined`, а не
// `null` и не `[]`. Для Payload это «поле не передано» — значение берётся из
// прежнего документа, то есть у поста остаются ТЕ ЖЕ картинки. `null` и `[]`
// означали бы «снять обложку/галерею» — то есть вычеркнуть то, что у поста
// было.
//
// ⚠️ ТЕКСТ ПОСТА — часть того же списка (промт КАРМАНА #526). Картинки в
// тексте — upload-узлы, и они тоже перечисляются в «списке картинок поста».
// Правило применялось только к полям «обложка» и «галерея», а текст
// пересобирался из НОВЫХ (частично доставленных) файлов — а те потом
// освобождались как «не дошедшие до поста». Итог: картинки в тексте поста
// МОЛЧА пропадали (FK обнулял upload-узел), хотя правило #492 обещало их
// оставить. Теперь «оставить» значит «оставить и в тексте».
export type MediaDeliveryPlan = {
  /** Что писать в поля «Обложка» и «Галерея» поста. */
  fields: { cover: number | null | undefined; gallery: number[] | undefined }
  /**
   * Какие медиа встраивать в ТЕКСТ поста (upload-узлы).
   *
   * undefined — прежние картинки текста остаются (доставка неполная).
   */
  inlineMediaIds: number[] | undefined
  /** Освобождать ли прежние (заменённые) файлы. */
  releaseStale: boolean
  /** Итог — для журнала доставки и предупреждений. */
  outcome: 'replace' | 'clear' | 'keep'
}

/**
 * План доставки картинок поста.
 *
 * @param expected сколько картинок прислал источник (0 — картинок нет);
 *   `null` — источник картинок не упомянул вовсе
 * @param deliveredIds id доставленных медиа (в порядке: обложка, галерея)
 * @param previousInlineMediaIds какие медиа были встроены в ТЕКСТ прежнего
 *   поста — они и остаются, если доставка неполная
 */
export const planMediaDelivery = (
  expected: number | null,
  deliveredIds: number[],
  previousInlineMediaIds: number[] = [],
): MediaDeliveryPlan => {
  // Источник картинок не упомянул: не знаем, есть ли они у поста, — прежние
  // остаются, и их файлы не трогаем.
  if (expected === null) {
    return {
      fields: { cover: undefined, gallery: undefined },
      inlineMediaIds: previousInlineMediaIds,
      releaseStale: false,
      outcome: 'keep',
    }
  }
  // Источник прислал пост без картинок: у поста их нет — снимаем и
  // освобождаем прежние файлы.
  if (expected === 0) {
    return {
      fields: { cover: null, gallery: [] },
      inlineMediaIds: [],
      releaseStale: true,
      outcome: 'clear',
    }
  }
  // Доставка неполная: прежние картинки остаются, их файлы не трогаем.
  if (deliveredIds.length !== expected) {
    return {
      fields: { cover: undefined, gallery: undefined },
      inlineMediaIds: previousInlineMediaIds,
      releaseStale: false,
      outcome: 'keep',
    }
  }
  // Доставка полная: список картинок заменяется целиком.
  return {
    fields: { cover: deliveredIds[0], gallery: deliveredIds },
    inlineMediaIds: deliveredIds.slice(1),
    releaseStale: true,
    outcome: 'replace',
  }
}

export type FetchedImage = { data: Buffer; mime: string }

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

// Чтение тела ответа потоком с потолком по размеру.
const readCapped = async (response: Response, maxBytes: number): Promise<Buffer> => {
  const body = response.body
  if (!body) {
    const data = Buffer.from(await response.arrayBuffer())
    if (data.length > maxBytes) throw new Error(`too large: ${data.length} bytes`)
    return data
  }
  const reader = body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        throw new Error(`too large: ${size} bytes`)
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks)
}

// Освобождение тела ответа — ОДНО место (промт КАРМАНА #1282).
//
// Причина. Тело, которое не прочитано до конца, держит занятым соединение
// пула (undici) до сборки мусора: соединение не возвращается в пул. А отказов
// в доставке много — протухшая ссылка ВК-CDN (самая частая причина, ради
// которой картинки вообще перекладываются к себе), не-OK ответ, не тот тип
// файла. И конвейер тянет до десяти картинок за раз.
//
// Прежде отказ шёл ДУМЯ путями, и на обоих тело просто оставалось
// непрочитанным: «не-OK ответ» и «размер по заголовку больше потолка». То
// есть правило «тело освобождается» не было написано нигде — значит, и не
// применялось нигде. Ровно тот класс, что проект закрывает для гонок на
// уникальном индексе («правило применено к половине сценария»).
//
// Потолок по размеру при этом не меняется: тело по-прежнему не ЧИТАЕТСЯ
// (читать его — значит положить в память процесса то, что и обрезать нельзя),
// но освобождается.
const releaseBody = (response: Response): void => {
  try {
    const body = response.body
    if (!body) return
    void body.cancel().catch(() => {
      // Отмена не удалась — тело всё равно недоступно.
    })
  } catch {
    // Тело недоступно (или уже освобождено) — освобождать нечего.
  }
}

// Скачивание картинки с потолком по размеру.
//
// Причина: раньше файл целиком читался в память (`arrayBuffer()`), и только
// потом проверялся потолок — картинка на сотни мегабайт успевала лечь в память
// процесса Next, который обслуживает сайт целиком. Теперь потолок проверяется
// по Content-Length ДО чтения, а тело читается потоком с остановкой при
// превышении.
export const fetchImage = async (
  url: string,
  {
    maxBytes,
    timeoutMs,
    fetchImpl = fetch as FetchLike,
  }: { maxBytes: number; timeoutMs: number; fetchImpl?: FetchLike },
): Promise<FetchedImage> => {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) {
    releaseBody(response)
    throw new Error(`HTTP ${response.status}`)
  }
  // Тип — по общему правилу портала (`lib/mediaTypes.ts::mimeEssence`): без
  // параметров и в нижнем регистре. Прежде здесь была своя копия правила
  // (параметры снимались, но к нижнему регистру НЕ приводилось) — и тип уходил
  // в `mimetype` коллекции Media в том регистре, в каком его прислал источник.
  // А список допустимых типов и список точных строк для размеров проверяются
  // РЕГИСТРОЗАВИСИМО ('IMAGE/PNG'.startsWith('image/') — false).
  // Правило одно на портал (промт КАРМАНА #1466).
  const mime = mimeEssence(response.headers.get('content-type') ?? '') || 'image/jpeg'
  const declared = response.headers.get('content-length')
  if (declared && Number(declared) > maxBytes) {
    releaseBody(response)
    throw new Error(`too large: ${declared} bytes`)
  }
  const data = await readCapped(response, maxBytes)
  return { data, mime }
}

// Тело документа для payload.create/update.
//
// ⚠️ `_status` здесь не украшение: при включённых versions.drafts Payload берёт
// состояние документа именно отсюда, а аргумент `draft` сам по себе НЕ
// публикует. Без этой строки пост молча остаётся черновиком при HTTP 201.
export const buildPostData = (input: PostDataInput) => {
  const date = resolvePostDate(input.date, input.existing, input.nowIso)
  // Картинки в ТЕКСТЕ — отдельный список от «обложка + галерея»: при
  // неполной доставке прежние картинки остаются в тексте, а не подменяются
  // новыми (промт КАРМАНА #526). `undefined` — «текст не трогать вовсе».
  const inlineMediaIds =
    input.inlineMediaIds === undefined ? input.mediaIds.slice(1) : input.inlineMediaIds
  return {
    ...(input.publish ? { _status: 'published' as const } : {}),
    title: input.title,
    date,
    // Дата публикации = дата оригинала, если её прислали: иначе хук
    // populatePublishedAt проставит «сегодня», и трёхдневная новость
    // выглядела бы свежей. При повторной доставке без даты от источника
    // остаётся прежняя дата публикации, а не момент доставки.
    publishedAt: input.publishedAt || input.existing?.publishedAt || date,
    section: input.sectionId,
    content: input.keepPreviousContent
      ? // Содержимое не трогаем: «поле не передано» — значение берётся из
        // прежнего документа (промт КАРМАНА #1481).
        undefined
      : input.text || input.videos.length || inlineMediaIds.length
        ? buildContent(input.text, input.videos, inlineMediaIds)
        : undefined,
    cover: input.mediaIds[0],
    gallery: input.mediaIds.length ? input.mediaIds : undefined,
    source: { vkPostId: input.vkPostId, sourceUrl: input.sourceUrl },
  }
}
