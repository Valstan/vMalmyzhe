import type { Payload } from 'payload'

import { PAGE_SIZE, readAllPages } from './pagination'

// Баннеры — ОДНО место чтения на проект (промт КАРМАНА #963).
//
// Причина. Витрина (шапка, сайдбар, зона «в ленте») читала коллекцию баннеров
// СВОИМ запросом с молчаливым потолком `limit: 10`: баннеры зоны за пределом
// десяти просто исчезали с витрины, без единой ошибки. Правило «выборка
// берётся ЦЕЛИКОМ, постранично, молчаливого обрезания быть не должно»
// (lib/pagination.ts, промт КАРМАНА #911) до баннеров не доезжало — ровно как
// до рубрик до промта КАРМАНА #928 (там три копии чтения и два молчаливых
// потолка).
//
// Почему молчаливый потолк — это дефект, а не «мелочь»: редактор заводит
// баннеры в админке без всякого ограничения, а витрина показывала первые
// десять и молчала. Баннер на проде просто не появлялся — и узнать об этом
// можно было только глазами владельца.
//
// Теперь чтение баннеров — одно место и одно правило: целиком, постранично,
// без молчаливого обрезания. Порядок и условия показа — прежние: зона,
// ручной выключатель, период показа.

export type BannerZone = 'header' | 'sidebar' | 'feed'

export type BannerDoc = {
  id: number
  title?: string | null
  zone?: BannerZone | null
  image?: unknown
  link?: string | null
}

/**
 * Активные баннеры зоны — целиком, постранично.
 *
 * Условия показа — прежние: зона, ручной выключатель `active`, период
 * показа (`startDate`/`endDate`; пустая граница — не ограничено). «Сейчас»
 * берётся один раз на чтение — как и раньше.
 */
export const readBanners = async (payload: Payload, zone: BannerZone): Promise<BannerDoc[]> => {
  const now = new Date().toISOString()
  return readAllPages<BannerDoc>(async (page) => {
    const res = await payload.find({
      collection: 'banners',
      where: {
        and: [
          { zone: { equals: zone } },
          { active: { equals: true } },
          { or: [{ startDate: { exists: false } }, { startDate: { less_than_equal: now } }] },
          { or: [{ endDate: { exists: false } }, { endDate: { greater_than_equal: now } }] },
        ],
      },
      depth: 1,
      limit: PAGE_SIZE,
      page,
      pagination: true,
    })
    return { docs: res.docs as BannerDoc[], totalPages: res.totalPages }
  })
}
