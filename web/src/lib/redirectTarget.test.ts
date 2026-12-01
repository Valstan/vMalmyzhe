import { describe, expect, it } from 'vitest'

import { safeInternalPath, safeRedirectTarget } from './redirectTarget'

// Правило «куда ведёт редирект портала» — одно на портал (промт КАРМАНА #509).
//
// Главное в правиле — управляющие символы. WHATWG-разбор URL выбрасывает из
// адреса ASCII-табуляцию и перевод строки ДО разбора, поэтому «внутренний
// путь» '/\n//evil.example' после разбора становится '//evil.example' —
// протокол-относительным адресом, то есть уводит человека на чужой дом.
// Гард возврата ловил обратный слэш ровно по этой же причине, а про
// управляющие символы не знал.

const BASE = 'https://portal.example'

describe('safeInternalPath — внутренний путь портала', () => {
  it.each(['/news', '/news/section/afisha?x=1', '/api/auth/vk-return?next=%2Fnews'])(
    'ок: %s',
    (p) => {
      expect(safeInternalPath(p)).toBe(p)
    },
  )

  it.each([
    '//evil.example',
    'https://evil.example',
    '/',
    '',
    'news',
    null,
    undefined,
  ])('null: %s', (p) => {
    expect(safeInternalPath(p)).toBeNull()
  })

  it('обратный слэш → null (иначе open-redirect)', () => {
    expect(safeInternalPath('/\\evil.example')).toBeNull()
    expect(safeInternalPath('/a\\b')).toBeNull()
  })

  it.each([
    '/\n//evil.example',
    '/\t//evil.example',
    '/\r//evil.example',
    '/\n/evil.example',
  ])('управляющий символ → null: %j', (p) => {
    // Что именно делал разбор URL с таким значением — фиксируем явно:
    // если значение дойдёт до new URL(), человек уедет на чужой дом.
    // Выбрасывает разбор именно TAB/LF/CR — прочие управляющие символы он
    // кодирует, и хост остаётся нашим.
    expect(new URL(p, `${BASE}/`).host).toBe('evil.example')
    expect(safeInternalPath(p)).toBeNull()
  })

  it.each(['/\u0000/evil.example', '/\u000b/evil.example'])(
    'прочий управляющий символ → null: %j',
    (p) => {
      // Хост тут остаётся нашим, но символ в адресе не имеет никакого смысла:
      // разбор закодирует его, и в ссылке окажется мусор.
      expect(safeInternalPath(p)).toBeNull()
    },
  )

  it('слишком длинный → null', () => {
    expect(safeInternalPath('/' + 'a'.repeat(600))).toBeNull()
  })
})

describe('safeRedirectTarget — цель редиректа', () => {
  it('путь от корня собирается с базой сайта', () => {
    expect(safeRedirectTarget('/pages/reklama', BASE)).toBe(`${BASE}/pages/reklama`)
  })

  it('полный http(s)-адрес остаётся как есть', () => {
    expect(safeRedirectTarget('https://example.com/landing', BASE)).toBe(
      'https://example.com/landing',
    )
  })

  it.each([
    '//evil.example',
    '/\\evil.example',
    'javascript:alert(1)',
    'data:text/html,<b>x</b>',
    'example.com/статья',
    '',
    null,
    undefined,
  ])('непригодная ссылка → null: %s', (value) => {
    expect(safeRedirectTarget(value, BASE)).toBeNull()
  })

  it('управляющий символ в пути → null (иначе уход на чужой дом)', () => {
    const attack = '/\n//evil.example'
    expect(new URL(attack, `${BASE}/`).host).toBe('evil.example')
    expect(safeRedirectTarget(attack, BASE)).toBeNull()
  })

  it('управляющий символ в хосте абсолютного адреса → null', () => {
    // control-символ выбрасывается из ХОСТА: 'https://portal.example\n@evil.example/'
    // после разбора — это 'https://portal.example@evil.example/', то есть
    // userinfo с нашим именем и НАСТОЯЩИЙ хост — чужой.
    const attack = 'https://portal.example\n@evil.example/'
    expect(new URL(attack).host).toBe('evil.example')
    expect(safeRedirectTarget(attack, BASE)).toBeNull()
  })

  it('обратный слэш в абсолютном адресе → null', () => {
    // WHATWG считает обратный слэш разделителем: 'https:/\evil.example/'
    // после разбора — 'https://evil.example/'.
    const attack = 'https:/\\evil.example/'
    expect(new URL(attack).host).toBe('evil.example')
    expect(safeRedirectTarget(attack, BASE)).toBeNull()
  })
})
