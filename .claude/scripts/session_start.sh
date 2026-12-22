#!/usr/bin/env bash
# SessionStart hook (D-066, pool #268): печатает состояние git и handoff при открытии
# сессии, чтобы агент стартовал в контексте без ритуала чтения. Только чтение, без сети:
# синхронизацию с origin делает /start шаг 1, хук её не подменяет.
# Вызов: хук .claude/settings.json (hooks.SessionStart) в своей shell-форме —
# Git Bash на Windows, sh на macOS/Linux — делает `. "${CLAUDE_PROJECT_DIR}/.claude/scripts/session_start.sh"`.
# Голого `bash` не зовём: на Windows машине владельца он резолвится в лаунчер WSL
# (C:\Windows\System32\bash.exe) и открывает окно консоли. Вручную: sh .claude/scripts/session_start.sh
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0

echo "=== vMalmyzhe · SessionStart · $(date +%F) ==="
git status -sb 2>/dev/null | head -5
git log --oneline -3 2>/dev/null
echo
echo "--- docs/SESSION_HANDOFF.md (как лежит на диске, до pull) ---"
cat docs/SESSION_HANDOFF.md 2>/dev/null || echo "(handoff не найден)"
echo
echo "--- Дальше: /start (sync + почта от brain). Канон: AGENTS.md ---"
exit 0
