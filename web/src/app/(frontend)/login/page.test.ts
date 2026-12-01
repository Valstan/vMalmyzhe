import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import LoginPage from './page'

// Параметры страницы входа могут прийти МАССИВОМ (промт КАРМАНА #467).
//
// Причина. Next.js отдаёт странице `searchParams` как объект, и повторяющийся
// ключ превращается в МАССИВ: `?mode=register&mode=x` → `mode === ['register',
// 'x']`. Страница читала параметры как строки:
//
// - `sp.mode === 'register'` на массиве — всегда false: массив не равен строке
//   даже по одному значению. То есть режим регистрации просто не включался;
// - `AUTH_ERRORS[sp.error]` на массиве из ДВУХ значений давал ключ
//   `'email_taken,other'` → undefined → запасной текст «система недоступна».
//   Человек, которому отказали из-за занятого адреса, читал бы, что у него
//   что-то сломалось.
//
// Правило одно на проект: первый параметр — единственное, что читаем
// (lib/searchParams.ts).

const render = async (sp: Record<string, string | string[] | undefined>) =>
  renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(sp) }))

describe('страница входа: параметры приходят массивом', () => {
  it('код отказа читается, а не теряется', async () => {
    const html = await render({ error: ['email_taken', 'что-то-ещё'] })

    expect(html).toContain('адрес уже занят')
    expect(html).not.toContain('недоступна')
  })

  it('режим регистрации включается', async () => {
    const html = await render({ mode: ['register'] })

    expect(html).toContain('Регистрация')
    expect(html).toContain('Создать аккаунт')
  })

  it('обычная строка работает как прежде', async () => {
    const html = await render({ mode: 'register', error: 'login_taken' })

    expect(html).toContain('Регистрация')
    expect(html).toContain('логин уже занят')
  })

  it('без параметров — обычная страница входа', async () => {
    const html = await render({})

    expect(html).toContain('Вход в экосистему')
    expect(html).not.toContain('Создать аккаунт')
  })
})
