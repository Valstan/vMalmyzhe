#!/usr/bin/env node
/**
 * Гейт «потолок файла памяти» (мандат Мозга от 30.11, brain D-265).
 *
 * Почему проверка есть. Хроника handoff росла нитку за ниткой: 30.11 файл весил
 * 82 КБ, а мандат Мозга от 30.11 требовал держать handoff СТИКЕРОМ (≤16 КБ) —
 * хроника живёт в своём доме. На 08.12 файл весил 493 КБ (в 30 раз выше
 * потолка) — то есть «потолок» был правилом в тексте, а не проверкой, и ни одна
 * нитка его не закрыла: пункт «диета файла памяти» переезжал из нитки в нитку
 * открытым вопросом владельцу. Тот же класс, что у гейта «шаг описан ⇒ шаг
 * исполним» (промт КАРМАНА #1404): описанное правило без проверки не
 * работает.
 *
 * Что проверяем — потолок по файлу:
 *   docs/SESSION_HANDOFF.md      ≤ 16 КБ — стикер нитки (мандат 30.11);
 *   docs/PENDING_FOLLOWUPS.md    ≤ 100 КБ — индекс «что заделано и что отложено»;
 *   docs/GOTCHAS.md              ≤ 100 КБ — индекс граблей;
 *   docs/COMPLETED.md            ≤ 300 КБ — журнал выполненного.
 *
 * Файлы, которых нет, пропускаются (правило «потолок» не заводит их сам):
 * заведём такой файл — проверка начнёт его видеть без правки скрипта.
 *
 * НЕ проверяем: `docs/SESSION_HANDOFF.archive.md` — это хранилище вынесенной
 * хроники (архив старых секций, разрешённая раскладка «индекс в шапке + архив»),
 * а не рабочий стикер; его размер по замыслу большой.
 *
 * Запуск: node scripts/check-memory-ceiling.mjs
 */
import { statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Потолки в байтах. required: файл обязан существовать (стикер — всегда). */
const CEILINGS = [
  {
    file: 'docs/SESSION_HANDOFF.md',
    bytes: 16 * 1024,
    required: true,
    what: 'стикер нитки (мандат Мозга 30.11)',
  },
  {
    file: 'docs/PENDING_FOLLOWUPS.md',
    bytes: 100 * 1024,
    required: false,
    what: 'индекс «что заделано и что отложено»',
  },
  {
    file: 'docs/GOTCHAS.md',
    bytes: 100 * 1024,
    required: false,
    what: 'индекс граблей',
  },
  {
    file: 'docs/COMPLETED.md',
    bytes: 300 * 1024,
    required: false,
    what: 'журнал выполненного',
  },
]

let failed = 0
let checked = 0

for (const rule of CEILINGS) {
  const path = join(repoRoot, rule.file)
  let size
  try {
    size = statSync(path).size
  } catch {
    if (rule.required) {
      failed += 1
      console.log(`FAIL: ${rule.file} — файла нет, а потолок для него обязателен`)
    } else {
      console.log(`SKIP: ${rule.file} — файла нет (потолок ждёт, пока файл появится)`)
    }
    continue
  }

  checked += 1
  const kb = size / 1024
  const limitKb = rule.bytes / 1024
  if (size > rule.bytes) {
    failed += 1
    console.log(
      `FAIL: ${rule.file} — ${kb.toFixed(1)} КБ при потолке ${limitKb} КБ (${rule.what})`,
    )
  } else {
    console.log(`OK: ${rule.file} — ${kb.toFixed(1)} КБ при потолке ${limitKb} КБ (${rule.what})`)
  }
}

if (failed > 0) {
  console.log(`\nпотолок файлов памяти превышен: ${failed} из ${CEILINGS.length}`)
  console.log('Хроника — в свой дом (docs/archive/sessions-*.md), стикер — короткий.')
  process.exit(1)
}

console.log(`\nпотолок файлов памяти держится: ${checked} из ${CEILINGS.length}`)
