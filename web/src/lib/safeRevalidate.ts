import { createRequire } from 'node:module'

// Безопасный revalidatePath (паттерн перенесён из GONBA).
// Тихо ничего не делает вне Next-рантайма (тесты, скрипты, сборка без сервера),
// где модуль next/cache недоступен или вызов вне контекста запроса бросает.
//
// ⚠️ Отказ больше НЕ молчит (промт КАРМАНА #1282). Прежде исключение глоталось
// молча, а вызывающий писал строку успеха ДО сброса — то есть журнал утверждал
// «сбросил», даже когда сброса не было, и правка контента могла не попасть на
// сайт без единого следа. Теперь помощник СООБЩАЕТ результат: `true` — сброс
// прошёл (или сбрасывать нечего), `false` — отказ; вызывающий пишет об отказе
// отдельной строкой (`hooks/revalidatePaths.ts`).
type NextCacheModule = {
  revalidatePath?: (path: string, type?: 'layout' | 'page') => void
}

const require = createRequire(import.meta.url)
let cachedModule: NextCacheModule | null | undefined

const getNextCacheModule = (): NextCacheModule | null => {
  if (cachedModule !== undefined) return cachedModule
  try {
    cachedModule = require('next/cache') as NextCacheModule
  } catch {
    cachedModule = null
  }
  return cachedModule
}

/**
 * Сбросить адрес — тихо, но не «на словах».
 *
 * @returns true — сброс прошёл (или сбрасывать нечего: вне Next-рантайма);
 *   false — сброс не удался, и об этом сказано в журнале.
 */
export const safeRevalidatePath = (path: string, type?: 'layout' | 'page'): boolean => {
  const mod = getNextCacheModule()
  // Вне Next-рантайма сбрасывать нечего — отказа тут нет.
  if (!mod?.revalidatePath) return true
  try {
    mod.revalidatePath(path, type)
    return true
  } catch (err) {
    console.error(
      `[revalidate] ${path}: сброс кэша не удался:`,
      err instanceof Error ? err.message : err,
    )
    return false
  }
}

