import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { cache } from 'react'

import { SITE_NAME } from '../../../lib/site'
import { pagePath } from '../../../lib/postPaths'
import { decodeSlugParam } from '../../../lib/slugParam'
import { degraded } from '../../../lib/withRetry'
import { metaDescription } from '../../../lib/lexicalText'
import { findPublishedBySlug } from '../../../lib/portal'
import { RichText } from '../../../lib/RichText'

type PageDoc = {
  title?: string | null
  content?: unknown
}

// Чтение страницы по slug — общее правило `lib/portal.ts::findPublishedBySlug`
// (глубина 1 там: при ней наполняются картинки в тексте, промт КАРМАНА #1240;
// прежде здесь была своя копия правила). `cache` (React) — один запрос на
// рендер: `generateMetadata` (`pageMeta`) и тело (`PageView`) читают одну и ту
// же страницу. Вне рендера (юнит-тесты) `cache` просто вызывает функцию.
const getPage = cache((slug: string) => findPublishedBySlug<PageDoc>('pages', slug))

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
