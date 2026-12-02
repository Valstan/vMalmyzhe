import type { Payload } from 'payload'

import { contentMediaIds, postMediaIds, toMediaId } from './ingest'

// Медиа, на которые ещё кто-то ссылается.
//
// Проверка обязательна: внешние ключи на media — `set null` (обложка поста,
// картинка баннера, обложка страницы) и `cascade` (галерея), то есть удаление
// файла, который ещё где-то нужен, МОЛЧА убрал бы картинку с чужого места —
// без единой ошибки. А на картинку в ТЕКСТЕ внешнего ключа нет вовсе (ссылка
// лежит прямо в jsonb), там исчезновение выглядит ещё тише: узел остаётся, а
// картинки нет.
//
// ⚠️ Выборка документов должна быть НЕ УЖЕ правила (промт КАРМАНА #895).
// Раньше посты искались по обложке и галерее, а страницы — только по обложке,
// и по найденному документу считались ссылки по полному правилу (обложка +
// галерея + ТЕКСТ). Но документ, у которого картинка есть ТОЛЬКО в ТЕКСТЕ, в
// такую выборку не попадал — и его ссылка оставалась невидимой: файл считался
// свободным и удалялся, а картинка в тексте исчезала молча. Правило было
// применено к половине источников, а отбор шёл по узкому признаку.
//
// Поэтому здесь посты, страницы и баннеры читаются ЦЕЛИКОМ, и ссылки
// считаются тем же правилом (postMediaIds / contentMediaIds), что и в
// остальных местах. Отбор по признаку «у документа есть ссылка на этот файл»
// в базе сделать нельзя: Payload не умеет спрашивать richtext (Postgres не
// сравнивает jsonb строкой — `like` по такому полю падает), а обходить всю
// коллекцию по id нельзя было бы без второго правила.
//
// Цена решения: на освобождении файлов читаются все посты и страницы портала.
// Обе коллекции небольшие (посты — сотни, страницы — десятки), а операция
// идёт только при замене картинок в посте, то есть редко.

/** Сколько документов берём за раз. Обрезать выборку молча нельзя. */
const PAGE_SIZE = 500

/** Сколько страниц в выборке (страховка от бесконечного цикла). */
const pagesOf = (res: { totalPages?: number }): number =>
  typeof res.totalPages === 'number' && res.totalPages > 0 ? res.totalPages : 1

// Чтение коллекции постранично: пока сервер отдаёт страницы, берём все.
const readAll = async <T>(
  fetchPage: (page: number) => Promise<{ docs: T[]; totalPages?: number }>,
): Promise<T[]> => {
  const docs: T[] = []
  let page = 1
  for (;;) {
    const res = await fetchPage(page)
    docs.push(...res.docs)
    if (page >= pagesOf(res)) break
    page += 1
  }
  return docs
}

type PostLike = { cover?: unknown; gallery?: unknown; content?: unknown }
type PageLike = { heroImage?: unknown; content?: unknown }
type BannerLike = { image?: unknown }

/**
 * Из переданного списка — те медиа, на которые кто-то ещё ссылается.
 *
 * Смысл ответа: «эти файлы можно освобождать». В ответе — только id из
 * переданного списка, чтобы вызывающий не разбирался с чужими.
 */
export const collectReferencedMediaIds = async (
  payload: Payload,
  ids: number[],
): Promise<Set<number>> => {
  const referenced = new Set<number>()
  if (!ids.length) return referenced

  const wanted = new Set(ids)
  const take = (id: number | undefined): void => {
    if (id !== undefined && wanted.has(id)) referenced.add(id)
  }

  // Посты: обложка, галерея и картинки в ТЕКСТЕ — одним правилом
  // (postMediaIds). Черновики тоже: несохранённая правка редактора — это
  // ссылка, и файл под её рукой удалять нельзя.
  const posts = await readAll<PostLike>(async (page) => {
    const res = await payload.find({
      collection: 'posts',
      select: { cover: true, gallery: true, content: true },
      depth: 0,
      draft: true,
      limit: PAGE_SIZE,
      page,
      pagination: true,
    })
    return { docs: res.docs as PostLike[], totalPages: res.totalPages }
  })
  for (const post of posts) {
    for (const id of postMediaIds(post)) take(id)
  }

  // Баннеры: картинка баннера (внешний ключ — set null, то есть при удалении
  // файла ссылка молча уходит в null).
  const banners = await readAll<BannerLike>(async (page) => {
    const res = await payload.find({
      collection: 'banners',
      select: { image: true },
      depth: 0,
      limit: PAGE_SIZE,
      page,
      pagination: true,
    })
    return { docs: res.docs as BannerLike[], totalPages: res.totalPages }
  })
  for (const banner of banners) {
    take(toMediaId(banner.image))
  }

  // Страницы: обложка и картинки в ТЕКСТЕ (в тексте внешнего ключа нет —
  // ссылка лежит в jsonb, и без проверки картинка исчезала молча).
  const pages = await readAll<PageLike>(async (page) => {
    const res = await payload.find({
      collection: 'pages',
      select: { heroImage: true, content: true },
      depth: 0,
      draft: true,
      limit: PAGE_SIZE,
      page,
      pagination: true,
    })
    return { docs: res.docs as PageLike[], totalPages: res.totalPages }
  })
  for (const page of pages) {
    take(toMediaId(page.heroImage))
    for (const id of contentMediaIds(page.content)) take(id)
  }

  return referenced
}
