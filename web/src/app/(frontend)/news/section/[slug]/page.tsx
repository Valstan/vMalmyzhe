import type { Metadata } from 'next'

import { getSectionMeta } from '../../../../../lib/portal'
import { decodeSlugParam } from '../../../../../lib/slugParam'
import { sectionPath } from '../../../../../lib/postPaths'
import { NewsView } from '../../../_views/NewsView'

// Страница рубрики: /news/section/[slug] (M1). Статичный сегмент section
// выигрывает у динамического /news/[slug] — коллизий с постами нет. ISR.
export const revalidate = 60

type Args = { params: Promise<{ slug: string }> }

export default async function SectionPage({ params }: Args) {
  const { slug } = await params
  return <NewsView sectionSlug={slug} />
}

export async function generateMetadata({ params }: Args): Promise<Metadata> {
  const { slug } = await params
  // Тот же декод, что и в теле страницы (одно правило — lib/slugParam):
  // иначе рубрика с кириллическим slug не находилась и метаданных не было.
  const decoded = decodeSlugParam(slug)
  if (!decoded) return {}
  // Рубрика для метаданных: сбой чтения — пустые метаданные, а не падение
  // страницы (тело страницы при сбое пробрасывает ошибку — см. NewsView).
  const section = await getSectionMeta(decoded)
  if (!section) return {}
  return {
    title: section.title,
    // Пустой description рубрики наследовал бы общий SITE_DESC дублем
    // (замечание Вебмастера 29.09) — подставляем формулу с именем рубрики.
    description:
      section.description || `Новости рубрики «${section.title}» — Малмыж и Малмыжский район.`,
    alternates: { canonical: sectionPath(section.slug) },
  }
}
