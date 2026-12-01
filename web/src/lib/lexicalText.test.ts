import { describe, expect, it } from 'vitest'

import { extractText, metaDescription } from './lexicalText'
import { SITE_DESC } from './site'

const doc = (...texts: string[]) => ({
  root: {
    children: texts.map((text) => ({
      type: 'paragraph',
      children: [{ type: 'text', text }],
    })),
  },
})

describe('extractText', () => {
  it('склеивает текстовые узлы в одну строку', () => {
    expect(extractText(doc('Малмыж', 'новости'))).toBe('Малмыж новости')
  })

  it('схлопывает пробелы и переносы', () => {
    expect(extractText(doc('а  б\nв'))).toBe('а б в')
  })

  it('обрезает длинный текст с многоточием', () => {
    const long = 'x'.repeat(300)
    const out = extractText(doc(long), 200)
    expect(out).toHaveLength(200)
    expect(out.endsWith('…')).toBe(true)
  })

  it('пустой и чужой вход дают пустую строку', () => {
    expect(extractText(null)).toBe('')
    expect(extractText({ root: {} })).toBe('')
    expect(extractText('строка')).toBe('')
  })
})

// Срез по code point'ам (промт КАРМАНА #422).
//
// Причина: правило среза было написано дважды — здесь по UTF-16 code unit'ам
// (String.slice), в lib/ingest.ts по code point'ам (Array.from). Здесь эмодзи
// на границе среза резался ПОПОЛАМ: оставался «одинокий сурогат», который при
// записи (JSON, XML, БД) уходил как U+FFFD — символ «эмодзи» превращался в
// битый. Страдали RSS-лента, llms.txt и meta description.
describe('extractText — срез по code point’ам (промт #422)', () => {
  const loneSurrogates = (value: string): number =>
    [...value].filter((ch) => {
      const code = ch.codePointAt(0) ?? 0
      return code >= 0xd800 && code <= 0xdfff
    }).length

  // Эмодзи стоит ровно на границе среза: 198 букв + эмодзи + хвост.
  const atBoundary = 'а'.repeat(198) + '😀' + 'б'.repeat(50)

  it('эмодзи на границе не режется пополам', () => {
    const out = extractText(doc(atBoundary), 200)
    expect(loneSurrogates(out)).toBe(0)
  })

  it('после записи в UTF-8 не остаётся битых символов (U+FFFD)', () => {
    const out = extractText(doc(atBoundary), 200)
    // Node кодирует одиночный сурогат в U+FFFD (EF BF BD) — символ терялся.
    expect(Buffer.from(out, 'utf8').toString('utf8')).not.toContain('�')
  })

  it('длина выжимки считается в символах, а не в UTF-16 code unit’ах', () => {
    const out = extractText(doc(atBoundary), 200)
    expect([...out].length).toBeLessThanOrEqual(200)
  })

  it('для обычного текста длина не меняется', () => {
    const out = extractText(doc('x'.repeat(300)), 200)
    expect(out).toHaveLength(200)
    expect(out.endsWith('…')).toBe(true)
  })
})

describe('metaDescription (мандат 01.10, Р1)', () => {
  it('обычный текст проходит как есть', () => {
    expect(metaDescription(doc('Новости Малмыжа'))).toBe('Новости Малмыжа')
  })

  it('длинный текст срезан до 200 символов', () => {
    const out = metaDescription(doc('x'.repeat(300)))
    expect([...out].length).toBeLessThanOrEqual(200)
  })

  it('пустой контент даёт явный SITE_DESC, а не пустоту', () => {
    expect(metaDescription(null)).toBe(SITE_DESC)
    expect(metaDescription({ root: {} })).toBe(SITE_DESC)
  })
})
