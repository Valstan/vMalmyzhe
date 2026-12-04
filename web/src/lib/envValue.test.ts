import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { envBoolOr, envSecretOr, envValueOr, isEnvValueSet } from './envValue'
import { ESA_ISSUER_DEFAULT, getEsaConfig } from './auth/esa'
import { siteBaseUrl } from './site'

// Правило «значение переменной окружения задано?» — ОДНО место на портал
// (промт КАРМАНА #1115).
//
// Причина. Правило было написано в проекте в нескольких местах и по-разному:
//
//   * `lib/secretsVault.ts` — «непустая, не пробельная строка» (канон), а в
//     `lib/auth/esa.ts::getEsaConfig` и в трёх маршрутах входа — «значение есть»
//     (`!value`). На ПРОБЕЛЬНОМ значении (переменная объявлена, а значения нет
//     — обычное дело в prod-env) копии правила разошлись с каноном: секрет
//     клиента ЕСА считался заданным (вход выглядел настроенным, а обмен кода
//     отказывал), а секрет подписи сессии портала брался как есть — сессия
//     жителя подписывалась пробелами.
//
// ⚠️ Реализация правила живёт в `lib/envValue.mjs` (plain ESM) — там же, где
// её может взять мир СБОРКИ (`next.config.js`, `lib/securityHeaders.mjs`),
// а этот файл — типизированный фасад (тот же приём, что у origin ЕСА:
// `lib/securityHeaders.mjs` + переэкспорт в `lib/auth/esa.ts`).

describe('isEnvValueSet — значение задано?', () => {
  it('обычное значение — задано', () => {
    expect(isEnvValueSet('secret')).toBe(true)
    expect(isEnvValueSet('a')).toBe(true)
  })

  it('пустое значение — не задано', () => {
    expect(isEnvValueSet('')).toBe(false)
    expect(isEnvValueSet(undefined)).toBe(false)
  })

  it('пробельное значение — не задано (канон проекта)', () => {
    // Тот же канон — в сервисе ЕСА (esa/app/config.py::_env) и в правиле
    // «значение уже на месте» комнаты КАРМАНА (lib/secretsVault.ts).
    expect(isEnvValueSet(' ')).toBe(false)
    expect(isEnvValueSet('   \t ')).toBe(false)
  })

  it('значение с пробелами ВОКРУГ — задано (обрезать нельзя)', () => {
    // Секрет подписи сессии должен совпадать байт в байт с тем, чем подписаны
    // уже выданные сессии: обрезка погасила бы все живые сессии портала.
    expect(isEnvValueSet(' secret ')).toBe(true)
  })
})

// Правило «булево из окружения» — ОДНО место на портал (промт КАРМАНА #1218).
//
// Причина. Правило было написано на портале своими словами
// (`process.env.SMTP_SECURE === 'true'`) — и разошлось с каноном: значение
// «1» — самая естественная запись в prod-env — означало «НЕТ», а «TRUE» (другой
// регистр) — тоже «нет». Флаг Secure у SMTP-транспорта молча выключался, и на
// порту 465 (неявный TLS) почта уходила по STARTTLS — то есть не уходила
// вовсе. Сервис ЕСА этот класс уже закрыл (`esa/app/config.py::_bool_env`:
// «1/true/yes/on» — да); портал — копия, которая с каноном разошлась.
describe('envBoolOr — булево из окружения', () => {
  it('«да» — 1/true/yes/on (в любом регистре)', () => {
    expect(envBoolOr('1', false)).toBe(true)
    expect(envBoolOr('true', false)).toBe(true)
    expect(envBoolOr('TRUE', false)).toBe(true)
    expect(envBoolOr('yes', false)).toBe(true)
    expect(envBoolOr('on', false)).toBe(true)
  })

  it('«нет» — 0/false/no/off', () => {
    expect(envBoolOr('0', true)).toBe(false)
    expect(envBoolOr('false', true)).toBe(false)
    expect(envBoolOr('no', true)).toBe(false)
    expect(envBoolOr('off', true)).toBe(false)
  })

  it('неизвестное значение — значение по умолчанию (не «нет»)', () => {
    expect(envBoolOr('возможно', true)).toBe(true)
    expect(envBoolOr('возможно', false)).toBe(false)
  })

  it('пустое или пробельное значение — значение по умолчанию', () => {
    expect(envBoolOr('', true)).toBe(true)
    expect(envBoolOr('   ', true)).toBe(true)
    expect(envBoolOr(undefined, false)).toBe(false)
  })

  it('значение с пробелами вокруг — обрезается перед разбором', () => {
    expect(envBoolOr(' 1 ', false)).toBe(true)
  })
})

// Сканер копий: правило написано один раз. Признак копии — сама проверка
// «значение не пробельное» (`trim() !== ''`): то есть правило не должно
// появляться в коде вторым местом. Свое место — `lib/envValue.mjs`.
const srcDir = fileURLToPath(new URL('..', import.meta.url))

const collectSources = (dir: string): string[] => {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = `${dir}/${entry.name}`
    if (entry.isDirectory()) {
      out.push(...collectSources(full))
      continue
    }
    // ⚠️ И plain-ESM исходники (`.mjs`): правило должно быть одно и для мира
    // TypeScript, и для мира сборки (`next.config.js`, `lib/securityHeaders.mjs`).
    // Прежде сканер читал только `.ts`/`.tsx` — то есть копия в plain-JS
    // оставалась невидимой (промт КАРМАНА #1218).
    if (
      !entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.tsx') &&
      !entry.name.endsWith('.mjs')
    ) {
      continue
    }
    if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.test.tsx')) continue
    out.push(full)
  }
  return out
}

const relative = (file: string): string =>
  file.slice(srcDir.length).replace(/\\/g, '/').replace(/^\//, '')

describe('правило «значение задано» — одно место', () => {
  it('в проекте написано ровно один раз', () => {
    const offenders = collectSources(srcDir).filter((file) =>
      readFileSync(file, 'utf8').includes("trim() !== ''"),
    )
    expect(offenders.map(relative)).toEqual(['lib/envRule.mjs'])
  })

  // Признак копии — «значение переменной окружения ИЛИ запасное»:
  // `process.env.X || <запасное>`. Это и есть копия правила «значение задано?»,
  // написанная своими словами: пробельное значение она считает ЗАДАННЫМ, а
  // канон — «не задано».
  //
  // Причина (промт КАРМАНА #1198). Копии стояли в `lib/site.ts`,
  // `lib/auth/esa.ts`, `lib/auth/esaInternal.ts`, `payload.config.ts` и
  // `collections/Media.ts` — и разъезжались с каноном по-разному. Самая
  // дорогая — секрет: Payload проверяет `secret` только на пустоту, то есть
  // пробельный `PAYLOAD_SECRET` ПРОХОДИЛ в конфиг, и подпись его токенов
  // становилась вычислимой из проколотого значения.
  const ENV_FALLBACK = /process\.env(?:\.[A-Za-z_]\w*|\[[^\]\n]+\])\s*\|\|/

  // Комментарии — не код: правило объясняется в них словами (в том числе
  // самим признаком копии), и такой текст проверять нельзя.
  const codeOf = (text: string): string =>
    text
      .split('\n')
      .filter((line) => {
        const trimmed = line.trim()
        return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*')
      })
      .join('\n')

  it('в проекте нет копий правила «значение или запасное»', () => {
    const offenders = collectSources(srcDir).filter((file) =>
      ENV_FALLBACK.test(codeOf(readFileSync(file, 'utf8'))),
    )
    expect(offenders.map(relative)).toEqual([])
  })

  // ⚠️ Мир СБОРКИ — отдельный файл вне `src`. Сканер должен видеть и его:
  // прежде `next.config.js` решал «задан ли адрес» своей копией правила, и
  // пробельное значение (то есть «не задан» по канону) считалось заданным —
  // а `new URL('   ')` бросает, то есть одна опечатка в prod-env роняла
  // СБОРКУ сайта (промт КАРМАНА #1218).
  it('в next.config.js нет копий правила «значение или запасное»', () => {
    const config = readFileSync(fileURLToPath(new URL('../../next.config.js', import.meta.url)), 'utf8')
    expect(ENV_FALLBACK.test(codeOf(config))).toBe(false)
  })

  // Признак копии правила «булево из окружения» — сравнение со строкой
  // «true»: канон («1/true/yes/on» — да) такой проверкой не выражается, то
  // есть такая копия разошлась бы с ним по умолчанию (промт КАРМАНА #1218).
  //
  // ⚠️ `STANDALONE_BUILD === '1'` в `next.config.js` — НЕ копия этого правила:
  // это флаг СБОРКИ, который ставит деплой-воркфлоу (deploy-prod.yml) и который
  // включает standalone-сборку (она мутирует node_modules) — трогать его без
  // слов владельца нельзя.
  it('в проекте нет копий правила «булево из окружения»', () => {
    const offenders = collectSources(srcDir).filter((file) =>
      codeOf(readFileSync(file, 'utf8')).includes("=== 'true'"),
    )
    expect(offenders.map(relative)).toEqual([])
  })
})

describe('envValueOr / envSecretOr — значение или запасное', () => {
  it('envValueOr: значение обрезается по краям', () => {
    expect(envValueOr(' https://portal.example ', '')).toBe('https://portal.example')
  })

  it('envValueOr: пробельное значение — «не задано», берётся запасное', () => {
    expect(envValueOr('   ', 'https://fallback.example')).toBe('https://fallback.example')
    expect(envValueOr(undefined, 'https://fallback.example')).toBe('https://fallback.example')
  })

  it('envSecretOr: значение НЕ обрезается (подпись должна совпасть байт в байт)', () => {
    expect(envSecretOr(' secret ')).toBe(' secret ')
  })

  it('envSecretOr: пробельное значение — «не задано» (пустая строка)', () => {
    expect(envSecretOr('   ')).toBe('')
    expect(envSecretOr(undefined)).toBe('')
  })
})

describe('следствия правила на живых местах', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('база редиректов: пробельный адрес сайта — «не задан», берётся origin запроса', () => {
    // Причина (промт КАРМАНА #1198). Прежде стояло
    // `process.env.NEXT_PUBLIC_SERVER_URL || requestOrigin`, то есть пробельный
    // адрес считался заданным: база редиректов становилась одними пробелами, и
    // `new URL(path, '   ')` бросал — то есть ОТКАЗ ВХОДА (неверный пароль,
    // лимит) уходил в 500 вместо редиректа на страницу входа.
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', '   ')
    expect(siteBaseUrl('https://portal.example')).toBe('https://portal.example')
  })

  it('база редиректов: заданный адрес — как есть', () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://вмалмыже.рф')
    expect(siteBaseUrl('https://portal.example')).toBe('https://вмалмыже.рф')
  })

  it('клиент ЕСА: пробельный client_id — «не задан», берётся значение по умолчанию', () => {
    // Прежде стояло `process.env.ESA_CLIENT_ID || DEFAULT`, то есть пробельный
    // client_id считался заданным: портал отдавал ЕСА client_id из пробелов, а
    // ЕСА отвечал «unknown client_id» — то есть вход был сломан.
    vi.stubEnv('ESA_CLIENT_SECRET_PORTAL', 'client-secret')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    vi.stubEnv('ESA_CLIENT_ID', '   ')
    const cfg = getEsaConfig()
    expect(cfg).not.toBeNull()
    expect(cfg?.clientId).toBe('portal')
  })

  it('клиент ЕСА: пробельный issuer — «не задан», берётся значение по умолчанию', () => {
    // Прежде пробельный ESA_ISSUER_URL давал разбор пустого адреса — и вход
    // ВЫКЛЮЧАЛСЯ молча («ЕСА не настроена»), вместо того чтобы взять дефолт.
    vi.stubEnv('ESA_CLIENT_SECRET_PORTAL', 'client-secret')
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    vi.stubEnv('ESA_ISSUER_URL', '   ')
    const cfg = getEsaConfig()
    expect(cfg).not.toBeNull()
    expect(cfg?.issuer).toBe(ESA_ISSUER_DEFAULT)
  })
})
