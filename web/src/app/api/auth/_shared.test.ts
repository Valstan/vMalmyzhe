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
