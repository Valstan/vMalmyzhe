import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { isEnvValueSet } from './envValue'

// Правило «значение переменной окружения задано?» — ОДНО место на портал
// (промт КАРМАНА #1115).
//
// Причина. Правило было написано в проекте в нескольких местах и по-разному:
// в `lib/secretsVault.ts` — «непустая, не пробельная строка» (канон), а в
// `lib/auth/esa.ts::getEsaConfig` и в трёх маршрутах входа — «значение есть»
// (`!value`). На ПРОБЕЛЬНОМ значении (переменная объявлена, а значения нет —
// обычное дело в prod-env) копии расходились с каноном: секрет клиента ЕСА
// считался заданным (вход выглядел настроенным, а обмен кода отказывал), а
// секрет подписи сессии портала брался как есть — сессия жителя подписывалась
// пробелами.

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

// Сканер копий: правило написано один раз. Признак копии — сама проверка
// «значение не пробельное» (`trim() !== ''`): то есть правило не должно
// появляться в коде вторым местом. Свое место — `lib/envValue.ts`.
const srcDir = fileURLToPath(new URL('..', import.meta.url))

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

describe('правило «значение задано» — одно место', () => {
  it('в проекте написано ровно один раз', () => {
    const offenders = collectSources(srcDir).filter((file) =>
      readFileSync(file, 'utf8').includes("trim() !== ''"),
    )
    expect(offenders.map(relative)).toEqual(['lib/envValue.ts'])
  })
})
