import type { MetadataRoute } from 'next'

import { getPayload } from 'payload'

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

type Coll = 'pages' | 'posts'
type Doc = { slug?: string | null; updatedAt?: string | null }

// Сколько документов берём за раз. Сбор идёт ПОСТРАНИЧНО: молчаливого
// обрезания быть не должно (промт КАРМАНА #875).
//
// Причина. Сбор брала `limit: 1000` с `pagination: false` — то есть молча
// обрезалась на тысяче постов: всё, что дальше, выпадало из карты сайта, и
// старые новости теряли адрес у робота. Молчаливого обрезания здесь быть не
// должно: карта сайта — это список всех опубликованных адресов.
const PAGE_SIZE = 500

// Сколько страниц в выборке (страховка от бесконечного цикла: если сервер
// вернул неожиданный ответ, берём одну страницу и выходим).
const pagesOf = (res: { totalPages?: number }): number =>
  typeof res.totalPages === 'number' && res.totalPages > 0 ? res.totalPages : 1

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = [
    { url: `${SITE_URL}/`, changeFrequency: 'daily', priority: 1 },
    { url: `${SITE_URL}/news`, changeFrequency: 'daily', priority: 0.8 },
  ]

  let payload: Awaited<ReturnType<typeof getPayload>>
  try {
    payload = await getPayload({ config })
  } catch (e) {
    console.error('[sitemap] getPayload failed:', e)
    return entries
  }

  const collect = async (collection: Coll, prefix: string) => {
    try {
      let page = 1
      for (;;) {
        const res = await payload.find({
          collection,
          where: { _status: { equals: 'published' } },
          depth: 0,
          limit: PAGE_SIZE,
          page,
          pagination: true,
        })
        for (const doc of res.docs as Doc[]) {
          if (!doc.slug) continue
          entries.push({
            url: `${SITE_URL}${prefix}/${encodeURIComponent(doc.slug)}`,
            lastModified: doc.updatedAt ? new Date(doc.updatedAt) : undefined,
            changeFrequency: 'weekly',
          })
        }
        if (page >= pagesOf(res)) break
        page += 1
      }
    } catch (e) {
      console.error(`[sitemap] ${collection} query failed:`, e)
    }
  }

  await collect('pages', '/pages')
  await collect('posts', '/news')

  // Рубрики (без версий/_status — фильтр не нужен).
  try {
    let page = 1
    for (;;) {
      const res = await payload.find({
        collection: 'sections',
        depth: 0,
        limit: PAGE_SIZE,
        page,
        pagination: true,
      })
      for (const doc of res.docs as Doc[]) {
        if (!doc.slug) continue
        entries.push({
          url: `${SITE_URL}/news/section/${encodeURIComponent(doc.slug)}`,
          changeFrequency: 'daily',
          priority: 0.7,
        })
      }
      if (page >= pagesOf(res)) break
      page += 1
    }
  } catch (e) {
    console.error('[sitemap] sections query failed:', e)
  }

  return entries
}
