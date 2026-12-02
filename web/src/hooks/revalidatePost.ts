import type { CollectionAfterChangeHook, CollectionAfterDeleteHook } from 'payload'

import type { Post } from '../payload-types'
import { FEED_PATHS } from './feedPaths'
import { safeRevalidatePath } from '../lib/safeRevalidate'

// On-demand ISR для новостей: лента /news, её страницы пагинации, страницы
// рубрик, страница самой новости и главная (показывает последние новости).
//
// ⚠️ Список адресов — ОДНО место (hooks/feedPaths.ts). Прежде он был написан
// дважды: здесь и в hooks/revalidatePortal.ts — копия копии, поля в поле. Тогда
// (промт КАРМАНА #789) адреса перечислили явно, но перечислили в двух местах:
// правка в одной копии не доезжала в другую, то есть новый адрес ленты можно
// было забыть сбросить (и портал показывал разное содержимое по разным
// адресам одной ленты). Теперь список один, а сканер копий следит за ним.
const revalidatePostPaths = (payload: { logger: { info: (m: string) => void } }) => {
  payload.logger.info(
    '[revalidate] posts → /news, /news/[slug], /news/page/[n], /news/section/[slug], /',
  )
  for (const path of FEED_PATHS) safeRevalidatePath(path, 'page')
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
