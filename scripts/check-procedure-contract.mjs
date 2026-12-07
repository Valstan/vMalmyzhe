#!/usr/bin/env node
/**
 * Контракт закрывающей процедуры: шаг «промт раздела → в архив» должен быть
 * ИСПОЛНИМ, а не только описан.
 *
 * Почему проверка есть (промт КАРМАНА #1404). Дыру «промт в КАРМАНе не
 * заархивирован» 04.12 закрыли словами: шаг добавили в
 * `.claude/commands/close_session.md` (что и как делать), а исполнять его было
 * нечем — единственный режим workflow умел ТОЛЬКО читать раздел. Итог: дыра
 * не закрылась, и следующие нитки подряд писали в handoff одно и то же
 * «промт не заархивирован» — а гейт на это не смотрел. То есть
 * «шаг описан» ≠ «шаг исполним».
 *
 * Что проверяем (механизм, а не название):
 *   1. процедура называет исполняемую команду архивации;
 *   2. workflow объявляет этот режим и нужный вход;
 *   3. скрипт этот режим реализует: POST с archived=true и read-back
 *      (живой список и архивный).
 *
 * Расхождение любого пункта — красный прогон (exit 1).
 *
 * Запуск: node scripts/check-procedure-contract.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Текст файла репозитория; отсутствующий файл — пустая строка (проверка упадёт). */
const read = (rel) => {
  try {
    return readFileSync(join(repoRoot, rel), 'utf8')
  } catch {
    return ''
  }
}

const procedure = read('.claude/commands/close_session.md')
const workflow = read('.github/workflows/grant-prompts-token.yml')
const script = read('.github/scripts/vault-prompts-section.sh')

const checks = [
  {
    what: 'процедура называет исполняемую команду архивации (режим и вход)',
    ok: procedure.includes('mode=archive') && procedure.includes('prompt_id'),
  },
  {
    what: 'workflow объявляет режим archive и вход prompt_id',
    ok:
      workflow.includes('archive') &&
      workflow.includes('prompt_id') &&
      workflow.includes('PROMPT_ID'),
  },
  {
    what: 'workflow вызывает скрипт шага раздела промтов',
    ok: workflow.includes('vault-prompts-section.sh'),
  },
  {
    what: 'скрипт реализует архивацию (POST с archived=true)',
    ok: script.includes('archived:true') && script.includes('request = "POST"'),
  },
  {
    what: 'скрипт делает read-back (живой список и архивный)',
    ok: script.includes('&archived=1') && script.includes('archived=1'),
  },
]

let failed = 0
for (const check of checks) {
  if (check.ok) {
    console.log(`OK: ${check.what}`)
  } else {
    failed += 1
    console.log(`FAIL: ${check.what}`)
  }
}

if (failed > 0) {
  console.log(`\nконтракт закрывающей процедуры нарушен: ${failed} из ${checks.length}`)
  process.exit(1)
}

console.log(`\nконтракт закрывающей процедуры держится: ${checks.length} из ${checks.length}`)
