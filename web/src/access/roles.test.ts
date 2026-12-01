import { describe, expect, it } from 'vitest'

import { hasRole, isAdmin, isStaff, userRoles } from './roles'

// Одно правило ролей на весь портал (промт КАРМАНА #422).
//
// Причина: «кто считается персоналом» и «кто админ» было написано вручную
// в четырёх access-хелперах и ещё дважды инлайном в collections/Users.ts —
// шесть копий одного правила. Копии разъезжаются: инлайн в Users.ts не
// совпадал с готовыми хелперами даже по форме записи. Правило «роль даёт
// право, а не факт входа» должно быть записано ОДИН раз.

describe('userRoles — роли пользователя', () => {
  it('берём роли из массива', () => {
    expect(userRoles({ roles: ['admin', 'editor'] })).toEqual(['admin', 'editor'])
  })

  it('не-массив ролей — пусто (а не «какая-то роль»)', () => {
    expect(userRoles({ roles: 'admin' })).toEqual([])
    expect(userRoles({})).toEqual([])
    expect(userRoles(null)).toEqual([])
    expect(userRoles(undefined)).toEqual([])
  })
})

describe('isStaff — персонал (админ или редактор)', () => {
  it('админ и редактор — персонал', () => {
    expect(isStaff({ roles: ['admin'] })).toBe(true)
    expect(isStaff({ roles: ['editor'] })).toBe(true)
    expect(isStaff({ roles: ['admin', 'editor'] })).toBe(true)
  })

  it('остальные — не персонал', () => {
    expect(isStaff({ roles: ['resident'] })).toBe(false)
    expect(isStaff({ roles: [] })).toBe(false)
    expect(isStaff(null)).toBe(false)
  })
})

describe('isAdmin — только админ', () => {
  it('админ — да, редактор — нет', () => {
    expect(isAdmin({ roles: ['admin'] })).toBe(true)
    expect(isAdmin({ roles: ['editor'] })).toBe(false)
    expect(isAdmin({ roles: ['admin', 'editor'] })).toBe(true)
  })

  it('гость и не-массив ролей — не админ', () => {
    expect(isAdmin(null)).toBe(false)
    expect(isAdmin({ roles: 'admin' })).toBe(false)
  })
})

describe('hasRole — поиск роли по имени', () => {
  it('роль ищется в списке ролей', () => {
    expect(hasRole({ roles: ['admin', 'editor'] }, 'editor')).toBe(true)
    expect(hasRole({ roles: ['admin'] }, 'editor')).toBe(false)
    expect(hasRole(null, 'admin')).toBe(false)
  })
})
