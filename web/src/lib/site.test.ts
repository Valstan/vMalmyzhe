import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { configuredServerUrl, siteBaseUrl } from './site'

// Базовый URL портала — ОДНО правило на проект (промт КАРМАНА #725).
//
// Причина: правило «какой адрес у сайта» было написано в ПЯТИ местах:
//
//   * lib/site.ts::SITE_URL — канонический адрес (sitemap, robots, RSS,
//     llms.txt, метаданные, JSON-LD);
//   * lib/auth/esa.ts — из него строится redirect_uri клиента ЕСА;
//   * api/auth/_shared.ts — база редиректов в маршрутах входа;
//   * api/auth/password/route.ts — то же самое, копией;
//   * api/auth/vk-return/route.ts — то же самое, копией.
//
// Три последних — копия копии: правка в одной не доезжала в остальные. И
// фолбэки у копий РАЗНЫЕ: у маршрутов входа — origin текущего запроса, у
// redirect_uri клиента ЕСА — «адреса нет, значит входа нет», у SITE_URL —
// боевой punycode-домен. То есть одно и то же развёртывание по разным
// копиям правила выглядит по-разному.
//
// Теперь правило живёт в этом модуле, а маршруты берут базу отсюда.

describe('правило базового URL — одно место (lib/site.ts)', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('задан NEXT_PUBLIC_SERVER_URL — берётся он', () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    expect(siteBaseUrl('https://other.example')).toBe('https://portal.example')
  })

  it('не задан — берётся origin текущего запроса (локальная разработка)', () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', undefined)
    expect(siteBaseUrl('https://other.example')).toBe('https://other.example')
  })

  it('канонический адрес для redirect_uri клиента ЕСА — без фолбэка', () => {
    // Пусто = «адреса нет» → «входа нет» (штатная деградация клиента ЕСА),
    // а не молчаливый адрес чужого дома.
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', undefined)
    expect(configuredServerUrl()).toBe('')

    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    expect(configuredServerUrl()).toBe('https://portal.example')
  })

  it('адрес, который не разбирается, — «не задан» (а не 500 на каждой странице)', () => {
    // Причина (промт КАРМАНА #1218). Значение бралось как есть, и опечатка в
    // prod-env («вмалмыже.рф» без схемы) доезжала до `new URL(SITE_URL)` в
    // `app/(frontend)/layout.tsx` — который БРОСАЕТ, то есть 500 на КАЖДОЙ
    // странице сайта (metadataBase). Теперь такое значение — «не задан».
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'вмалмыже.рф')
    expect(configuredServerUrl()).toBe('')
    expect(siteBaseUrl('https://other.example')).toBe('https://other.example')
  })

  it('адрес с query — тоже «не задан» (это не адрес страницы)', () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example/?x=1')
    expect(configuredServerUrl()).toBe('')
  })

  it('заданный адрес возвращается как есть (вид канонических адресов не меняем)', () => {
    // Значение НЕ канонизируется: punycode, снятие хвостового слэша и прочее —
    // дело вызывающего. Здесь меняется только «не задано» вместо мусора.
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://вмалмыже.рф/')
    expect(configuredServerUrl()).toBe('https://вмалмыже.рф/')
  })
})

// Копия правила не должна вернуться: пока каждая копия читала env сама по
// себе, правка в одной не доезжала в остальные — ровно тот расход, о котором
// предупреждает докстрока lib/site.ts.
describe('копий правила в других местах нет', () => {
  const files = [
    join('src', 'app', 'api', 'auth', '_shared.ts'),
    join('src', 'app', 'api', 'auth', 'password', 'route.ts'),
    join('src', 'app', 'api', 'auth', 'vk-return', 'route.ts'),
    join('src', 'lib', 'auth', 'esa.ts'),
  ]

  it('маршруты входа берут базу из lib/site, а не читают env сами', () => {
    for (const file of files) {
      const source = readFileSync(file, 'utf8')
      expect(source.includes('process.env.NEXT_PUBLIC_SERVER_URL'), file).toBe(false)
    }
  })
})
