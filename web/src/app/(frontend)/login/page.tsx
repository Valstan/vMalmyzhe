import type { Metadata } from 'next'

import { authErrorText } from '../../../lib/auth/errors'
import { esaPublicUrl } from '../../../lib/auth/esaInternal'
import { sanitizeNextPath } from '../../../lib/auth/nextPath'
import { safeHref } from '../../../lib/redirectTarget'
import { firstParam, type SearchParams } from '../../../lib/searchParams'
import { SITE_URL } from '../../../lib/site'

// Вход в экосистему вМалмыже.рф — страница портала.
//
// Человек заходит по логину и паролю (регистрация — рядом) или по ВК ID.
// Успех обрабатывает /api/auth/password: сервер спрашивает ЕСА по внутреннему
// API и ставит две cookie — сессию портала и зонную сессию ЕСА (вход общий для
// всех сервисов зоны).
//
// Страница читает query, поэтому динамическая: отдавать её из ISR нельзя —
// в адресе может быть код отказа.
export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Вход',
  description:
    'Вход в экосистему вМалмыже.рф: один аккаунт для портала и всех городских сервисов — по логину с паролем или через ВК ID.',
  alternates: { canonical: '/login' },
}

type Args = { searchParams: Promise<SearchParams> }

export default async function LoginPage({ searchParams }: Args) {
  const sp = await searchParams
  // Параметры могут прийти МАССИВОМ (повторяющийся ключ в адресе) — читаем
  // первый: правило одно на проект (lib/searchParams.ts, промт КАРМАНА #467).
  // Раньше массив ломал код отказа («система недоступна» вместо «логин
  // занят») и режим регистрации.
  const register = firstParam(sp.mode) === 'register'
  // Текст отказа зависит от режима: требования «логин — латиницей, пароль —
  // от 8 знаков» — это правило РЕГИСТРАЦИИ. При входе они не действуют
  // (сервис принимает и логин короче трёх знаков, и пароль короче восьми), и
  // называть их при отказе по входу было бы неправдой (промт КАРМАНА #544).
  const error = authErrorText(firstParam(sp.error), register ? 'register' : 'login')
  // Гард возврата — тот же, что и в маршрутах входа (`lib/auth/nextPath.ts`):
  // правило одно на страницу, парольный вход и возврат из ВК.
  const next = sanitizeNextPath(firstParam(sp.next)) ?? '/'
  const esaUrl = esaPublicUrl()
  // ⚠️ Адрес, уходящий в `href`, проверяется общим правилом портала
  // (`lib/redirectTarget.ts::safeHref`) — тем же, что ссылка в тексте новости,
  // ссылка на оригинал и пункт меню (промт КАРМАНА #1115). Раньше проверки
  // здесь не было: адрес ЕСА из окружения подставлялся в ссылку как есть.
  //
  // Теперь адрес из окружения — ещё и АДРЕС (промт КАРМАНА #1466): «это
  // http(s)-адрес» проверяется при чтении окружения
  // (`lib/auth/esaInternal.ts::esaAddressFromEnv`), а здесь — последний рубеж:
  // ссылка, которая не годится, не рендерится вовсе.
  const vkHref = esaUrl
    ? safeHref(
        `${esaUrl}/auth/vk/login?next=${encodeURIComponent(`${SITE_URL}/api/auth/vk-return?next=${encodeURIComponent(next)}`)}`,
      )
    : null

  return (
    <section className="auth-page">
      <div className="auth-card">
        <p className="eyebrow">Единый вход</p>
        <h1>{register ? 'Регистрация' : 'Вход в экосистему'}</h1>
        <p className="muted">
          Один аккаунт для портала и всех городских сервисов Малмыжа: новости, афиша,
          справчник услуг, праздники, школа. Вход общий — на любом сервисе вы уже
          вошли.
        </p>

        {error ? (
          <p className="auth-card__error" role="alert">
            {error}
          </p>
        ) : null}

        <form method="post" action="/api/auth/password" className="auth-form">
          <input type="hidden" name="mode" value={register ? 'register' : 'login'} />
          <input type="hidden" name="next" value={next} />
          <label className="auth-form__field">
            <span>Логин</span>
            <input
              name="login"
              type="text"
              required
              minLength={register ? 3 : undefined}
              maxLength={64}
              autoComplete="username"
              pattern={register ? '[A-Za-z0-9_.-]{3,64}' : undefined}
              placeholder="ivan_petrov"
            />
          </label>
          <label className="auth-form__field">
            <span>Пароль</span>
            <input
              name="password"
              type="password"
              required
              minLength={register ? 8 : undefined}
              maxLength={256}
              autoComplete={register ? 'new-password' : 'current-password'}
              placeholder={register ? 'не короче 8 знаков' : undefined}
            />
          </label>
          {register ? (
            <>
              <label className="auth-form__field">
                <span>Электронная почта (если есть)</span>
                <input name="email" type="email" autoComplete="email" placeholder="ivan@example.ru" />
              </label>
              <label className="auth-form__field">
                <span>Инвайт-код (если требуется)</span>
                <input name="inviteCode" type="text" autoComplete="off" placeholder="если вход свободный — оставьте пустым" />
              </label>
            </>
          ) : null}
          <button type="submit" className="button auth-form__submit">
            {register ? 'Создать аккаунт' : 'Войти'}
          </button>
        </form>

        {vkHref ? (
          <>
            <div className="auth-card__or">или</div>
            <a className="button button--secondary auth-card__vk" href={vkHref}>
              Войти через ВК ID
            </a>
          </>
        ) : (
          <p className="muted">Вход через ВК ID сейчас недоступен.</p>
        )}

        {/* Запасной путь — классический OIDC-вход через страницу ЕСА. Он работает,
            даже если внутренний API недоступен: браузер сам уходит на
            вход.вмалмыже.рф и возвращается сюда с кодом. */}
        <p className="auth-card__switch">
          <a href={`/api/auth/start?next=${encodeURIComponent(next)}`}>
            Войти через единый вход (вход.вмалмыже.рф)
          </a>
        </p>

        <p className="auth-card__switch">
          {register ? (
            <>
              Уже есть аккаунт?{' '}
              <a href={`/login${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`}>Войти</a>
            </>
          ) : (
            <>
              Нет аккаунта?{' '}
              <a
                href={`/login?mode=register${next !== '/' ? `&next=${encodeURIComponent(next)}` : ''}`}
              >
                Зарегистрироваться
              </a>
            </>
          )}
        </p>

        <p className="auth-card__note">
          Нажимая «Войти», вы соглашаетесь с тем, что сервисы экосистемы узнают, что вы
          вошли. Данные останутся в Малмыже — ими делятся только сервисы, куда вы
          вошли сами.
        </p>
      </div>
    </section>
  )
}
