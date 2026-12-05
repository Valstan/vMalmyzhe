import Link from 'next/link'
import React, { Suspense } from 'react'

import { METRIKA_ID } from '../../../lib/metrika'
import { pagePath, sectionPath } from '../../../lib/postPaths'
import type { NavItem } from '../../../lib/siteNav'
import { AUTHOR_CREDIT, AUTHOR_URL, CONTACTS, SERVICES_CATALOG_URL, SITE_NAME } from '../../../lib/site'
import { AuthBadge } from './AuthBadge'
import { MetrikaInformer } from './MetrikaInformer'
import { YandexMetrika } from './YandexMetrika'

// Тип пункта меню живёт в `lib/siteNav.ts` (правило «пункты меню — одно
// место», промт КАРМАНА #1115).
export type ChromeContent = {
  brand: string | null
  nav: NavItem[]
  copyright: string | null
  contacts: string | null
} | null

// Шапка + подвал сайта. Тексты приходят из глобалов header/footer (могут быть
// пустыми в свежем каркасе) — тогда падаем на код-фолбэк.
export function SiteChrome({
  chrome,
  children,
}: {
  chrome: ChromeContent
  children: React.ReactNode
}) {
  const brand = chrome?.brand || SITE_NAME
  // Адреса рубрик и статических страниц — из общего правила
  // (`lib/postPaths.ts`), а не руками: правило «как выглядит адрес рубрики и
  // страницы» живёт в одном месте (промт КАРМАНА #1282), и рукописный адрес
  // — это копия правила, которая с ним разъезжается. Строки — прежние.
  const nav = chrome?.nav?.length
    ? chrome.nav
    : [
        { label: 'Новости', href: '/news' },
        { label: 'Афиша', href: sectionPath('afisha') },
        { label: 'Объявления', href: sectionPath('obyavleniya') },
        { label: 'Культура и спорт', href: sectionPath('kultura-sport') },
        { label: 'История Малмыжа', href: sectionPath('istoriya-malmyzha') },
        { label: 'Поиск', href: '/search' },
      ]
  const copyright = chrome?.copyright || `© ${new Date().getFullYear()} ${SITE_NAME}`

  return (
    <div className="site">
      <div className="utility-bar">
        <div className="container utility-bar__inner">
          <span>Малмыж и Малмыжский район</span>
          <span className="utility-bar__message">Всё важное — рядом</span>
          <a href="tel:112">Экстренные службы: 112</a>
          {/* Вход через ЕСА вМалмыже.рф (mandate 26.07). Рендерится только
              когда вход включён на сервере — см. AuthBadge. Suspense обязателен:
              AuthBadge читает useSearchParams, без границы статичный пререндер
              страницы падает на сборке (Next 16). */}
          <Suspense>
            <AuthBadge />
          </Suspense>
        </div>
      </div>
      <header className="site-header">
        <div className="container site-header__inner">
          <Link href="/" className="site-brand">
            <span className="site-brand__name">{brand}</span>
            <span className="site-brand__tagline">Город, район, наши люди</span>
          </Link>
          <form className="header-search" action="/search" role="search">
            <input name="q" type="search" aria-label="Поиск по сайту" placeholder="Найти новость, событие, организацию" />
            <button type="submit" aria-label="Искать">⌕</button>
          </form>
          {/* Кнопка в каталог сервисов экосистемы — п.3 стандарта онбординга
              (внешний домен, поэтому обычный <a>, а не next/link). */}
          <a className="services-cta" href={SERVICES_CATALOG_URL}>
            <span className="services-cta__icon" aria-hidden="true">
              ✦
            </span>
            <span className="services-cta__text">
              <strong>Сервисы вМалмыже.рф</strong>
              <small>Все городские сервисы — в одном каталоге</small>
            </span>
            <span className="services-cta__arrow" aria-hidden="true">
              →
            </span>
          </a>
          <nav className="site-nav" aria-label="Основная навигация">
            {nav.map((item, i) => (
              <Link key={`${item.href}-${i}`} href={item.href}>
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>

      <main className="site-main container">{children}</main>

      <footer className="site-footer">
        <div className="container site-footer__grid">
          <div>
            <div className="site-footer__brand">{brand}</div>
            <p>Местный портал для жителей Малмыжа и Малмыжского района.</p>
          </div>
          <div>
            <strong>Разделы</strong>
            <Link href="/news">Новости</Link>
            <Link href={sectionPath('afisha')}>Афиша</Link>
            <Link href={sectionPath('obyavleniya')}>Объявления</Link>
          </div>
          <div>
            <strong>Портал</strong>
            <Link href="/search">Поиск</Link>
            <Link href={pagePath('o-proekte')}>О проекте</Link>
            <Link href={pagePath('reklama')}>Разместить рекламу</Link>
          </div>
          <div>
            <strong>Связаться</strong>
            {chrome?.contacts ? (
              <p className="site-footer__contacts">{chrome.contacts}</p>
            ) : (
              // Фолбэк — публичные контакты (решение владельца 29.09).
              <p className="site-footer__contacts">
                <a href={`tel:${CONTACTS.phone}`}>{CONTACTS.phoneLabel}</a>
                {', '}
                <a href={CONTACTS.telegram}>{CONTACTS.telegramLabel}</a>
              </p>
            )}
          </div>
        </div>
        {METRIKA_ID ? (
          <div className="container site-footer__stats">
            <span className="site-footer__stats-label">Посещаемость</span>
            <MetrikaInformer />
            {/* Уведомление об обработке данных: аналитика — это обработка данных
                посетителя, и о ней надо сказать там же, где стоит счётчик. */}
            <span className="site-footer__privacy">
              Сайт использует Яндекс.Метрику —{' '}
              <a
                href="https://yandex.ru/legal/confidential/"
                rel="nofollow noopener"
                target="_blank"
              >
                политика конфиденциальности
              </a>
            </span>
          </div>
        ) : null}
        <div className="container site-footer__bottom">
          <p className="site-footer__copyright">{copyright}</p>
          {/* Подпись автора — п.4 стандарта онбординга (mandate 2026-08-01). */}
          <span className="site-footer__author">
            Сделано с заботой о нашем районе. (с){' '}
            <a href={AUTHOR_URL} rel="author noopener" target="_blank">
              {AUTHOR_CREDIT}
            </a>
            , {new Date().getFullYear()}
          </span>
        </div>
      </footer>
      <YandexMetrika />
    </div>
  )
}
