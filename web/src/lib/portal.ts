import config from '@payload-config'
import { getPayload, type Where } from 'payload'
import { cache } from 'react'

import { degraded, withRetry } from './withRetry'
import { postsSearchWhere } from './likePattern'
import { readSections, type SectionDoc } from './sections'
import { readBanners, type BannerDoc, type BannerZone } from './banners'

// Данные портала (M1): рубрики, активные баннеры, выборки постов.
// Все функции мягко деградируют ([]/null) — сбой одной секции не роняет страницу
// (паттерн withRetry, см. комментарий в withRetry.ts).
//
// Чтение detail-документа по slug (рубрика, новость, страница) обёрнуто в
// `cache` из React: за один серверный рендер Next зовёт чтение дважды — из
// `generateMetadata` и из тела страницы — и `cache` сводит это к одному
// запросу. Вне рендера (юнит-тесты) `cache` просто вызывает функцию.

export type { SectionDoc }
export type { BannerDoc, BannerZone }

export type MediaDoc = {
  id?: string | number
  url?: string | null
  alt?: string | null
  width?: number | null
  height?: number | null
  sizes?: { card?: { url?: string | null } | null } | null
}

export type PostListItem = {
  id: string | number
  title?: string | null
  slug?: string | null
  date?: string | null
  publishedAt?: string | null
  category?: string | null
  section?: SectionDoc | number | null
  cover?: MediaDoc | number | null
}

export const POSTS_PER_PAGE = 20

/**
 * Страница ленты — постов и ЧТО ПРОИЗОШЛО при чтении.
 *
 * `failed` — различение «постов нет» и «ленту не прочитало». Без него пустой
 * список значил оба случая сразу, и страница решала по нему «страницы нет»:
 * сбой чтения давал ложный 404, закэшированный ISR'ом на минуту (промт
 * КАРМАНА #789). Правило — одно на проект: «не знаем» и «нет» — разные вещи.
 */
export type PostsPage = {
  docs: PostListItem[]
  totalPages: number
  totalDocs: number
  /** true — чтение упало (мягкая деградация), а не «постов нет». */
  failed: boolean
}

export async function getSections(): Promise<SectionDoc[]> {
  try {
    return await withRetry(async () => {
      const payload = await getPayload({ config })
      // Чтение рубрик — одно место на проект (lib/sections.ts, промт КАРМАНА
      // #928): коллекция читается ЦЕЛИКОМ, постранично. Раньше здесь стояло
      // `limit: 50, pagination: false` — то есть молчаливое обрезание: рубрики
      // за пределом просто исчезали из меню, без единой ошибки.
      return readSections(payload, 'order')
    })
  } catch (err) {
    return degraded('portal/getSections', [], err)
  }
}

export const getSectionBySlug = cache(async (slug: string): Promise<SectionDoc | null> => {
  // Сбой чтения ПРОБРАСЫВАЕТСЯ — правило «на detail-странице сбой кидает, а
  // не даёт ложный 404» (lib/withRetry.ts). Раньше здесь стоял
  // `degraded(...) → null`, и страница рубрики трактовала null как «рубрики
  // нет» → notFound() → ЛОЖНЫЙ 404, закэшированный ISR'ом на минуту: минутный
  // сбой БД уводил целую рубрику в 404 (промт КАРМАНА #725).
  //
  // «Рубрики нет» — это null (запрос прошёл, документ не найден); «не
  // прочиталось» — ошибка, и её решает вызывающий код.
  return withRetry(async () => {
    const payload = await getPayload({ config })
    const res = await payload.find({
      collection: 'sections',
      where: { slug: { equals: slug } },
      depth: 0,
      limit: 1,
    })
    return (res.docs[0] as SectionDoc | undefined) ?? null
  })
})

// Рубрика для МЕТАДАННЫХ: сбой чтения — пустые метаданные, а не падение
// страницы. Метаданные не обязаны знать про рубрику, но страница обязана
// остаться живой: поэтому здесь мягкая деградация, а в теле страницы —
// пробрасывание (см. getSectionBySlug).
export async function getSectionMeta(slug: string): Promise<SectionDoc | null> {
  try {
    return await getSectionBySlug(slug)
  } catch (err) {
    return degraded('portal/getSectionMeta', null, err)
  }
}

// Активные баннеры зоны: включены вручную И период показа охватывает «сейчас»
// (пустая граница = не ограничено).
//
// Чтение коллекции — одно место на проект (lib/banners.ts, промт КАРМАНА #963):
// раньше витрина читала баннеры своим запросом с молчаливым потолком `limit: 10`
// — то есть баннеры зоны за пределом десяти просто исчезали, без единой ошибки.
// Правило «выборка берётся целиком, постранично» (lib/pagination.ts) до
// баннеров не доезжало.
export async function getBanners(zone: BannerZone): Promise<BannerDoc[]> {
  try {
    return await withRetry(async () => {
      const payload = await getPayload({ config })
      return readBanners(payload, zone)
    })
  } catch (err) {
    return degraded('portal/getBanners', [], err)
  }
}

/**
 * Опубликованный документ коллекции по slug — для detail-страниц новости и
 * статической страницы.
 *
 * Одно место на портал: новость (`_views/PostView.tsx`) и статическая
 * страница (`_views/PageView.tsx`) берут документ отсюда — прежде у каждой
 * была своя одинаковая функция (`getPost`/`getPage`: `payload.find` по slug,
 * `_status: published`, глубина 1, одна запись). Глубина 1 здесь — правило,
 * а не украшение: при ней Payload наполняет upload-узлы lexical, и картинка
 * в тексте не пропадает молча (промт КАРМАНА #1240, `docs/brain/sessions/`).
 *
 * Сбой чтения ПРОБРАСЫВАЕТСЯ (detail-страница: не кэшируем ложный 404).
 * «Документа нет» — это null (запрос прошёл, документ не найден).
 */
export const findPublishedBySlug = cache(
  async <T>(collection: 'posts' | 'pages', slug: string): Promise<T | null> =>
    withRetry(async () => {
      const payload = await getPayload({ config })
      const res = await payload.find({
        collection,
        where: { slug: { equals: slug }, _status: { equals: 'published' } },
        depth: 1,
        limit: 1,
      })
      return (res.docs[0] as T | undefined) ?? null
    }),
)

export async function findPosts({
  sectionId,
  q,
  page = 1,
  limit = POSTS_PER_PAGE,
}: {
  sectionId?: number
  q?: string
  page?: number
  limit?: number
} = {}): Promise<PostsPage> {
  try {
    return await withRetry(async () => {
      const payload = await getPayload({ config })
      const and: Where[] = [{ _status: { equals: 'published' } }]
      if (sectionId) and.push({ section: { equals: sectionId } })
      // Поисковый запрос — литерал, а не шаблон LIKE: символы `%` и `_` в
      // запросе человека не должны превращаться в «любая последовательность»
      // и «любой символ» (одно правило — lib/likePattern.ts).
      if (q) and.push(postsSearchWhere(q))
      const res = await payload.find({
        collection: 'posts',
        where: { and },
        sort: '-date',
        depth: 1, // section + cover для карточек ленты
        page,
        limit,
      })
      return {
        docs: res.docs as PostListItem[],
        totalPages: res.totalPages,
        totalDocs: res.totalDocs,
        failed: false,
      }
    })
  } catch (err) {
    // Сбой чтения — НЕ «постов нет»: мягкая деградация остаётся (одна
    // сбойная выборка не должна ронять страницу), но вызывающий код обязан
    // узнать, что список пуст НЕ из-за отсутствия постов. Иначе страница
    // пагинации отвечает «такой страницы нет» и ISR кэширует ложный 404
    // (промт КАРМАНА #789).
    return degraded(
      'portal/findPosts',
      { docs: [], totalPages: 0, totalDocs: 0, failed: true },
      err,
    )
  }
}
