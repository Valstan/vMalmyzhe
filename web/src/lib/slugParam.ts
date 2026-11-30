// Декодирование slug-параметра URL — ОДНО правило на все страницы.
//
// Зачем модуль. Next.js НЕ декодирует сегменты пути: в `params` приходит
// percent-экранированная строка ('%D0%BF…' для кириллицы), поэтому её надо
// декодировать самим — так и делали пять вызовов `decodeURIComponent` по
// коду. Но `decodeURIComponent` бросает URIError на битой экранировке
// ('%', '%zz', висящий '%'): страница падала в 500 вместо 404. Битая
// экранировка — это «такой страницы нет», а не «сервер сломался».
//
// Правило одно: не декодируемое значение — null, вызывающий решает сам
// (404 для страницы, пустые метаданные для generateMetadata).

export const decodeSlugParam = (raw: string | null | undefined): string | null => {
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  if (!value) return null
  try {
    return decodeURIComponent(value)
  } catch {
    // Битая percent-экранировка — не страница.
    return null
  }
}
