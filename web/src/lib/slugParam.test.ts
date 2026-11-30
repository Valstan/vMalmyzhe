import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { decodeSlugParam } from './slugParam'

// Декодирование slug-параметра URL.
//
// Next.js отдаёт в `params` percent-экранированный сегмент, поэтому страницы
// декодируют его сами. Битая экранировка раньше роняла страницу в 500:
// `decodeURIComponent('%')` бросает URIError.

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')

const walk = (dir: string): string[] => {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      out.push(...walk(full))
      continue
    }
    if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full)
  }
  return out
}

describe('decodeSlugParam', () => {
  it('декодирует обычный сегмент', () => {
    expect(decodeSlugParam('novost')).toBe('novost')
  })

  it('декодирует кириллицу (Next не декодирует путь сам)', () => {
    expect(decodeSlugParam('%D0%BC%D0%B0%D0%BB%D0%BC%D1%8B%D0%B6')).toBe('малмыж')
  })

  it('битая экранировка — null, а не исключение', () => {
    expect(decodeSlugParam('%')).toBeNull()
    expect(decodeSlugParam('%zz')).toBeNull()
    expect(decodeSlugParam('100%')).toBeNull()
    expect(decodeSlugParam('abc%2')).toBeNull()
  })

  it('пустое и не-строковое значение — null', () => {
    expect(decodeSlugParam('')).toBeNull()
    expect(decodeSlugParam('   ')).toBeNull()
    expect(decodeSlugParam(null)).toBeNull()
    expect(decodeSlugParam(undefined)).toBeNull()
  })

  it('обычная страница с кириллицей декодируется один раз (без двойного %25)', () => {
    // Именно так приходит параметр из Next: '%D0%BC…'. Двойного экранирования
    // быть не должно — иначе параметр не найдёт пост.
    const raw = encodeURIComponent('малмыж')
    expect(raw).toBe('%D0%BC%D0%B0%D0%BB%D0%BC%D1%8B%D0%B6')
    expect(decodeSlugParam(raw)).toBe('малмыж')
  })

  it('правило декодирования — одно место: сырых decodeURIComponent в коде нет', () => {
    // Правило «как декодировать slug» должно быть одно. Прямой вызов
    // decodeURIComponent в коде — это копия правила, а копия правила бросает
    // URIError на битой экранировке (тот самый 500).
    const allowed = new Set([join(SRC_DIR, 'lib', 'slugParam.ts')])
    const offenders: string[] = []
    for (const file of walk(SRC_DIR)) {
      if (allowed.has(file)) continue
      if (readFileSync(file, 'utf8').includes('decodeURIComponent(')) offenders.push(file)
    }
    expect(offenders).toEqual([])
  })
})
