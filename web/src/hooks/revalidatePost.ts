import type { CollectionAfterChangeHook, CollectionAfterDeleteHook } from 'payload'

import type { Post } from '../payload-types'
import { safeRevalidatePath } from '../lib/safeRevalidate'

// On-demand ISR для новостей: лента /news, её страницы пагинации, страницы
// рубрик, страница самой новости и главная (показывает последние новости).
//
// ⚠️ Список адресов — полный (промт КАРМАНА #789). Прежде сбрасывались только
// `/news`, `/news/[slug]` и `/`. Но лента живёт по пяти адресам: `/news`,
// `/news/page/[n]`, `/news/section/[slug]`, `/news/section/[slug]/page/[n]` и
// сама новость `/news/[slug]`. Три из них не сбрасывались НИКОГДА: новая новость
// появлялась на первой странице сразу, а на второй и на странице рубрики —
// только после истечения `revalidate = 60`. То есть портал показывал разное
// содержимое по разным адресам одной и той же ленты.
const revalidatePostPaths = (payload: { logger: { info: (m: string) => void } }) => {
  payload.logger.info(
    '[revalidate] posts → /news, /news/[slug], /news/page/[n], /news/section/[slug], /',
  )
  safeRevalidatePath('/news', 'page')
  safeRevalidatePath('/news/[slug]', 'page')
  safeRevalidatePath('/news/page/[n]', 'page')
  safeRevalidatePath('/news/section/[slug]', 'page')
  safeRevalidatePath('/news/section/[slug]/page/[n]', 'page')
  safeRevalidatePath('/', 'page')
}

export const revalidatePost: CollectionAfterChangeHook<Post> = ({
  doc,
  req: { payload, context },
}) => {
  if (!context.disableRevalidate) revalidatePostPaths(payload)
  return doc
}

export const revalidatePostDelete: CollectionAfterDeleteHook<Post> = ({
  doc,
  req: { payload, context },
}) => {
  if (!context.disableRevalidate) revalidatePostPaths(payload)
  return doc
}
