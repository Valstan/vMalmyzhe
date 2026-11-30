import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { getSectionBySlug } from '../../../../../../../lib/portal'
import { decodeSlugParam } from '../../../../../../../lib/slugParam'
import { NewsView } from '../../../../../_views/NewsView'

// Пагинация рубрики: /news/section/[slug]/page/2, … ISR.
export const revalidate = 60

type Args = { params: Promise<{ slug: string; n: string }> }

export default async function SectionPageN({ params }: Args) {
  const { slug, n } = await params
  const page = Number(n)
  if (!Number.isInteger(page) || page < 2) notFound()
  return <NewsView sectionSlug={slug} page={page} />
}

export async function generateMetadata({ params }: Args): Promise<Metadata> {
  const { slug, n } = await params
  // Тот же декод, что и в теле страницы (одно правило — lib/slugParam).
  const decoded = decodeSlugParam(slug)
  if (!decoded) return {}
  const section = await getSectionBySlug(decoded)
  if (!section) return {}
  return {
    title: `${section.title} — страница ${n}`,
    description: `Рубрика «${section.title}» — страница ${n}. Новости Малмыжа и района.`,
    // Свой адрес: страницы пагинации рубрики не объявляли свой адрес вовсе
    // (в layout canonical намеренно не задан — «каждая страница объявляет
    // свой адрес сама», см. app/(frontend)/layout.tsx). Ровно этот дефект уже
    // чинили для /news/page/N (31.10).
    alternates: { canonical: `/news/section/${encodeURIComponent(section.slug ?? '')}/page/${n}` },
  }
}
