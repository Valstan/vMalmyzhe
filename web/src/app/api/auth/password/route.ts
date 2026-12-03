import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { esaLogin, esaRegister } from '../../../../lib/auth/esaInternal'
import type { EsaSessionCookie } from '../../../../lib/auth/esaInternal'
import { sanitizeNextPath } from '../../../../lib/auth/nextPath'
import { sessionFromEsaUser } from '../../../../lib/auth/session'
import { siteBaseUrl } from '../../../../lib/site'
import { portalSessionSecret, setPortalSessionCookie } from '../_shared'

// POST /api/auth/password — вход посетителя по логину и паролю, и регистрация.
//
// Форма (обычный POST, без JS): логином/паролем человек заходит на портал и на
// все соседние сервисы зоны сразу. Проверка пароля — на сервере ЕСА (сервер к
// серверу по loopback): пароль не ходит через браузер.
//
// Две cookie в ответе:
//   * `__Host-vm_resident` — сессия портала (host-only, подпись PAYLOAD_SECRET);
//   * `setka_session` с доменом зоны — сессия ЕСА, общая для всех сервисов
//     экосистемы (D-072: «вход сам по себе и есть фича»).
export const dynamic = 'force-dynamic'

// Правило «логин и пароль» в портале НЕ дублируется — оно одно и живёт у
// сервиса (esa/app/accounts.py::LoginIn / RegisterIn). Прежняя копия была
// строже сервиса и одинаковой для обоих режимов (промт КАРМАНА #544) — см.
// пояснение у проверки ниже.

// Ставим cookie сессии ЕСА ровно как её описал сервис: домен зоны, Secure,
// httpOnly. Наша подпись тут ни при чём — значение ЕСА подписала сама.
//
// ⚠️ Атрибуты берём из описания сервиса, а не пишем у себя (промт КАРМАНА
// #526): правило «как выглядит кука сессии ЕСА» живёт в сервисе
// (esa/app/auth.py::session_cookie). Старый сервис (без новых полей) —
// значения по умолчанию, как и раньше.
const setEsaSessionCookie = (res: NextResponse, session: EsaSessionCookie): void => {
  res.cookies.set(session.name, session.value, {
    httpOnly: session.http_only ?? true,
    sameSite: (session.same_site ?? 'lax') as 'lax' | 'strict' | 'none',
    secure: session.secure,
    path: session.path || '/',
    ...(session.domain ? { domain: session.domain } : {}),
    maxAge: session.max_age,
  })
}

export const POST = async (req: NextRequest): Promise<Response> => {
  // Адрес для редиректов — по общему правилу базового URL (lib/site.ts):
  // NEXT_PUBLIC_SERVER_URL, иначе origin самого запроса. Прежний фолбэк ('/')
  // был НЕ валидной базой URL: `new URL(path, '/')` бросает, и отказ входа
  // (неверный пароль, лимит) отдавал 500 вместо редиректа на страницу входа.
  // Правило было написано здесь копией и ещё в двух маршрутах входа
  // (промт КАРМАНА #725).
  const serverUrl = siteBaseUrl(req.nextUrl.origin)

  // Тело запроса — form (страница входа шлёт обычной формой). Тело НЕ form
  // (JSON от робота или от кривого клиента) → `formData()` бросает, и
  // исключение уходило наружу: публичный вход отвечал 500. Отказ должен
  // называть свой факт и вести человека на страницу входа — тот же класс,
  // что закрыт в соседнем маршруте (api/auth/vk-return: «отказ — редирект на
  // страницу входа, а не 500»). Текст отказа — общий (lib/auth/errors.ts):
  // «Проверьте логин и пароль.»
  let form: FormData
  try {
    form = await req.formData()
  } catch (err) {
    console.error(
      '[auth/password] тело запроса не разобрано как form:',
      err instanceof Error ? err.message : err,
    )
    return NextResponse.redirect(new URL('/login?error=invalid_request', serverUrl), 303)
  }

  const mode = form.get('mode') === 'register' ? 'register' : 'login'
  const login = String(form.get('login') ?? '').trim()
  const password = String(form.get('password') ?? '')
  const email = String(form.get('email') ?? '').trim()
  const inviteCode = String(form.get('inviteCode') ?? '').trim()
  // Куда возвращать после входа: только относительный путь внутри портала.
  // Гард — общий с остальными входами (`lib/auth/nextPath.ts`): он пропускает
  // обратный слэш ('/\evil.example'), который браузер читает как '//' и уводит
  // человека на чужой дом.
  const next = sanitizeNextPath(String(form.get('next') ?? '')) ?? '/'

  // Коды отказа едут в адрес как есть: текст пользователю даёт страница входа
  // (единое место, где живут все формулировки), детали — в лог.
  //
  // ⚠️ Отказ СОХРАНЯЕТ `next` (промт КАРМАНА #446): раньше адрес возврата
  // терялся, и человек, пришедший входами на конкретную страницу, после
  // неверного пароля оказывался на главной — то есть цель входа у него
  // исчезала. Гард тот же, что у успешного входа: путь уже проверен выше.
  const fail = (code: string): Response => {
    const params = new URLSearchParams({ error: code })
    if (mode === 'register') params.set('mode', 'register')
    if (next !== '/') params.set('next', next)
    return NextResponse.redirect(new URL(`/login?${params.toString()}`, serverUrl), 303)
  }

  // Проверки логина и пароля здесь НЕТ — и это не ослабление, а возврат
  // правила его владельцу. Правило одно и живёт у сервиса
  // (esa/app/accounts.py): для РЕГИСТРАЦИИ — логин 3..64 латиницей и пароль
  // от 8 знаков, для ВХОДА — логин 1..64 и пароль 1..256 (перенесённые со
  // Сарафана аккаунты бывают короче).
  //
  // Копия правила в портале была строже сервиса и ОДИНАКОВОЙ для обоих
  // режимов: человек с перенесённым аккаунтом (пароль короче 8 знаков) не
  // мог войти через портал, хотя через страницу ЕСА — мог. И портал
  // показывал ему текст от ПРАВИЛА РЕГИСТРАЦИИ («логин — латиницей, пароль —
  // от 8 знаков») — то есть говорил неправду о его данных (промт КАРМАНА
  // #544).
  //
  // Теперь данные уходят к сервису, а его отказ приходит с машинным кодом
  // причины — и человек видит честный текст (lib/auth/errors.ts).

  const result =
    mode === 'register'
      ? await esaRegister({
          login,
          password,
          ...(email ? { email } : {}),
          ...(inviteCode ? { invite_code: inviteCode } : {}),
        })
      : await esaLogin(login, password)

  if (!result.ok) {
    console.error(`[auth/password] отказ (${mode}): ${result.code}`)
    return fail(result.code)
  }

  const { user, session } = result.value
  const secret = portalSessionSecret()
  if (!secret) {
    console.error('[auth/password] нет PAYLOAD_SECRET — сессию портала не записать')
    return fail('unavailable')
  }

  const nowS = Math.floor(Date.now() / 1000)
  const res = NextResponse.redirect(new URL(next, serverUrl), 303)
  setPortalSessionCookie(res, sessionFromEsaUser(user, nowS), secret)
  setEsaSessionCookie(res, session)
  return res
}
