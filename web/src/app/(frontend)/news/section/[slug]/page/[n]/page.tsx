import type { Metadata } from 'next'

import { parseFeedPageNumber } from '../../../../../../../lib/pageNumber'
import { getSectionMeta } from '../../../../../../../lib/portal'
import { decodeSlugParam } from '../../../../../../../lib/slugParam'
import { sectionFeedPagePath } from '../../../../../../../lib/postPaths'
import { requireFeedPageNumber } from '../../../../_feedPage'
import { NewsView } from '../../../../../_views/NewsView'

// Пагинация рубрики: /news/section/[slug]/page/2, … ISR.
export const revalidate = 60

type Args = { params: Promise<{ slug: string; n: string }> }

// Номер страницы — только каноничная запись целого числа (lib/pageNumber).
// Раньше брался как `Number(n)`, и «02»/«2.0»/«0x10» отдавали ту же страницу
// по другому адресу — бесконечно много дублей (промт КАРМАНА #422).
//
// Правило «номер страницы пагинации ленты — каноничное целое от второго» —
// одно на проект (lib/pageNumber::parseFeedPageNumber): прежде та же проверка
// жила копией в этом маршруте и в маршруте пагинации ленты (промт КАРМАНА #789).
// «А если номера нет — 404» — тоже одно место (`news/_feedPage.ts`): прежде
// в каждом маршруте был свой `pageOf` (промт КАРМАНА #1218, второй проход).
export default async function SectionPageN({ params }: Args) {
  const { slug, n } = await params
  const page = requireFeedPageNumber(n)
  return <NewsView sectionSlug={slug} page={page} />
}

export async function generateMetadata({ params }: Args): Promise<Metadata> {
  const { slug, n } = await params
  // Мусорный номер — не страница: свой адрес не объявляем (иначе 404-страница
  // рекламировала бы несуществующий адрес каноническим). Правило — то же, что в
  // теле страницы (одно на проект, lib/pageNumber::parseFeedPageNumber).
  const page = parseFeedPageNumber(n)
  if (page === undefined) return {}
  // Тот же декод, что и в теле страницы (одно правило — lib/slugParam).
  const decoded = decodeSlugParam(slug)
  if (!decoded) return {}
  // Рубрика для метаданных: сбой чтения — пустые метаданные, а не падение
  // страницы (тело страницы при сбое пробрасывает ошибку — см. NewsView).
  const section = await getSectionMeta(decoded)
  if (!section) return {}
  return {
    title: `${section.title} — страница ${page}`,
    description: `Рубрика «${section.title}» — страница ${page}. Новости Малмыжа и района.`,
    // Свой адрес: страницы пагинации рубрики не объявляли свой адрес вовсе
    // (в layout canonical намеренно не задан — «каждая страница объявляет
    // свой адрес сама», см. app/(frontend)/layout.tsx). Ровно этот дефект уже
    // чинили для /news/page/N (31.10).
    //
    // Адрес — из общего правила (`lib/postPaths.ts`), а не руками: раньше он
    // был написан строкой здесь и ещё в двух местах (промт КАРМАНА #1311).
    alternates: { canonical: sectionFeedPagePath(section.slug, page) },
  }
}
