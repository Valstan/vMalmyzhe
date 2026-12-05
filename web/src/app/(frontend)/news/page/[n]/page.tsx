import type { Metadata } from 'next'

import { parseFeedPageNumber } from '../../../../../lib/pageNumber'
import { feedPagePath } from '../../../../../lib/postPaths'
import { requireFeedPageNumber } from '../../_feedPage'
import { NewsView } from '../../../_views/NewsView'

// Пагинация ленты: /news/page/2, /news/page/3, … (страница 1 — сам /news). ISR.
export const revalidate = 60

type Args = { params: Promise<{ n: string }> }

// Номер страницы — только каноничная запись целого числа (lib/pageNumber).
// Раньше брался как `Number(n)`, и «02»/«2.0»/«0x10» отдавали ту же страницу
// по другому адресу — бесконечно много дублей (промт КАРМАНА #422).
//
// Правило «номер страницы пагинации ленты — каноничное целое от второго» —
// одно на проект (lib/pageNumber::parseFeedPageNumber): прежде та же проверка
// жила копией в этом маршруте и в маршруте пагинации рубрики (промт КАРМАНА #789).
// «А если номера нет — 404» — тоже одно место (`news/_feedPage.ts`): прежде
// в каждом маршруте был свой `pageOf` (промт КАРМАНА #1218, второй проход).
export default async function NewsPageN({ params }: Args) {
  const { n } = await params
  const page = requireFeedPageNumber(n)
  return <NewsView page={page} />
}

export async function generateMetadata({ params }: Args): Promise<Metadata> {
  const { n } = await params
  // Мусорный номер — не страница: свой адрес не объявляем (иначе 404-страница
  // рекламировала бы несуществующий адрес каноническим). Правило — то же, что в
  // теле страницы (одно на проект, lib/pageNumber::parseFeedPageNumber).
  const page = parseFeedPageNumber(n)
  if (page === undefined) return {}
  return {
    title: `Новости — страница ${page}`,
    description: `Новости Малмыжа и Малмыжского района — страница ${page}.`,
    // Свой адрес: без него страница объявляла канонической главную (31.10).
    // Адрес — из общего правила (`lib/postPaths.ts`), а не руками: раньше он
    // был написан строкой здесь и ещё в двух местах (промт КАРМАНА #1311).
    alternates: { canonical: feedPagePath(page) },
  }
}
