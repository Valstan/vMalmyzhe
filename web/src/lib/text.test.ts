import { describe, expect, it } from 'vitest'

import { sliceByCodePoints, truncateText } from './text'

// Единое правило среза текста (промт КАРМАНА #422).
//
// Причина: правило среза было написано дважды — в lib/lexicalText.ts по
// UTF-16 code unit'ам (String.slice) и в lib/ingest.ts по code point'ам
// (Array.from). Копии разъезжались: первая на границе среза оставляла
// «одинокого сурогат» (половину эмодзи) — при записи он уходил как U+FFFD,
// то есть символ «эмодзи» превращался в битый. Правило теперь одно.

const loneSurrogates = (value: string): number =>
  [...value].filter((ch) => {
    const code = ch.codePointAt(0) ?? 0
    return code >= 0xd800 && code <= 0xdfff
  }).length

describe('truncateText — срез по code point’ам', () => {
  it('эмодзи считается одним символом, а не двумя', () => {
    // Два эмодзи — это четыре UTF-16 code unit'а, но ДВА символа.
    expect('😀😀'.length).toBe(4)
    expect(truncateText('😀😀', 1)).toBe('😀…')
  })

  it('сюрогатная пара не режется пополам', () => {
    expect(truncateText('а😀б', 2, 2)).toBe('а😀…')
    expect(loneSurrogates(truncateText('а😀б', 2, 2))).toBe(0)
  })

  it('текст короче потолка не трогаем', () => {
    expect(truncateText('Коротко', 10)).toBe('Коротко')
  })

  it('текст ровно в потолке не трогаем', () => {
    expect(truncateText('а'.repeat(10), 10)).toBe('а'.repeat(10))
  })

  it('многоточие занимает одно место', () => {
    expect(truncateText('а'.repeat(11), 10)).toBe(`${'а'.repeat(10)}…`)
  })

  it('keep меньше limit — обрезаем сильнее', () => {
    expect(truncateText('а'.repeat(11), 10, 9)).toBe(`${'а'.repeat(9)}…`)
  })

  it('в отрезанном тексте нет одиночных сурогатов', () => {
    // Эмодзи стоит ровно на границе: 198 букв + эмодзи + хвост.
    const cut = truncateText('а'.repeat(198) + '😀' + 'б'.repeat(50), 200, 199)
    expect(loneSurrogates(cut)).toBe(0)
    expect([...cut].length).toBeLessThanOrEqual(200)
  })
})

describe('sliceByCodePoints — срез без многоточия', () => {
  it('сюрогатная пара не режется пополам', () => {
    expect(sliceByCodePoints('а😀б', 2)).toBe('а😀')
    expect(loneSurrogates(sliceByCodePoints('а😀б', 2))).toBe(0)
  })

  it('короткий текст не трогаем', () => {
    expect(sliceByCodePoints('Коротко', 10)).toBe('Коротко')
  })

  it('нулевой или отрицательный потолок — пустая строка', () => {
    expect(sliceByCodePoints('Коротко', 0)).toBe('')
    expect(sliceByCodePoints('Коротко', -3)).toBe('')
  })
})
