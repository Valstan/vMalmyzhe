import type { MetadataRoute } from 'next'

import { getPayload } from 'payload'

import { readAllPublished } from '../lib/machineFeeds'
import { readSections } from '../lib/sections'
import { SITE_URL } from '../lib/site'
import config from '../payload.config'

// /sitemap.xml — страницы (Pages), новости (Posts) + статические маршруты.
//
// force-dynamic — строим в рантайме против реальной прод-БД, НЕ пререндерим в сборке
// (иначе в бандл запекается вырожденный sitemap против пустой build-БД).

export const dynamic = 'force-dynamic'

// Базовый URL — тот же, что у robots.txt (lib/site.ts). Свой baseUrl в этом
// файле означал другое правило того же самого: robots.txt объявлял
// «https://<домен>/sitemap.xml», а сам sitemap собирал адреса от
// NEXT_PUBLIC_SERVER_URL с запасным «http://localhost:3004» (промт КАРМАНА #422).

type Doc = { slug?: string | null; updatedAt?: string | null }

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = [
    { url: `${SITE_URL}/`, changeFrequency: 'daily', priority: 1 },
    { url: `${SITE_URL}/news`, changeFrequency: 'daily', priority: 0.8 },
  ]

  try {
    const payload = await getPayload({ config })

    for (const [collection, prefix] of [
      ['pages', '/pages'],
      ['posts', '/news'],
    ] as const) {
      const docs = await readAllPublished<Doc>(payload, collection)
      for (const doc of docs) {
        if (!doc.slug) continue
        entries.push({
          url: `${SITE_URL}${prefix}/${encodeURIComponent(doc.slug)}`,
          lastModified: doc.updatedAt ? new Date(doc.updatedAt) : undefined,
          changeFrequency: 'weekly',
        })
      }
    }

    // Рубрики (без версий/_status — фильтр не нужен). Чтение рубрик — одно
    // место на проект (lib/sections.ts, промт КАРМАНА #928): раньше карта
    // читала коллекцию рубрик своей копией (readAllPublished), а сайт и
    // llms.txt — ещё двумя.
    const sections = await readSections(payload)
    for (const doc of sections) {
      if (!doc.slug) continue
      entries.push({
        url: `${SITE_URL}/news/section/${encodeURIComponent(doc.slug)}`,
        changeFrequency: 'daily',
        priority: 0.7,
      })
    }
  } catch (e) {
    // Сбой чтения — НЕ «карта из трёх адресов». Раньше ошибка базы глоталась, и
    // робот получал 200 с обрезанной картой: для него это «этих адресов у
    // сайта нет», и старые новости выпадали из индекса. Теперь ошибка
    // пробрасывается (Next ответит 500, робот придёт позже), и в журнале
    // видно, ЧТО случилось (промт КАРМАНА #895).
    console.error('[sitemap] чтение не удалось:', e)
    throw e
  }

  return entries
}
