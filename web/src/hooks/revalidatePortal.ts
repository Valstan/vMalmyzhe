import type { CollectionAfterChangeHook, CollectionAfterDeleteHook } from 'payload'

import { safeRevalidatePath } from '../lib/safeRevalidate'

// On-demand ISR для справочников портала (рубрики, баннеры): их правка меняет
// главную и всё поддерево /news (чипы рубрик, баннерные зоны, метки в карточках,
// заголовок рубрики на её странице и на страницах новостей этой рубрики).
//
// ⚠️ Адреса перечислены явно (промт КАРМАНА #789). Прежде здесь стояло
// `safeRevalidatePath('/news', 'layout')` — а маршрута с таким layout'ом по
// адресу `/news` в проекте нет (layout'ы — `(frontend)/layout.tsx` и
// `(payload)/layout.tsx`), то есть адрес страниц ленты не сбрасывался ничем:
// переименованная рубрика или снятый баннер жили в кэше минуту, пока не
// истекал `revalidate = 60`. Теперь сбрасываются ровно те страницы, которые
// правка затрагивает.
const revalidatePortalPaths = (payload: { logger: { info: (m: string) => void } }) => {
  payload.logger.info(
    '[revalidate] sections/banners → /, /news, /news/[slug], /news/page/[n], /news/section/[slug]',
  )
  safeRevalidatePath('/', 'page')
  safeRevalidatePath('/news', 'page')
  safeRevalidatePath('/news/[slug]', 'page')
  safeRevalidatePath('/news/page/[n]', 'page')
  safeRevalidatePath('/news/section/[slug]', 'page')
  safeRevalidatePath('/news/section/[slug]/page/[n]', 'page')
}

export const revalidatePortal: CollectionAfterChangeHook = ({ doc, req: { payload, context } }) => {
  if (!context.disableRevalidate) revalidatePortalPaths(payload)
  return doc
}

export const revalidatePortalDelete: CollectionAfterDeleteHook = ({
  doc,
  req: { payload, context },
}) => {
  if (!context.disableRevalidate) revalidatePortalPaths(payload)
  return doc
}
