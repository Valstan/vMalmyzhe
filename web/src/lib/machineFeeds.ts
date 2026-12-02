import type { Payload } from 'payload'

// Машинные каналы портала: RSS, llms.txt и карта сайта.
//
// Правило одно на все каналы: сбой чтения — НЕ «статей нет». Канал, которому
// не удалось прочитать базу, отвечает 503 (карта сайта — падает с 500), но НЕ
// пустым или обрезанным списком: агрегатор и краулер принимают 200 с пустой
// лентой за «новостей нет» и уходят, а 503 означает «попробуй позже».
//
// Причина (промт КАРМАНА #895). rss.xml и llms.txt глотали ошибку базы и
// отдавали 200 с ПУСТОЙ лентой — да ещё с кэшем на 15 минут. То есть минутный
// сбой базы выглядел для машин как «портал перестал публиковать», и пустая
// лента залипала в кэше. Правило «не знаем» и «нет» — разные вещи (смотри
// lib/portal.ts, промт КАРМАНА #789) — на машинных каналах оно до сих пор не
// действовало, хотя для сайта действует.
//
// Здесь же — общие выборки: RSS и llms.txt брали опубликованные посты
// одинаково, но писали это правило дважды (два запроса, два типа документа).

/** Сколько свежих постов отдаёт лента (RSS и llms.txt — одинаково). */
const FEED_POSTS_LIMIT = 50

/** Сколько документов берём за раз при постраничном сборе. */
const PAGE_SIZE = 500

/** Сколько страниц в выборке (страховка от бесконечного цикла). */
const pagesOf = (res: { totalPages?: number }): number =>
  typeof res.totalPages === 'number' && res.totalPages > 0 ? res.totalPages : 1

export type FeedPost = {
  title?: string | null
  slug?: string | null
  date?: string | null
  publishedAt?: string | null
  content?: unknown
  section?: { title?: string | null } | number | null
}

export type FeedSection = {
  title?: string | null
  slug?: string | null
}

/**
 * Свежие посты для RSS и llms.txt — одна выборка, одно правило.
 *
 * Ошибку чтения НЕ глотает: вызывающий решает, что ответить (см.
 * feedUnavailable) — «статей нет» и «прочитать не удалось» не одно и то же.
 */
export const readFeedPosts = async (payload: Payload): Promise<FeedPost[]> => {
  const res = await payload.find({
    collection: 'posts',
    where: { _status: { equals: 'published' } },
    sort: '-date',
    depth: 1, // раздел и обложка — нужны в карточке ленты
    limit: FEED_POSTS_LIMIT,
  })
  return res.docs as FeedPost[]
}

/** Рубрики для llms.txt. */
export const readFeedSections = async (payload: Payload): Promise<FeedSection[]> => {
  const res = await payload.find({
    collection: 'sections',
    depth: 0,
    limit: 100,
    pagination: false,
  })
  return res.docs as FeedSection[]
}

/**
 * Все опубликованные документы коллекции — для карты сайта.
 *
 * Сбор постранично: молчаливого обрезания быть не должно (промт КАРМАНА
 * #875). Раньше карта сайта брала `limit: 1000` с `pagination: false` — то
 * есть молча обрезалась на тысяче постов.
 */
export const readAllPublished = async <T>(payload: Payload, collection: 'posts' | 'pages' | 'sections'): Promise<T[]> => {
  const docs: T[] = []
  let page = 1
  for (;;) {
    const res = await payload.find({
      collection,
      where: collection === 'sections' ? undefined : { _status: { equals: 'published' } },
      depth: 0,
      limit: PAGE_SIZE,
      page,
      pagination: true,
    })
    docs.push(...(res.docs as T[]))
    if (page >= pagesOf(res)) break
    page += 1
  }
  return docs
}

/**
 * Ответ «канал временно недоступен»: 503 и без кэша.
 *
 * Без `no-store` пустая лента (или пустая карта) залипла бы в кэше на 15
 * минут — и после починки базы агрегатор ещё долго видел бы «новостей нет».
 */
export const feedUnavailable = (where: string, err: unknown): Response => {
  console.error(`[${where}] чтение не удалось:`, err instanceof Error ? err.message : err)
  return new Response('Канал временно недоступен: не удалось прочитать данные.', {
    status: 503,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}
