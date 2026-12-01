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
