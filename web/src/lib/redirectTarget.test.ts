import { describe, expect, it } from 'vitest'

import { safeHref, safeInternalPath, safeRedirectTarget } from './redirectTarget'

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

// Правило «какой адрес уходит в href» — ОДНО место на портал
// (промт КАРМАНА #1115).
//
// Причина. Проверка адреса стояла только на границе доставки из ВК
// (`lib/ingest.ts::isHttpUrl`), а в href значение уходило как есть — и из
// админки туда можно было положить 'javascript:…' (по ссылке выполняется код
// на нашем домене) или '//чужой.дом' (уход с сайта по клику).
describe('safeHref — адрес для ссылки на странице', () => {
  it.each([
    '/news',
    '/news/section/afisha?x=1',
    '/pages/reklama',
    'https://example.com/landing',
    'http://example.com/',
    'tel:+79229005910',
    'mailto:valstan@valstan.ru',
  ])('пригодный адрес → как есть: %s', (value) => {
    expect(safeHref(value)).toBe(value)
  })

  it.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'blob:https://example.com/1234',
  ])('опасная схема → null: %s', (value) => {
    expect(safeHref(value)).toBeNull()
  })

  it('протокол-относительный адрес → null (уход с сайта по клику)', () => {
    expect(safeHref('//evil.example')).toBeNull()
  })

  it('управляющий символ → null (разбор адреса его выбрасывает)', () => {
    expect(safeHref('/\n//evil.example')).toBeNull()
    expect(safeHref('/\t//evil.example')).toBeNull()
  })

  it('обратный слэш → null (браузер считает его разделителем хоста)', () => {
    expect(safeHref('/\\evil.example')).toBeNull()
  })

  it.each(['', '   ', 'news', 'example.com/статья', null, undefined])(
    'непригодный адрес → null: %s',
    (value) => {
      expect(safeHref(value)).toBeNull()
    },
  )

  it('адрес с пробелами вокруг обрезается (значение приходит из редактуры)', () => {
    expect(safeHref('  /news  ')).toBe('/news')
  })
})
