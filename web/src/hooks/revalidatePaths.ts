import { safeRevalidatePath } from '../lib/safeRevalidate'

// Сброс ISR-кэша и строка журнала — ОДНО место на проект
// (промт КАРМАНА #1282).
//
// Причина. Правило «сбросить адрес и сказать об этом в журнале» было написано
// ЧЕТЫРЕ раза: `hooks/feedPaths.ts`, `hooks/revalidatePageDoc.ts`,
// `hooks/revalidateSiteContent.ts` (дважды) — копия копии. И все четыре копии
// писали строку УСПЕХА ДО самого сброса, а отказ сброса глотался молча
// (`lib/safeRevalidate.ts`).
//
// Что из этого следует. Журнал утверждал «сбросил» — даже когда сброса не
// было: правка контента могла не попасть на сайт (кэш живёт до `revalidate =
// 60`), и узнать об этом можно было только глазами владельца. Ровно тот класс,
// что проект закрывает для сбоя чтения базы (`lib/withRetry.ts::degraded`:
// «без строки в журнале полное падение выглядит как "на портале просто
// пусто"»).
//
// Правило теперь одно: сначала сброс, потом строка. Успешная — если сброс
// прошёл; отказ — отдельной строкой, с перечислением адресов, которые не
// сбросились (иначе отказ нечем разобрать). Поведение (сам сброс кэша) прежнее.
//
// Список адресов при этом остаётся там, где он и жил: адреса ленты —
// `hooks/feedPaths.ts` (промт КАРМАНА #875), адрес статических страниц —
// `hooks/revalidatePageDoc.ts`. Здесь — только ПРАВИЛО сброса.

export type RevalidateLogger = {
  info: (message: string) => void
  /** Payload пишет предупреждения через `warn`; если его нет — пишем через `info`. */
  warn?: (message: string) => void
}

/**
 * Сбросить адреса и сказать об этом в журнале — честно.
 *
 * @param payload журнал Payload (`logger`)
 * @param what подпись в строке журнала («posts», «sections/banners», …)
 * @param paths адреса, которые сбрасываем
 * @param type что именно сбрасываем (страница или layout)
 */
export const revalidatePaths = (
  payload: { logger: RevalidateLogger },
  what: string,
  paths: readonly string[],
  type: 'page' | 'layout' = 'page',
): void => {
  // Подпись вида «(layout)» — как было в строке журнала: она говорит, ЧТО
  // сброшено (страница или всё поддерево layout'а).
  const kind = type === 'layout' ? ' (layout)' : ''
  const failed = paths.filter((path) => !safeRevalidatePath(path, type))
  if (failed.length) {
    const write = payload.logger.warn ?? payload.logger.info
    write(`[revalidate] ${what} → сброс НЕ удался: ${failed.join(', ')}${kind}`)
    return
  }
  payload.logger.info(`[revalidate] ${what} → ${paths.join(', ')}${kind}`)
}
