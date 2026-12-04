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

// Код отказа приходит из query — то есть из публичного URL.
//
// Причина (промт КАРМАНА #1149). Карта кодов отказа искала значение по имени
// как по ключу объекта, а не среди СОБСТВЕННЫХ свойств: «?error=constructor»
// давал функцию Object, «?error=__proto__» — объект. React такое рисовать не
// умеет, и публичная страница входа падала целиком.
describe('страница входа: код отказа из адресной строки не роняет страницу', () => {
  it('обманное имя кода — обычный запасной текст', async () => {
    const html = await render({ error: 'constructor' })
    expect(html).toContain('Вход в экосистему')
  })

  it('все унаследованные имена — запасной текст, а не падение', async () => {
    for (const code of ['__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
      const html = await render({ error: code })
      expect(html).toContain('Вход в экосистему')
    }
  })
})

// Требования «логин — 3..64 латиницей» и «пароль — от 8 знаков» — это
// правило РЕГИСТРАЦИИ (esa/app/accounts.py::RegisterIn). Применённые к входу,
// они не пускали человека с перенесённым аккаунтом (пароль короче 8 знаков)
// даже на страницу входа: браузер блокировал отправку формы. А текст отказа
// с теми же требованиями говорил человеку неправду — про его данные, о
// которых никто ничего не утверждал (промт КАРМАНА #544).
describe('страница входа: требования регистрации не применяются к входу', () => {
  it('в режиме входа форма не требует правил регистрации', async () => {
    const html = await render({})

    expect(html).not.toContain('pattern="[A-Za-z0-9_.-]{3,64}"')
    expect(html).not.toContain('minLength="3"')
    expect(html).not.toContain('minLength="8"')
    expect(html).not.toContain('не короче 8 знаков')
  })

  it('в режиме регистрации требования на месте', async () => {
    const html = await render({ mode: 'register' })

    expect(html).toContain('pattern="[A-Za-z0-9_.-]{3,64}"')
    expect(html).toContain('minLength="3"')
    expect(html).toContain('minLength="8"')
    expect(html).toContain('не короче 8 знаков')
  })

  it('текст отказа при входе не обещает правил регистрации', async () => {
    const loginHtml = await render({ error: 'invalid_request' })
    expect(loginHtml).toContain('Проверьте логин и пароль')
    expect(loginHtml).not.toContain('от 8 знаков')

    const registerHtml = await render({ mode: 'register', error: 'invalid_request' })
    expect(registerHtml).toContain('от 8 знаков')
  })
})
