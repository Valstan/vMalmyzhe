import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

// «Поставить сессионную cookie портала» — ОДНО правило на проект.
//
// Причина (промт КАРМАНА #1096). Правило было написано ДВАЖДЫ:
// `app/api/auth/_shared.ts::setPortalSessionCookie` (своё место — общий
// помощник маршрутов входа) и копией в `app/api/auth/callback/route.ts`:
// возврат из ЕСА ставил cookie сам, рядом с правилом. Копия копии: правка
// атрибутов в одном месте не доезжала до другого — ровно тот класс, который
// проект закрывал уже четыре раза (#875 — адреса ленты, #911 — постраничный
// сбор, #963 — чтение баннеров, #1031 — адреса в строке журнала).
//
// Теперь правило живёт в `_shared.ts`, а маршрут возврата берёт его оттуда.
// Сканер ниже следит, чтобы копия не вернулась.
//
// Признак копии — вызов `res.cookies.set(SESSION_COOKIE, sealSession(`:
// по нему узнаётся именно «поставить подписанную сессию», а не гашение cookie
// (у гашения другая строка — `maxAge: 0`).

const srcDir = fileURLToPath(new URL('../../..', import.meta.url))

const collectSources = (dir: string): string[] => {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = `${dir}/${entry.name}`
    if (entry.isDirectory()) {
      out.push(...collectSources(full))
      continue
    }
    if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.tsx')) continue
    if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.test.tsx')) continue
    out.push(full)
  }
  return out
}

const relative = (file: string): string =>
  file.slice(srcDir.length).replace(/\\/g, '/').replace(/^\//, '')

const MARKER = 'res.cookies.set(SESSION_COOKIE, sealSession('

describe('правило «поставить сессионную cookie портала» — одно место', () => {
  it('в проекте написано ровно один раз', () => {
    const offenders = collectSources(srcDir).filter((file) =>
      readFileSync(file, 'utf8').includes(MARKER),
    )
    // Своё место — `app/api/auth/_shared.ts`; всё остальное — копия.
    expect(offenders.map(relative)).toEqual(['app/api/auth/_shared.ts'])
  })
})

// «Секрет подписи сессии портала» — ОДНО место на портал.
//
// Причина (промт КАРМАНА #1115). Правило «взять PAYLOAD_SECRET» было
// написано ТРИЖДЫ: в `app/api/auth/_shared.ts::authEnv`, копией в
// `app/api/auth/password/route.ts` и копией в `app/api/auth/vk-return/route.ts`.
// Копия копии: правка в одной копии не доезжала до другой — например, смена
// способа чтения окружения тихо ломала бы один из входов.
//
// Признак копии — прямой read `process.env.PAYLOAD_SECRET`. Своё место —
// `_shared.ts::portalSessionSecret`. `payload.config.ts` — исключение: там
// тот же env читает сам Payload (секрет CMS), это другое правило.
const SECRET_MARKER = 'process.env.PAYLOAD_SECRET'

describe('правило «секрет подписи сессии портала» — одно место', () => {
  it('читается в одном месте, а не в трёх копиях', () => {
    const offenders = collectSources(srcDir).filter((file) => {
      const rel = relative(file)
      if (rel === 'app/api/auth/_shared.ts') return false
      if (rel === 'payload.config.ts') return false
      return readFileSync(file, 'utf8').includes(SECRET_MARKER)
    })
    expect(offenders.map(relative)).toEqual([])
  })
})

// «Транзакционная cookie портала» — ОДНО место (промт КАРМАНА #1134).
//
// Причина. Набор атрибутов транзакционной cookie `vm_oidc_tx` был написан
// ДВАЖДЫ: в `api/auth/start/route.ts` (установка) и в `api/auth/_shared.ts`
// (гашение) — копия копии. И копия была неверной: гашение забыло `Secure`, а
// по RFC 6265bis небезопасная cookie не перезаписывает безопасную, то есть
// браузер ИГНОРИРОВАЛ удаление и подписанная транзакция (state, nonce,
// PKCE-verifier) жила в браузере до конца своего срока.
//
// Ровно эту граблю проект уже знает для сессии жителя: `clearSessionCookie`
// перезаписывает cookie полным набором атрибутов. Теперь оба правила —
// установка и гашение — берут набор атрибутов из одного места.
//
// Признак копии — прямой вызов `res.cookies.set(TX_COOKIE`. Своё место —
// `_shared.ts`.
const TX_COOKIE_MARKER = 'res.cookies.set(TX_COOKIE'

describe('правило «транзакционная cookie портала» — одно место', () => {
  it('ставится и гасится в одном месте, а не в двух', () => {
    const offenders = collectSources(srcDir).filter((file) =>
      readFileSync(file, 'utf8').includes(TX_COOKIE_MARKER),
    )
    expect(offenders.map(relative)).toEqual(['app/api/auth/_shared.ts'])
  })
})

// «Вход портала не настроен → 404» — ОДНО место (промт КАРМАНА #1375).
//
// Причина. Правило было написано руками в ТРЁХ маршрутах (`start`, `callback`,
// `logout`) — копия копии, и сканера на него не было: ни один из прежних
// сканеров не смотрел на этот признак, то есть копия могла появиться снова и
// никто бы её не заметил.
//
// И копии уже разошлись по смыслу: в `logout` этот ответ был НЕВЕРНЫМ (выход
// обязан гасить сессию портала всегда — она подписана секретом ПОРТАЛА, а не
// ЕСА), то есть «правка в одной копии — не правка, а расхождение» повторилось
// ровно в том случае, когда это было важно.
//
// Признак копии — прямой ответ `new Response('Not Found'`. Своё место —
// `_shared.ts::authNotFound`.
const NOT_FOUND_MARKER = "new Response('Not Found'"

describe('правило «вход портала не настроен → 404» — одно место', () => {
  it('отвечает 404 в одном месте, а не в трёх копиях', () => {
    const offenders = collectSources(srcDir).filter((file) =>
      readFileSync(file, 'utf8').includes(NOT_FOUND_MARKER),
    )
    expect(offenders.map(relative)).toEqual(['app/api/auth/_shared.ts'])
  })
})
