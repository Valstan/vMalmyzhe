import type { Metadata } from 'next'

import { esaServices } from '../../../lib/auth/esaInternal'
import { safeHref } from '../../../lib/redirectTarget'

// Каталог сервисов экосистемы Малмыжа — на портале.
//
// Источник один: список живёт в сервисе ЕСА (он же владелец каталога), портал
// забирает его по внутреннему API. Дубль списка в коде портала — это два
// места, которые со временем разойдутся (правило #087: правка в одной копии
// — это не правка, а расхождение).
//
// ⚠️ Адрес карточки — ИЗВНЕ (по сети, из другого сервиса), и он уходит в
// `href`. Значит, проверяется он общим правилом портала
// (`lib/redirectTarget.ts::safeHref`) — тем же, что ссылка в тексте новости,
// ссылка на оригинал и пункт меню (промт КАРМАНА #1115).
//
// Раньше проверки здесь не было: адрес из каталога уходил в `href` как есть, то
// есть 'javascript:…' исполнился бы по клику на НАШЕМ домене, а '//чужой.дом'
// увёл бы человека с сайта. Каталог правит оператор — то есть это ввод
// редактора, ровно как пункт меню.
//
// Карточка с непригодным адресом НЕ исчезает: в каталоге видно, какие сервисы
// есть (название и описание), — но вести она никуда не ведёт, и в журнал идёт
// строка (иначе «мой сервис не открывается» — загадка без следа; тот же
// принцип, что в `lib/siteNav.ts` и `lib/withRetry.ts::degraded`).
export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Сервисы Малмыжа',
  description:
    'Все городские сервисы Малмыжа и Малмыжского района в одном каталоге: новости и афиша портала, справчник услуг, праздники, школа, такси, культура.',
  alternates: { canonical: '/services' },
}

export default async function ServicesPage() {
  const result = await esaServices()
  if (!result.ok) {
    // Отказ внутреннего API — не «каталога просто нет»: страница честно
    // говорит, что каталог недоступен, а в журнале портала не было НИ ОДНОЙ
    // строки. Транспортные сбои `call()` пишет сам (lib/auth/esaInternal.ts),
    // а отказ по существу (ЕСА ответила 500, вернула неожиданное тело) —
    // молчал: узнать о поломке можно было только глазами владельца. Тот же
    // класс, что закрыт в esaInternal.ts («сетевой сбой попадает в журнал»),
    // но доведён до конца не был (промт КАРМАНА #963).
    console.error(`[services] каталог сервисов ЕСА недоступен: ${result.code} (HTTP ${result.status})`)
  }
  const services = result.ok ? result.value : []

  return (
    <section className="services-page">
      <p className="eyebrow">Каталог</p>
      <h1>Сервисы Малмыжа</h1>
      <p className="muted">
        Все городские сервисы — на одной странице. Вход общий: вошли на портале — вошли
        везде.
      </p>

      {services.length > 0 ? (
        <div className="services-grid">
          {services.map((s) => {
            // Адрес карточки проверяется общим правилом портала (см. начало
            // файла): значение приходит извне и уходит в `href`.
            const href = safeHref(s.url)
            if (!href) {
              console.warn('[services] карточка с непригодным адресом — ссылка не ведёт:', {
                title: s.title,
                url: s.url,
              })
            }
            const body = (
              <>
                <span className="services-card__icon" aria-hidden="true">
                  {s.emoji}
                </span>
                <span className="services-card__body">
                  <span className="services-card__title">{s.title}</span>
                  <span className="services-card__desc">{s.desc}</span>
                </span>
                {href ? (
                  <span className="services-card__arrow" aria-hidden="true">
                    →
                  </span>
                ) : null}
              </>
            )
            return href ? (
              <a key={s.title} className="services-card" href={href} rel="noopener noreferrer">
                {body}
              </a>
            ) : (
              <div key={s.title} className="services-card">
                {body}
              </div>
            )
          })}
        </div>
      ) : (
        <p className="muted">
          Каталог сервисов сейчас недоступен. Список также открыт по адресу{' '}
          <a href="https://xn--b1ae3a1a.xn--80adkdyec4j.xn--p1ai/services">вход.вмалмыже.рф</a>.
        </p>
      )}
    </section>
  )
}
