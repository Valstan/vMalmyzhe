import { describe, expect, it } from 'vitest'

import { siteNavItems } from './siteNav'

// Пункты меню — ОДНО правило на портал (промт КАРМАНА #1115).
//
// Причина. Адрес пункта меню вводит редактор (глобал «Шапка сайта», поле
// «nav»), а в `href` он уходил как есть: 'javascript:…' исполнился бы на
// нашем домене, '//чужой.дом' уводил бы человека с сайта. Проверка стояла
// только на границе доставки из ВК — то есть в базу попадало всё, что ввёл
// редактор.
//
// Пункт без подписи или без адреса не показывался и раньше — правило прежнее,
// добавлено лишь «или с непригодным адресом».
describe('siteNavItems — пункты меню', () => {
  it('пригодные пункты остаются как есть', () => {
    expect(
      siteNavItems([
        { label: 'Новости', href: '/news' },
        { label: 'Афиша', href: '/news/section/afisha' },
        { label: 'Другой сервис', href: 'https://example.com/' },
      ]),
    ).toEqual([
      { label: 'Новости', href: '/news' },
      { label: 'Афиша', href: '/news/section/afisha' },
      { label: 'Другой сервис', href: 'https://example.com/' },
    ])
  })

  it('пункт без подписи или без адреса не показывается (прежнее поведение)', () => {
    expect(siteNavItems([{ label: '', href: '/news' }])).toEqual([])
    expect(siteNavItems([{ label: 'Новости', href: '' }])).toEqual([])
  })

  it('пункт с непригодным адресом не показывается', () => {
    expect(
      siteNavItems([
        { label: 'Куда-то', href: 'javascript:alert(1)' },
        { label: 'Куда-то', href: '//evil.example' },
        { label: 'Куда-то', href: 'data:text/html,<b>x</b>' },
      ]),
    ).toEqual([])
  })

  it('пригодный пункт рядом с непригодным остаётся', () => {
    expect(
      siteNavItems([
        { label: 'Куда-то', href: 'javascript:alert(1)' },
        { label: 'Новости', href: '/news' },
      ]),
    ).toEqual([{ label: 'Новости', href: '/news' }])
  })

  it('мусор в поле nav → пустой список, а не падение', () => {
    expect(siteNavItems(undefined)).toEqual([])
    expect(siteNavItems(null)).toEqual([])
    expect(siteNavItems('новости')).toEqual([])
    expect(siteNavItems([null, 42, { label: 'Новости', href: '/news' }])).toEqual([
      { label: 'Новости', href: '/news' },
    ])
  })
})
