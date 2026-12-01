// Плейн-текст из lexical-контента — для meta description и выжимок.
// Вынесено из PostView (SEO #051), чтобы тем же пользовались description
// статических страниц (D-088, замечание Вебмастера 29.09: дубли description).
import { SITE_DESC } from './site'
import { truncateText } from './text'

export function extractText(content: unknown, max = 200): string {
  const parts: string[] = []
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    const n = node as { text?: unknown; children?: unknown[] }
    if (typeof n.text === 'string') parts.push(n.text)
    if (Array.isArray(n.children)) n.children.forEach(walk)
  }
  walk((content as { root?: unknown } | null | undefined)?.root)
  const text = parts.join(' ').replace(/\s+/g, ' ').trim()
  // Правило среза — одно на проект (lib/text.ts): по code point'ам, а не по
  // UTF-16 code unit'ам. Раньше здесь был String.slice — он резал эмодзи
  // пополам, и «одинокий сурогат» уходил в RSS/meta как битый символ (U+FFFD).
  // Многоточие ЗАМЕНЯЕТ последний символ: длина выжимки остаётся ровно max.
  return truncateText(text, max, max - 1)
}

// meta description для страниц постов и статических страниц (мандат 01.10,
// Р1): срез 200 + явный фолбэк SITE_DESC, когда извлекать нечего. Без явного
// фолбэка пустота молча наследовала бы SITE_DESC из layout — дубль с главной
// без следа в коде.
export function metaDescription(content: unknown): string {
  return extractText(content, 200) || SITE_DESC
}
