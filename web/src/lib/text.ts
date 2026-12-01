// Единое правило среза текста проекта.
//
// Причина (промт КАРМАНА #422). Правило среза было написано дважды:
// в lib/lexicalText.ts — по UTF-16 code unit'ам (String.slice), в
// lib/ingest.ts — по code point'ам (Array.from). Копии разъезжались: первая
// на границе среза оставляла «одинокого сурогат» (половину эмодзи), и при
// записи (JSON, XML, БД) он уходил как U+FFFD — символ «эмодзи» превращался
// в битый. Страдали RSS-лента, llms.txt и meta description постов.
//
// Правило одно: режем по code point'ам (видимым символам) — сурогатную пару
// никогда не режем пополам.

// Символы текста по code point'ам.
const chars = (text: string): string[] => Array.from(text)

// Длина текста в code point'ах (видимых символах), а не в UTF-16 code unit'ах.
const textLength = (text: string): number => chars(text).length

// Первые `keep` символов — без разрыва сурогатных пар.
export const sliceByCodePoints = (text: string, keep: number): string => {
  if (keep <= 0) return ''
  const list = chars(text)
  return list.length > keep ? list.slice(0, keep).join('') : text
}

/**
 * Обрезать текст по code point'ам, добавив многоточие.
 *
 * @param limit после какого числа символов текст считается длинным
 * @param keep  сколько символов оставить (по умолчанию — все `limit`)
 */
export const truncateText = (text: string, limit: number, keep: number = limit): string =>
  textLength(text) > limit ? `${sliceByCodePoints(text, keep)}…` : text
