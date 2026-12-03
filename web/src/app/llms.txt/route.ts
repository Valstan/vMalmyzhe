import config from '@payload-config'
import { getPayload } from 'payload'

import { postDateIso, postVisibleDate } from '../../lib/format'
import { extractText } from '../../lib/lexicalText'
import { feedUnavailable, readFeedPosts, readFeedSections } from '../../lib/machineFeeds'
import { CONTACTS, SITE_DESC, SITE_NAME, SITE_URL } from '../../lib/site'

// /llms.txt — краткая карта сайта для языковых моделей (складывающийся стандарт
// llmstxt.org). Зачем отдельно от sitemap.xml: sitemap отдаёт голые адреса, а
// модели, отвечающие на вопрос «что происходит в Малмыже», выигрывают от
// готовой выжимки — что за сайт, какие разделы, какие свежие материалы и о чём
// каждый. Это дешёвый способ попасть в ответ, а не остаться списком ссылок.
//
// force-dynamic — как в sitemap: строим против реальной прод-БД, не запекаем.
export const dynamic = 'force-dynamic'

// Первые осмысленные слова из lexical-контента — одной строкой.
// Правило «плейн-текст из lexical» одно на весь проект — lib/lexicalText
// (там же, откуда description для метаданных и выжимка в rss.xml). Копия в
// этом файле разъезжалась с копиями: правило обрезки разное.
const SUMMARY_LIMIT = 180

export async function GET(): Promise<Response> {
  let posts: Awaited<ReturnType<typeof readFeedPosts>>
  let sections: Awaited<ReturnType<typeof readFeedSections>>
  try {
    const payload = await getPayload({ config })
    sections = await readFeedSections(payload)
    posts = await readFeedPosts(payload)
  } catch (e) {
    // Сбой чтения — НЕ «материалов нет». Раньше ошибка базы глоталась, и канал
    // отдавал 200 с почти пустым файлом (и кэшем на 15 минут): для модели это
    // выглядело как «на сайте нет ничего». Теперь — 503 и без кэша: «попробуй
    // позже» (промт КАРМАНА #895).
    return feedUnavailable('llms.txt', e)
  }

  const lines: string[] = [
    `# ${SITE_NAME}`,
    '',
    `> ${SITE_DESC}`,
    '',
    'Городской портал Малмыжа и Малмыжского района Кировской области (Россия).',
    'Материалы на русском языке. Источник большинства новостей — сообщество',
    '«Малмыж-Инфо» ВКонтакте; на каждой новости стоит ссылка на оригинал.',
    '',
  ]

  if (sections.length) {
    lines.push('## Разделы', '')
    for (const s of sections) {
      if (!s.slug) continue
      lines.push(`- [${s.title ?? s.slug}](${SITE_URL}/news/section/${encodeURIComponent(s.slug)})`)
    }
    lines.push('')
  }

  if (posts.length) {
    lines.push('## Свежие материалы', '')
    for (const p of posts) {
      if (!p.slug) continue
      // Дата новости — по тому же правилу, что и на сайте (lib/format.ts):
      // по московскому времени. Раньше здесь был `slice(0, 10)` от ISO-строки,
      // то есть по-UTC, — и для вечернего поста llms.txt называл дату на
      // день раньше, чем её показывал сайт (промт КАРМАНА #554).
      const date = postDateIso(postVisibleDate(p))
      const section =
        typeof p.section === 'object' && p.section?.title ? ` · ${p.section.title}` : ''
      const summary = extractText(p.content, SUMMARY_LIMIT)
      lines.push(
        `- [${p.title ?? p.slug}](${SITE_URL}/news/${encodeURIComponent(p.slug)})` +
          ` — ${date}${section}${summary ? `. ${summary}` : ''}`,
      )
    }
    lines.push('')
  }

  lines.push('## Ещё', '', `- [Все новости](${SITE_URL}/news)`, `- [Поиск](${SITE_URL}/search)`, '')

  // Контакты организации текстом (п.1–2 чек-листа D-088, решение владельца 29.09:
  // состав из Портфолио). Уличного адреса нет — только место обслуживания выше.
  lines.push(
    '## Контакты организации',
    '',
    `- Телефон: ${CONTACTS.phoneLabel}`,
    `- Telegram: ${CONTACTS.telegramLabel} (${CONTACTS.telegram})`,
    `- Почта: ${CONTACTS.email}`,
    '',
  )

  return new Response(lines.join('\n'), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=0, s-maxage=900, stale-while-revalidate=3600',
    },
  })
}
