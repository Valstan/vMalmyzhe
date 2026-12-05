import Link from 'next/link'

import { formatPostDate, postVisibleDate } from '../../../lib/format'
import type { SectionDoc } from '../../../lib/portal'
import { sectionPath } from '../../../lib/postPaths'

// Строка метаданных поста (дата · рубрика) — ОДНО место на портал
// (промт КАРМАНА #1361).
//
// Причина. Правило «что показывается в строке карточки поста» было написано
// ДВАЖДЫ, копией копии:
//
//   * `app/(frontend)/components/PostList.tsx` — карточка в ленте;
//   * `app/(frontend)/_views/PostView.tsx` — страница новости.
//
// Копии были одинаковы построчно — то есть правило одно, а реализаций две.
// Правка в одной не доезжала до другой: ровно тот дефект («правка в одной копии
// — не правка, а расхождение»), который проект закрывает для адресов новости и
// рубрики (#1282), постраничного сбора (#911) и чтения баннеров (#963).
//
// Само правило — «какая дата у новости видна» — и до этого жило в одном месте
// (`lib/format.ts::postVisibleDate`, промт КАРМАНА #1079); вот РИСОВАТЬ его
// было можно в двух местах, и ничто этого не запрещало.
//
// Здесь только вид строки. Значения — свои: у карточки рубрика приходит
// объектом (`post.section`), у страницы новости — тем же объектом.
export type PostMetaSource = {
  date?: string | null
  publishedAt?: string | null
  category?: string | null
  section?: SectionDoc | number | null
}

/** Строка метаданных поста: видимая дата и рубрика (или legacy-метка). */
export function PostMeta({ post }: { post: PostMetaSource }) {
  const section =
    typeof post.section === 'object' && post.section ? (post.section as SectionDoc) : null
  return (
    <p className="post-list__meta">
      {formatPostDate(postVisibleDate(post))}
      {section?.slug ? (
        <>
          {' · '}
          <Link href={sectionPath(section.slug)}>{section.title}</Link>
        </>
      ) : post.category ? (
        ` · ${post.category}`
      ) : (
        ''
      )}
    </p>
  )
}
