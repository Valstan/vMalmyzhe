import { describe, expect, it } from 'vitest'

import { authErrorText } from './errors'

// Тексты отказов входа — одно место (страница входа — единственное, где
// человек читает, что пошло не так).
//
// Причина (промт КАРМАНА #446): сервис ЕСА стал отдавать отдельную причину
// «занят адрес» (код `email_taken`), а портал этого кода не знал — и отказ
// падал в ЗАПАСНОЙ текст «система недоступна». То есть человек, которому отказали
// из-за занятого адреса, читал бы, что у него что-то сломалось.

describe('authErrorText — тексты отказов', () => {
  it('известный код — свой текст', () => {
    expect(authErrorText('invalid_credentials')).toBe('Неверный логин или пароль.')
    expect(authErrorText('login_taken')).toContain('логин уже занят')
    expect(authErrorText('invite_required')).toContain('инвайт-коду')
  })

  it('занятый адрес — «адрес занят», а не «система недоступна»', () => {
    const text = authErrorText('email_taken')
    expect(text).toContain('адрес уже занят')
    expect(text).not.toContain('недоступна')
  })

  it('неизвестный код — запасной текст, а не undefined', () => {
    expect(authErrorText('что-то-новое')).toBeTruthy()
    expect(authErrorText(null)).toBeNull()
  })
})

// Требования «логин — латиницей, пароль — от 8 знаков» — это правило
// РЕГИСТРАЦИИ (esa/app/accounts.py::RegisterIn). При входе они не действуют:
// сервис принимает и более короткий пароль (перенесённые со Сарафана
// аккаунты), и логин короче трёх знаков. Называть их при отказе по входу —
// неправда: человек читал бы про свои данные то, чего о них никто не
// утверждал (промт КАРМАНА #544).
// Код отказа приходит из query публичной страницы входа — то есть ИЗВНЕ.
//
// Причина (промт КАРМАНА #1149). Карта кодов — обычный объект, поэтому поиск
// по ней цеплял НАСЛЕДОВАННЫЕ от Object.prototype значения: «?error=constructor»
// давал функцию Object, «?error=__proto__» — объект. Текст отказа рисуется на
// странице, а объект как текст рендера — падение публичной страницы входа
// («Objects are not valid as a React child»).
describe('authErrorText — код отказа из адресной строки', () => {
  it('унаследованное имя — обычный запасной текст, а не объект', () => {
    for (const code of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
      const text = authErrorText(code)
      expect(typeof text).toBe('string')
      expect(text).toBeTruthy()
    }
  })
})

describe('authErrorText — требования регистрации только для регистрации', () => {
  it('при входе — без требований регистрации', () => {
    const text = authErrorText('invalid_request', 'login')
    expect(text).toContain('Проверьте логин и пароль')
    expect(text).not.toContain('от 8 знаков')
    expect(text).not.toContain('латиницей')
  })

  it('при регистрации — требования на месте', () => {
    const text = authErrorText('invalid_request', 'register')
    expect(text).toContain('от 8 знаков')
    expect(text).toContain('латиницей')
  })

  it('режим по умолчанию — вход', () => {
    expect(authErrorText('invalid_request')).toBe(authErrorText('invalid_request', 'login'))
  })

  it('остальные коды от режима не зависят', () => {
    expect(authErrorText('login_taken', 'login')).toBe(authErrorText('login_taken', 'register'))
  })
})
