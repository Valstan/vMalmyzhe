import type { CollectionAfterChangeHook, CollectionAfterDeleteHook } from 'payload'

import { revalidateFeedPaths } from './feedPaths'

// On-demand ISR для справочников портала (рубрики, баннеры): их правка меняет
// главную и всё поддерево /news (чипы рубрик, баннерные зоны, метки в карточках,
// заголовок рубрики на её странице и на страницах новостей этой рубрики).
//
// ⚠️ Адреса перечислены явно (промт КАРМАНА #789) — и живут в ОДНОМ месте
// (hooks/feedPaths.ts). Прежде здесь стояло `safeRevalidatePath('/news',
// 'layout')` — а маршрута с таким layout'ом по адресу `/news` в проекте нет
// (layout'ы — `(frontend)/layout.tsx` и `(payload)/layout.tsx`), то есть адрес
// страниц ленты не сбрасывался ничем: переименованная рубрика или снятый
// баннер жили в кэше минуту, пока не истекал `revalidate = 60`.
//
// Список был написан дважды — здесь и в hooks/revalidatePost.ts (копия копии);
// теперь один (промт КАРМАНА #875). И СБРОС этого списка — тоже одно место
// (`feedPaths.ts::revalidateFeedPaths`, промт КАРМАНА #1240): раньше он был
// написан копией в каждом из двух хуков.
export const revalidatePortal: CollectionAfterChangeHook = ({ doc, req: { payload, context } }) => {
  if (!context.disableRevalidate) revalidateFeedPaths(payload, 'sections/banners')
  return doc
}

export const revalidatePortalDelete: CollectionAfterDeleteHook = ({
  doc,
  req: { payload, context },
}) => {
  if (!context.disableRevalidate) revalidateFeedPaths(payload, 'sections/banners')
  return doc
}
