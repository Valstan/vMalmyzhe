import { describe, expect, it } from 'vitest'

import { sanitizeNextPath } from './nextPath'

// Гард возврата — общий для всех входов (OIDC-вход, вход по паролю, возврат из
// ВК-входа, страница входа). Правило одно, и оно строгое: пускаем только
// внутренний абсолютный путь.
//
// Регрессия, которую гард закрывает: копия правила в маршрутах входа по паролю
// и по ВК пропускала обратный слэш ('/\evil.example'). Браузер считает обратный
// слэш разделителем так же, как прямой, и `new URL('/\\evil.example', base)`
// даёт `https://evil.example/` — редирект на чужой дом.
describe('sanitizeNextPath — гард open-redirect', () => {
  it.each(['/news', '/news/section/afisha?x=1', '/api/auth/vk-return?next=%2Fnews'])(
    'ок: %s',
    (p) => {
      expect(sanitizeNextPath(p)).toBe(p)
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
    expect(sanitizeNextPath(p)).toBeNull()
  })

  it('обратный слэш → null (иначе open-redirect)', () => {
    expect(sanitizeNextPath('/\\evil.example')).toBeNull()
    expect(sanitizeNextPath('/a\\b')).toBeNull()
  })

  it('протокол-относительный через обратный слэш не проходит', () => {
    // Что именно делал браузер с таким значением — фиксируем явно:
    // если значение дойдёт до new URL(), уводит человека на чужой дом.
    const attack = '/\\evil.example'
    expect(sanitizeNextPath(attack)).toBeNull()
    expect(new URL(attack, 'https://example.test/').host).toBe('evil.example')
  })

  it('управляющий символ → null (иначе open-redirect)', () => {
    // Причина (промт КАРМАНА #509): разбор URL выбрасывает ASCII-табуляцию и
    // перевод строки ДО разбора, поэтому '/\n//evil.example' — по всем прочим
    // проверкам обычный внутренний путь — становится протокол-относительным
    // адресом и уводит человека на чужой дом.
    const attack = '/\n//evil.example'
    expect(new URL(attack, 'https://example.test/').host).toBe('evil.example')
    expect(sanitizeNextPath(attack)).toBeNull()
    expect(sanitizeNextPath('/\t//evil.example')).toBeNull()
    expect(sanitizeNextPath('/\r//evil.example')).toBeNull()
  })

  it('слишком длинный → null', () => {
    expect(sanitizeNextPath('/' + 'a'.repeat(600))).toBeNull()
  })
})
