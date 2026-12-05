import type { Metadata } from 'next'
import config from '@payload-config'
import { getPayload } from 'payload'
import { notFound } from 'next/navigation'

import { SITE_NAME } from '../../../lib/site'
import { pagePath } from '../../../lib/postPaths'
import { decodeSlugParam } from '../../../lib/slugParam'
import { degraded, withRetry } from '../../../lib/withRetry'
import { metaDescription } from '../../../lib/lexicalText'
import { RichText } from '../../../lib/RichText'

type PageDoc = {
  title?: string | null
  content?: unknown
}

async function getPage(slug: string): Promise<PageDoc | null> {
  return withRetry(async () => {
    const payload = await getPayload({ config })
    const res = await payload.find({
      collection: 'pages',
      where: { slug: { equals: slug }, _status: { equals: 'published' } },
      // ⚠️ Глубина — не украшение (промт КАРМАНА #1240). Картинка в тексте
      // страницы — узел `upload` лексикала, и Payload НАПОЛНЯЕТ его документом
      // медиа только при глубине ≥ 1 (правило заполнения узлов lexical:
      // `shouldPopulate = depth && currentDepth <= depth`).
      //
      // При `depth: 0` значение узла остаётся сырым id, у страницы нет ни
      // обложки, ни галереи (карты медиа у неё пустая) — и `RichText` рисовал
      // на месте картинки НИЧЕГО. То есть редактор вставлял картинку в
      // «О проекте» / «Разместить рекламу», страница её сохраняла, а на сайте
      // картинки не было: ни ошибки, ни строки в журнале. Ровно тот класс, что
      // закрыт для картинок в тексте новости (промты #526, #875, #895).
      //
      // Новости читаются с той же глубиной (`_views/PostView.tsx::getPost`) —
      // правило одно на портал: «страница/новость читается с глубиной, при
      // которой картинки в тексте наполняются».
      depth: 1,
      limit: 1,
    })
    return (res.docs[0] as PageDoc | undefined) ?? null
  })
}

export async function pageMeta(slug: string): Promise<Metadata> {
  try {
    // Сегмент пути приходит percent-экранированным, и декодировать его надо
    // ОДИНАКОВО с телом страницы. Раньше метаданные искали страницу по сырому
    // параметру, а тело — по декодированному: для страницы с кириллическим
    // slug метаданные не находились вовсе (пустые title/description и НИКАКОГО
    // canonical — ровно тот дубль, который чинили 31.10). Битая
    // экранировка — «такой страницы нет», а не падение (раньше был 500).
    const decoded = decodeSlugParam(slug)
    if (!decoded) return {}
    const page = await getPage(decoded)
    if (!page) return {}
    // Description из первого абзаца — иначе страница наследует общий SITE_DESC
    // и Вебмастер видит дубли (замечание 29.09, D-088 п.3). Пусто — явный
    // фолбэк SITE_DESC (мандат 01.10, Р1).
    return {
      title: page.title || SITE_NAME,
      description: metaDescription(page.content),
      // Свой адрес: без него страница объявляла канонической главную (31.10).
      // Кодируем ДЕКОДИРОВАННЫЙ slug: параметр приходит уже закодированным,
      // и encodeURIComponent поверх давал двойное экранирование ('%25D0%BF…')
      // — канонический адрес вёл бы в никуда.
      alternates: { canonical: pagePath(decoded) },
    }
  } catch (err) {
    return degraded('PageView/pageMeta', {}, err)
  }
}

export async function PageView({ slug }: { slug: string }) {
  // Сбой чтения пробрасываем (не кэшируем ложный 404 под ISR); реальное
  // отсутствие → notFound().
  const decoded = decodeSlugParam(slug)
  if (!decoded) notFound()
  const page = await getPage(decoded)
  if (!page) notFound()

  return (
    <article>
      <h1>{page.title}</h1>
      <RichText data={page.content} />
    </article>
  )
}
