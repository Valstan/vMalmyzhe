import { describe, expect, it } from 'vitest'

import { firstParam } from './searchParams'

// Параметр запроса — одно правило на проект (промт КАРМАНА #467).
//
// Причина. Next.js отдаёт странице `searchParams` как объект, и повторяющийся
// ключ превращается в МАССИВ: `?q=а&q=б` → `q === ['а', 'б']`. Страницы читали
// параметры как строки — и на массиве это ломало страницу (TypeError в поиске)
// или теряло смысл параметра (код отказа входа, режим регистрации).
//
// Правило: первый параметр — единственное, что читаем.

describe('firstParam — первый параметр запроса', () => {
  it('строка — как есть', () => {
    expect(firstParam('Малмыж')).toBe('Малмыж')
  })

  it('повторяющийся ключ — первое значение', () => {
    expect(firstParam(['Малмыж', 'афиша'])).toBe('Малмыж')
  })

  it('пустой массив — параметра нет', () => {
    expect(firstParam([])).toBeNull()
  })

  it('отсутствующий параметр — null', () => {
    expect(firstParam(undefined)).toBeNull()
  })

  it('не-строка и не-массив — null (правило стойко к мусору)', () => {
    expect(firstParam(42 as never)).toBeNull()
    expect(firstParam(null as never)).toBeNull()
  })
})
