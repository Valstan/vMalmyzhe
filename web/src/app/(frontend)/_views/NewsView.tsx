import { notFound } from 'next/navigation'

import { findPosts, getSectionBySlug, getSections, POSTS_PER_PAGE } from '../../../lib/portal'
import { decodeSlugParam } from '../../../lib/slugParam'
import { feedPagePath, sectionFeedPagePath, sectionPath } from '../../../lib/postPaths'
import { getFeedBanners } from '../components/BannerSlot'
import { Pagination, PostList, SectionChips } from '../components/PostList'

// Лента новостей (M1): вся лента и лента рубрики, с пагинацией по статичным
// путям (/news/page/[n], /news/section/[slug]/page/[n]) — ISR-friendly.

export async function NewsView({
  sectionSlug,
  page = 1,
}: {
  sectionSlug?: string
  page?: number
} = {}) {
  // Сегмент пути приходит percent-экранированным; декодируем сами (одно
  // правило — lib/slugParam). Битая экранировка — «такой рубрики нет» (404),
  // а не падение страницы (раньше был 500).
  const decodedSlug = sectionSlug ? decodeSlugParam(sectionSlug) : null
  if (sectionSlug && !decodedSlug) notFound()
  // Рубрика — detail-страница: сбой чтения ПРОБРАСЫВАЕТСЯ (правило в
  // lib/withRetry.ts), чтобы ISR не закэшировал ложный 404. «Рубрики нет» —
  // это null, и тогда notFound() (промт КАРМАНА #725).
  const section = decodedSlug ? await getSectionBySlug(decodedSlug) : null
  if (sectionSlug && !section) notFound()

  const [sections, feedBanners, { docs, totalPages, failed }] = await Promise.all([
    getSections(),
    getFeedBanners(),
    findPosts({ sectionId: section?.id, page, limit: POSTS_PER_PAGE }),
  ])
  // 404 — только когда чтение УДАЛОСЬ и страницы действительно нет.
  //
  // Причина (промт КАРМАНА #789). Раньше условие было «docs пуст → страницы
  // нет», а пустой список приходит и при сбое чтения (мягкая деградация в
  // lib/portal.ts::findPosts). Итог: минутный сбой БД отдавал ложный 404,
  // закэшированный ISR'ом на минуту. Теперь сбой виден отдельно (`failed`),
  // и страница не кэширует «такой страницы нет» там, где её есть.
  if (!failed && page > 1 && docs.length === 0) notFound()

  const base = section ? sectionPath(section.slug) : '/news'

  return (
    <section>
      <h1>{section ? section.title : 'Новости'}</h1>
      {section?.description ? <p className="muted">{section.description}</p> : null}
      <SectionChips sections={sections} activeSlug={section?.slug ?? undefined} />
      {failed ? (
        <p className="muted">Лента сейчас недоступна — попробуйте обновить страницу чуть позже.</p>
      ) : (
        <PostList posts={docs} heading="h2" feedExtras={feedBanners} />
      )}
      <Pagination
        page={page}
        totalPages={totalPages}
        // Адрес страницы пагинации — из общего правила (`lib/postPaths.ts`):
        // раньше он собирался руками здесь и ещё в двух маршрутах, то есть
        // копия копии могла разъехаться с каноническим адресом страницы
        // (промт КАРМАНА #1311).
        makeHref={(n) =>
          n === 1
            ? base
            : section
              ? sectionFeedPagePath(section.slug, n)
              : feedPagePath(n)
        }
      />
    </section>
  )
}
