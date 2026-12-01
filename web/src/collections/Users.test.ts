import { describe, expect, it } from 'vitest'

import { adminOnly } from '../access/adminOnly'
import { adminOrEditor } from '../access/adminOrEditor'
import { Users } from './Users'

// Правила ролей в коллекции пользователей — ИЗ общих хелперов (промт
// КАРМАНА #422).
//
// Причина: в Users.ts правило «кто может войти в админку» и правило «кто может
// менять роли» были написаны инлайном — копиями уже готовых adminOrEditor и
// adminOnly. Копии разъезжаются: правка одного правила не трогала другую
// копию, и «защита от самоповышения привилегий» могла разойтись с правилом
// входа в админку. Поведение при этом было одинаковым — расходилась только
// запись.

const rolesField = (
  Users.fields as Array<{ name?: string; access?: { update?: unknown } }>
).find((field) => field.name === 'roles')

describe('Users: правила ролей — общие хелперы, а не копии', () => {
  it('вход в админку — тот же adminOrEditor, что у остальных коллекций', () => {
    expect(Users.access?.admin).toBe(adminOrEditor)
  })

  it('смена ролей — тот же adminOnly', () => {
    expect(rolesField?.access?.update).toBe(adminOnly)
  })
})
