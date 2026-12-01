// Параметр запроса — ОДНО правило на все страницы.
//
// Причина (промт КАРМАНА #467). Next.js отдаёт странице `searchParams` как
// объект, и ПОВТОРЯЮЩИЙСЯ ключ превращается в МАССИВ: `?q=а&q=б` →
// `q === ['а', 'б']` (`searchParamsToUrlQuery` в
// next/dist/shared/lib/router/utils/querystring.js; тип `SearchParams` в
// next/dist/server/request/search-params.js —
// `{ [key: string]: string | string[] | undefined }`).
//
// Страницы читали параметры как строки, и на массиве это давало разные
// последствия:
//
// - страница поиска: `(q ?? '').trim()` → `TypeError: .trim is not a
//   function` → **500 на публичной странице поиска** (достаточно одного
//   такого адреса — из ссылки, из робота, из чужой ссылки);
// - страница входа: `?error=email_taken` превращался в массив, `AUTH_ERRORS`
//   не находил код и человек читал «система недоступна» вместо «этот адрес
//   уже занят»; `?mode=register` — массив, и режим регистрации не
//   включался.
//
// Правило одно на проект: **первый параметр — единственное, что читаем**.
// Повторяющийся ключ — не ошибка сервиса и не повод ронять страницу: первое
// значение — это то, что человек вводил в первую форму.
//
// Модуль назван по правилу, а не по месту: страниц с параметрами больше
// одной, а правило должно жить в одном месте (как `lib/canonicalNumber.ts`
// — «одно правило на проект»).

/** Значение параметра запроса: строка, массив (повторяющийся ключ) или ничего. */
export type SearchParamValue = string | string[] | undefined

/** Параметры запроса страницы — как их отдаёт Next.js. */
export type SearchParams = Record<string, SearchParamValue>

/**
 * Первый параметр запроса — строкой.
 *
 * @returns значение или null, если параметра нет (или он пустой)
 */
export const firstParam = (value: SearchParamValue): string | null => {
  if (Array.isArray(value)) return value.length > 0 ? value[0] : null
  return typeof value === 'string' ? value : null
}
