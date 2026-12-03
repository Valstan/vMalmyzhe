import type { Payload } from 'payload'

import { PAGE_SIZE, readAllPages } from './pagination'
import { readSections } from './sections'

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

// Постраничный сбор и размер страницы — одно место на проект
// (lib/pagination.ts, промт КАРМАНА #911): правило «выборка берётся целиком,
// молчаливого обрезания нет» было написано здесь копией и разъехалось с
// копией в lib/mediaReferences.ts.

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
  // Чтение рубрик — одно место на проект (lib/sections.ts, промт КАРМАНА #928).
  // Раньше здесь стояло `limit: 100, pagination: false` — молчаливое обрезание
  // рубрик (и своя копия чтения коллекции рядом с копией в lib/portal.ts).
  return readSections(payload)
}

/**
 * Все опубликованные документы коллекции — для карты сайта.
 *
 * Сбор постранично: молчаливого обрезания быть не должно (промт КАРМАНА
 * #875). Раньше карта сайта брала `limit: 1000` с `pagination: false` — то
 * есть молча обрезалась на тысяче постов.
 *
 * Рубрик тут нет: их читает `lib/sections.ts` (одно место на проект, промт
 * КАРМАНА #928) — иначе коллекцию рубрик читали три места, каждое по-своему.
 */
export const readAllPublished = async <T>(payload: Payload, collection: 'posts' | 'pages'): Promise<T[]> =>
  readAllPages<T>(async (page) => {
    const res = await payload.find({
      collection,
      where: { _status: { equals: 'published' } },
      depth: 0,
      limit: PAGE_SIZE,
      page,
      pagination: true,
    })
    return { docs: res.docs as T[], totalPages: res.totalPages }
  })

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
