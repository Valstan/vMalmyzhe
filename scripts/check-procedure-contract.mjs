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
  {
    // Порядок в скрипте, а не только наличие: тело архивации собирается
    // `jq --argjson` — а при пустом PROMPT_ID jq падает («invalid JSON text
    // passed to --argjson») и валит ВЕСЬ прогон, включая режим verify, где
    // PROMPT_ID пуст по определению. То есть тело обязано собираться только
    // внутри режима archive и только после проверки PROMPT_ID. Именно так один
    // режим сломал другой: шаг archive отработал, а контрольная проба verify
    // легла (exit 2).
    //
    // Проверяем ВЫЗОВ функции (строка `build_archive_body` без отступа), а не
    // наличие строки `--argjson`: иначе зелёным был бы и сломанный порядок.
    what: 'тело архивации собирается только в режиме archive и после проверки PROMPT_ID',
    ok: (() => {
      const call = script.search(/^build_archive_body$/m)
      if (call < 0) return false
      const body = script.indexOf('--argjson i', script.indexOf('build_archive_body() {'))
      return (
        body > 0 &&
        body < call &&
        call > script.indexOf('if [ "$MODE" != "archive" ]') &&
        call > script.indexOf('PROMPT_ID не задан или не число')
      )
    })(),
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
