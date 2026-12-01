import { describe, expect, it } from 'vitest'

import { parseCanonicalInt } from './canonicalNumber'

// Число в адресе — только каноничная запись целого (промт КАРМАНА #446).
//
// Причина: правило «число в URL — каноничная запись целого» было написано
// дважды. В `lib/pageNumber.ts` — правильно (номер страницы пагинации, #422).
// В маршруте клика по баннеру — копией через `Number(id)`, и копия пропускала
// «1.0», «0x1», «1e0», « 1 »: один и тот же баннер отдавался по бесконечному
// числу адресов, и **каждый** из них накручивал счётчик кликов.

describe('parseCanonicalInt — каноничное целое в адресе', () => {
  it('обычные числа принимаются', () => {
    expect(parseCanonicalInt('1')).toBe(1)
    expect(parseCanonicalInt('17')).toBe(17)
    expect(parseCanonicalInt('2026')).toBe(2026)
  })

  it('неканоничные записи отвергаются', () => {
    const rejected = [
      '01',
      '1.0',
      '1.00',
      '1e0',
      '0x1',
      ' 1 ',
      '+1',
      '-1',
      '0',
      '1abc',
      '',
      '1,0',
    ]
    for (const raw of rejected) {
      expect(parseCanonicalInt(raw), raw).toBeUndefined()
    }
  })

  it('мусор и не-строка — undefined', () => {
    expect(parseCanonicalInt(undefined)).toBeUndefined()
    expect(parseCanonicalInt(null)).toBeUndefined()
    expect(parseCanonicalInt(1 as unknown as string)).toBeUndefined()
  })

  it('огромное число — undefined, а не бесконечность', () => {
    expect(parseCanonicalInt('9'.repeat(30))).toBeUndefined()
  })
})
