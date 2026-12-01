import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { parsePageNumber } from '../../../../../lib/pageNumber'
import { NewsView } from '../../../_views/NewsView'

// Пагинация ленты: /news/page/2, /news/page/3, … (страница 1 — сам /news). ISR.
export const revalidate = 60

type Args = { params: Promise<{ n: string }> }

// Номер страницы — только каноничная запись целого числа (lib/pageNumber).
// Раньше брался как `Number(n)`, и «02»/«2.0»/«0x10» отдавали ту же страницу
// по другому адресу — бесконечно много дублей (промт КАРМАНА #422).
const pageOf = (n: string): number => {
  const page = parsePageNumber(n)
  if (page === undefined || page < 2) notFound()
  return page
}

export default async function NewsPageN({ params }: Args) {
  const { n } = await params
  const page = pageOf(n)
  return <NewsView page={page} />
}

export async function generateMetadata({ params }: Args): Promise<Metadata> {
  const { n } = await params
  // Мусорный номер — не страница: свой адрес не объявляем (иначе 404-страница
  // рекламировала бы несуществующий адрес каноническим).
  const page = parsePageNumber(n)
  if (page === undefined || page < 2) return {}
  return {
    title: `Новости — страница ${page}`,
    description: `Новости Малмыжа и Малмыжского района — страница ${page}.`,
    // Свой адрес: без него страница объявляла канонической главную (31.10).
    alternates: { canonical: `/news/page/${page}` },
  }
}
