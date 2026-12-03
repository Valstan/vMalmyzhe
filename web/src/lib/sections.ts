import type { Payload } from 'payload'

import { PAGE_SIZE, readAllPages } from './pagination'

// Рубрики — ОДНО место чтения на проект (промт КАРМАНА #928).
//
// Причина. Коллекцию `sections` читали ДВА места, и каждое — по-своему:
//
// - `lib/portal.ts::getSections` — `limit: 50, pagination: false`;
// - `lib/machineFeeds.ts::readFeedSections` — `limit: 100, pagination: false`.
//
// Одна коллекция — две реализации чтения, два молчаливых потолка, и оба
// обрезали выборку без единой ошибки: правило «выборка берётся ЦЕЛИКОМ, а не
// первыми N» (lib/pagination.ts, промт КАРМАНА #911) до рубрик не доезжало.
// Правка в одной копии не доезжала до другой — ровно тот дефект («правка в
// одной копии — не правка, а расхождение»), который проект закрывал уже
// несколько раз (#875 — адреса ленты, #895 — отбор документов для ссылок на
// медиа, #911 — сам постраничный сбор).
//
// Теперь чтение рубрик — одно место и одно правило: целиком, постранично, без
// молчаливого обрезания. Порядок — по желанию потребителя: сайт сортирует
// рубрики по полю `order` (так в меню), машинный канал — как в базе (Payload
// сортирует по внутреннему `_order`). Прежнее поведение обоих потребителей
// сохранено.

export type SectionDoc = {
  id: number
  title?: string | null
  slug?: string | null
  description?: string | null
  order?: number | null
}

/**
 * Рубрики — целиком, постранично.
 *
 * `sort` — по желанию потребителя: `order` для сайта (порядок в меню), без
 * сортировки — как в базе.
 */
export const readSections = async (payload: Payload, sort?: string): Promise<SectionDoc[]> =>
  readAllPages<SectionDoc>(async (page) => {
    const res = await payload.find({
      collection: 'sections',
      sort,
      depth: 0,
      limit: PAGE_SIZE,
      page,
      pagination: true,
    })
    return { docs: res.docs as SectionDoc[], totalPages: res.totalPages }
  })
