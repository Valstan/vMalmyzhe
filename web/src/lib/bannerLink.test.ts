import { describe, expect, it } from 'vitest'

import { bannerTargetUrl } from './bannerLink'

// Куда ведёт клик по баннеру — одно правило на редирект (промт КАРМАНА #509).
//
// Ссылка баннера вводится руками, а собирается в адрес функцией
// `new URL(значение, база)` — а разбор URL переписывает значение ДО того,
// как мы его увидим. Поэтому управляющие символы (ASCII tab/LF/CR) и
// обратный слэш — не «грязь в ссылке», а способ увести посетителя на чужой
// дом.

const BASE = 'https://portal.example'

describe('bannerTargetUrl', () => {
  it('путь от корня собирается с базой сайта', () => {
    expect(bannerTargetUrl('/pages/reklama', BASE)).toBe(`${BASE}/pages/reklama`)
  })

  it('полный http(s)-адрес остаётся как есть', () => {
    expect(bannerTargetUrl('https://example.com/landing', BASE)).toBe(
      'https://example.com/landing',
    )
  })

  it.each([
    '//evil.example',
    '/\\evil.example',
    'javascript:alert(1)',
    'data:text/html,<b>x</b>',
    '',
    null,
    undefined,
  ])('непригодная ссылка → null: %s', (value) => {
    expect(bannerTargetUrl(value, BASE)).toBeNull()
  })

  it('управляющий символ → null (иначе уход на чужой дом)', () => {
    const attack = '/\n//evil.example'
    expect(new URL(attack, `${BASE}/`).host).toBe('evil.example')
    expect(bannerTargetUrl(attack, BASE)).toBeNull()
  })

  it('управляющий символ в хосте абсолютного адреса → null', () => {
    const attack = 'https://portal.example\n@evil.example/'
    expect(new URL(attack).host).toBe('evil.example')
    expect(bannerTargetUrl(attack, BASE)).toBeNull()
  })
})
