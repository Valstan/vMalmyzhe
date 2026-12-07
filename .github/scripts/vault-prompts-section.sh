#!/usr/bin/env bash
# Раздел промтов своей комнаты по паспорту (ADR-0012): ПРОБА и АРХИВ.
#
# Токен раздела лежит в НАШЕЙ комнате; читаем его паспортной сессией (писать
# в комнату ничего не нужно, но сессия — единственный способ уйти от статического
# токена на боксе) и спрашиваем `/api/prompts/section`. Наружу — код ответа,
# счётчики и ИД промтов; ни токен, ни тексты промтов в лог не печатаются.
#
# Режимы (env MODE):
#   verify  (по умолчанию) — прочитать живой и архивный разделы: счётчики и ИД.
#   archive               — заархивировать промт раздела (PROMPT_ID) и подтвердить
#                           read-back: в живом разделе его нет, в архивном — есть.
#
# Вход (окружение): VAULT_BASE, PROJECT (по умолчанию vMalmyzhe), MODE,
# PROMPT_ID, ACTIONS_ID_TOKEN_REQUEST_URL / _TOKEN.

set -euo pipefail

die() { echo "::error::$1" >&2; exit 1; }

[ -n "${VAULT_BASE:-}" ] || die "VAULT_BASE не задан"
PROJECT="${PROJECT:-vMalmyzhe}"
MODE="${MODE:-verify}"
PROMPT_ID="${PROMPT_ID:-}"
[ -n "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ] && [ -n "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] \
  || die "OIDC недоступен (нужен permissions: id-token: write)"

BASE="${VAULT_BASE%/}"
VAULT="$BASE/api/secrets"
TMPD="$(mktemp -d)"; chmod 700 "$TMPD"
SESSION_TOKEN=""

cleanup() {
  if [ -n "$SESSION_TOKEN" ]; then
    curl -sS -X DELETE "$VAULT/session" -H "Authorization: Bearer $SESSION_TOKEN" \
      --max-time 20 -o /dev/null -w 'DELETE /session → %{http_code}\n' 2>/dev/null || true
  fi
  rm -rf "$TMPD"
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT TERM

ASSERTION="$(curl -sf -H "Authorization: Bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
  "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=karman-vault" | jq -r '.value // empty')" \
  || die "удостоверение прогона не выдано"
[ -n "$ASSERTION" ] || die "удостоверение прогона не выдано"
echo "::add-mask::$ASSERTION"

SCODE="$(curl -s -o "$TMPD/session.json" -w '%{http_code}' --max-time 20 -X POST "$VAULT/session" \
  -H "Authorization: Bearer $ASSERTION" || echo 000)"
case "$SCODE" in
  201) ;;
  401) die "vault 401 — удостоверение отклонено (ветка не main / срок / повтор jti)" ;;
  403) die "vault 403 — личности Valstan/vMalmyzhe нет в реестре (ход владельца)" ;;
  *)   die "vault /session → $SCODE" ;;
esac
SESSION_TOKEN="$(jq -r '.token // empty' "$TMPD/session.json")"
rm -f "$TMPD/session.json"
[ -n "$SESSION_TOKEN" ] || die "201, но token пуст"
echo "::add-mask::$SESSION_TOKEN"

KEY=PROMPTS_TOKEN_VMALMYZHE
CODE="$(curl -s -o "$TMPD/secret.json" -w '%{http_code}' --max-time 20 \
  -H "Authorization: Bearer $SESSION_TOKEN" "$VAULT?key=$KEY" || echo 000)"
if [ "$CODE" != "200" ]; then
  die "GET /api/secrets?key=$KEY → $CODE — токена раздела в комнате нет"
fi
VALUE="$(jq -r --arg k "$KEY" '.secrets[$k] // empty' "$TMPD/secret.json" | tr -d '\n')"
rm -f "$TMPD/secret.json"
[ -n "$VALUE" ] || die "комната ответила 200, но значения нет"
echo "::add-mask::$VALUE"
# Значение — в файл, а не в переменную: в argv не попадает.
printf '%s' "$VALUE" > "$TMPD/value"

# Тело запроса собирается ТОЛЬКО в режиме archive и ТОЛЬКО после проверки
# PROMPT_ID. Причина: `jq --argjson` с пустым значением падает («invalid JSON
# text passed to --argjson») и валит весь прогон — включая режим verify, где
# PROMPT_ID пуст по определению. То есть один режим ломал другой: шаг archive
# отрабатывал, а контрольная проба verify легла (exit 2). Проверка порядка
# живёт в scripts/check-procedure-contract.mjs.
build_archive_body() {
  jq -n --arg p "$PROJECT" --argjson i "$PROMPT_ID" \
    '{project:$p,id:$i,archived:true}' > "$TMPD/archive.json"
}

# Значение уходит в curl через конфиг-файл: в argv не попадает.
{
  printf 'header = "Authorization: Bearer '
  cat "$TMPD/value"
  printf '"\n'
  printf 'url = "%s/api/prompts/section?project=%s"\n' "$BASE" "$PROJECT"
  printf 'silent\n'
  printf 'output = "%s"\n' "$TMPD/section.json"
  printf 'write-out = "%%{http_code}"\n'
  printf 'max-time = 20\n'
} > "$TMPD/curlcfg"

RCODE="$(curl -K "$TMPD/curlcfg")"
echo "GET /api/prompts/section?project=$PROJECT -> HTTP $RCODE"
case "$RCODE" in
  200)
    COUNT="$(jq -r '(.prompts // []) | length' "$TMPD/section.json" 2>/dev/null || echo '?')"
    echo "канал живой: раздел читается, живых промтов $COUNT"
    # ИД живых промтов — печатаем: без них «какой промт архивируем» не определить.
    jq -r '(.prompts // [])[] | "  жив: промт #\(.id)"' "$TMPD/section.json" 2>/dev/null || true
    ;;
  503) die "503 — канал не настроен: политика приёма не объявлена или выдача ещё pending" ;;
  403) die "403 — токен не от того раздела" ;;
  404) die "404 — раздела для проекта нет" ;;
  *)   echo "ответ: $(head -c 200 "$TMPD/section.json" 2>/dev/null | tr -d '\n')" ;;
esac

# ── архивный раздел: read-back по «archived=1» ─────────────────────────────
{
  printf 'header = "Authorization: Bearer '
  cat "$TMPD/value"
  printf '"\n'
  printf 'url = "%s/api/prompts/section?project=%s&archived=1"\n' "$BASE" "$PROJECT"
  printf 'silent\n'
  printf 'output = "%s"\n' "$TMPD/archived.json"
  printf 'write-out = "%%{http_code}"\n'
  printf 'max-time = 20\n'
} > "$TMPD/curlcfg-archived"

ARCODE="$(curl -K "$TMPD/curlcfg-archived")"
ACOUNT="$(jq -r '(.prompts // []) | length' "$TMPD/archived.json" 2>/dev/null || echo '?')"
echo "GET /api/prompts/section?project=$PROJECT&archived=1 -> HTTP $ARCODE, архивных промтов $ACOUNT"

if [ "$MODE" != "archive" ]; then
  exit 0
fi

# ── архивация ────────────────────────────────────────────────────────────────
case "$PROMPT_ID" in
  ''|*[!0-9]*) die "PROMPT_ID не задан или не число — архивировать нечего" ;;
esac

# Тело — после проверки PROMPT_ID (см. build_archive_body).
build_archive_body

# Правило «архив = сделано»: до записи проверяем, что промт ЖИВОЙ. Архивировать
# можно только то, что ещё в выдаче; уже архивированное — не трогаем.
IN_LIVE="$(jq -r --argjson i "$PROMPT_ID" '[((.prompts // [])[]) | select((.id|tostring) == ($i|tostring))] | length' \
  "$TMPD/section.json" 2>/dev/null || echo '0')"
if [ "$IN_LIVE" != "1" ]; then
  echo "::error::промт #$PROMPT_ID не найден среди живых — архивировать нечего" >&2
  exit 1
fi

{
  printf 'header = "Authorization: Bearer '
  cat "$TMPD/value"
  printf '"\n'
  printf 'request = "POST"\n'
  printf 'url = "%s/api/prompts/section"\n' "$BASE"
  printf 'header = "Content-Type: application/json"\n'
  printf 'data-binary = "@%s"\n' "$TMPD/archive.json"
  printf 'silent\n'
  printf 'output = "%s"\n' "$TMPD/post.json"
  printf 'write-out = "%%{http_code}"\n'
  printf 'max-time = 20\n'
} > "$TMPD/curlcfg-post"

PCODE="$(curl -K "$TMPD/curlcfg-post")"
echo "POST /api/prompts/section (project=$PROJECT, id=$PROMPT_ID, archived=true) -> HTTP $PCODE"
case "$PCODE" in
  200)
    OK="$(jq -r '.ok // empty' "$TMPD/post.json" 2>/dev/null || echo '')"
    echo "запись принята (ok=${OK:-?})"
    ;;
  403) die "403 — токен не от того раздела" ;;
  404) die "404 — такого промта в разделе нет" ;;
  *)   die "архивация не принята, HTTP $PCODE" ;;
esac

# ── приёмка: read-back, а не «запись принята» ────────────────────────────────
{
  printf 'header = "Authorization: Bearer '
  cat "$TMPD/value"
  printf '"\n'
  printf 'url = "%s/api/prompts/section?project=%s"\n' "$BASE" "$PROJECT"
  printf 'silent\n'
  printf 'output = "%s"\n' "$TMPD/after-live.json"
  printf 'write-out = "%%{http_code}"\n'
  printf 'max-time = 20\n'
} > "$TMPD/curlcfg-after-live"

{
  printf 'header = "Authorization: Bearer '
  cat "$TMPD/value"
  printf '"\n'
  printf 'url = "%s/api/prompts/section?project=%s&archived=1"\n' "$BASE" "$PROJECT"
  printf 'silent\n'
  printf 'output = "%s"\n' "$TMPD/after-archived.json"
  printf 'write-out = "%%{http_code}"\n'
  printf 'max-time = 20\n'
} > "$TMPD/curlcfg-after-archived"

curl -K "$TMPD/curlcfg-after-live" >/dev/null
curl -K "$TMPD/curlcfg-after-archived" >/dev/null

STILL_LIVE="$(jq -r --argjson i "$PROMPT_ID" '[((.prompts // [])[]) | select((.id|tostring) == ($i|tostring))] | length' \
  "$TMPD/after-live.json" 2>/dev/null || echo '?')"
IN_ARCHIVE="$(jq -r --argjson i "$PROMPT_ID" '[((.prompts // [])[]) | select((.id|tostring) == ($i|tostring))] | length' \
  "$TMPD/after-archived.json" 2>/dev/null || echo '?')"
ARCHIVED_AT="$(jq -r --argjson i "$PROMPT_ID" '((.prompts // [])[]) | select((.id|tostring) == ($i|tostring)) | .archivedAt // empty' \
  "$TMPD/after-archived.json" 2>/dev/null || echo '')"

if [ "$STILL_LIVE" != "0" ]; then
  die "read-back: промт #$PROMPT_ID всё ещё в живом разделе — архив не подтверждён"
fi
if [ "$IN_ARCHIVE" != "1" ]; then
  die "read-back: промт #$PROMPT_ID в архиве не найден — архив не подтверждён"
fi
echo "✅ read-back: промт #$PROMPT_ID в живом разделе отсутствует, в архиве лежит (archivedAt=${ARCHIVED_AT:-?})"
