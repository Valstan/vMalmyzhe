import config from '@payload-config'
import { getPayload } from 'payload'

import { postUrl } from '../../lib/postPaths'
import { postVisibleDate } from '../../lib/format'
import { extractText } from '../../lib/lexicalText'
import { feedUnavailable, readFeedPosts, type FeedPost } from '../../lib/machineFeeds'
import { SITE_DESC, SITE_NAME, SITE_URL } from '../../lib/site'

// /rss.xml — лента новостей. Нужна не столько людям, сколько машинам: агрегаторы
// и краулиеры (в том числе тех, кто наполняет ответы нейросетей) забирают свежее
// именно так, не выкачивая сайт целиком. Для новостного портала это самый
// дешёвый канал регулярной индексации.
export const dynamic = 'force-dynamic'

const escape = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

// Правило «плейн-текст из lexical» одно на весь проект — lib/lexicalText
// (там же, откуда description для метаданных). Копия в этом файле разъезжалась
// с копией в llms.txt: правило обрезки разное.
const RSS_TEXT_LIMIT = 400

export async function GET(): Promise<Response> {
  let posts: FeedPost[]
  try {
    const payload = await getPayload({ config })
    posts = await readFeedPosts(payload)
  } catch (e) {
    // Сбой чтения — НЕ «новостей нет». Раньше ошибка базы глоталась, и канал
    // отдавал 200 с пустой лентой (и кэшем на 15 минут): для агрегатора это
    // выглядело как «портал перестал публиковать». Теперь — 503 и без кэша:
    // «попробуй позже» (промт КАРМАНА #895).
    return feedUnavailable('rss', e)
  }

  const items: string[] = []
  for (const p of posts) {
    if (!p.slug) continue
    const url = postUrl(p.slug)
    const stamp = postVisibleDate(p)
    const category =
      typeof p.section === 'object' && p.section?.title
        ? `\n      <category>${escape(p.section.title)}</category>`
        : ''
    items.push(
      `    <item>
      <title>${escape(p.title ?? '')}</title>
      <link>${escape(url)}</link>
      <guid isPermaLink="true">${escape(url)}</guid>${category}
      ${stamp ? `<pubDate>${new Date(stamp).toUTCString()}</pubDate>` : ''}
      <description>${escape(extractText(p.content, RSS_TEXT_LIMIT))}</description>
    </item>`,
    )
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escape(SITE_NAME)}</title>
    <link>${escape(SITE_URL)}</link>
    <description>${escape(SITE_DESC)}</description>
    <language>ru</language>
    <atom:link href="${escape(`${SITE_URL}/rss.xml`)}" rel="self" type="application/rss+xml"/>
${items.join('\n')}
  </channel>
</rss>
`

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=0, s-maxage=900, stale-while-revalidate=3600',
    },
  })
}
