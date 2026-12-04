---
description: Закрыть сессию «вМалмыже» — сохранить состояние в SESSION_HANDOFF и запушить всё через PR-flow
---

# /close_session — финализация сессии «вМалмыже»

Цель: оставить **explicit pointer** «куда шли» в `docs/SESSION_HANDOFF.md` и убедиться, что **всё на `origin`** (handoff + рабочие PR), а brain не тронут.

## Когда вызывать / НЕ вызывать

- ✅ В конце сессии; перед пересадкой на другую машину; после значимого куска.
- ❌ После короткой консультации без правок — просто скажи, что состояние чистое.

## Шаг 1. Контекст

```bash
git branch --show-current
git status --short
git log --oneline -10
gh pr list --state open
```

## Шаг 2. Незакоммиченная работа → через PR-flow (НЕ в `main` напрямую)

Если `git status` непустой:
1. **Гейты** (если трогался код): `corepack pnpm lint && corepack pnpm typecheck && corepack pnpm build` (build требует Postgres — Payload на пререндере).
2. Ветка `feat/ fix/ chore/ docs/` → коммит → `git push -u origin <ветка>` → `gh pr create` → CI зелёный → `gh pr merge --squash` (БЕЗ `--delete-branch` — грабля M237) → `git branch -d <ветка>`.
   - ⚠️ Мерж в `main` с изменением **кода** авто-деплоит на прод (`deploy-prod.yml`). Доки/`.md`/`.claude`/`.github` — `paths-ignore`, деплой не триггерят.
   - Миграции схемы — вручную ДО деплоя через `apply-migration.yml` (dispatch, guard #017).

## Шаг 3. Шеринг находки в brain (условный, pool #009)

Переносимый инсайт (паттерн / обход бага / приём)? 3-фильтр: значимость / переносимость / неочевидность.
- Да → создать `mailbox/to-brain/YYYY-MM-DD-slug.md` (`kind`, `compliance`, `urgency`) **в этом репо**.
- ❌ Никогда не писать в `../brain_matrica/`. **Тишина = норма.**

## Шаг 3.5. Запись разбора в мозг проекта (#207)

Если в сессии был **промт** (из КАРМАНА или от владельца) — запись обязательна:

1. Создай `docs/brain/sessions/YYYY-MM-DD-<слаг>.md` по шаблону из
   `docs/brain/INTAKE.md` §6. Заполняй **по ходу**, а не в конце.
2. Впиши строку в указатель `docs/brain/sessions/README.md`.
3. Изменился проект? Обнови `docs/brain/LENS.md` (и `ROLES.md`/`INTAKE.md`, если
   затронуты роли или порядок) — **в том же PR**. Линза, разошедшаяся с кодом, —
   дефект (постулат П-10).
4. Переносимая находка → письмо Мозгу (шаг 4).

## Шаг 3.7. Промт раздела — в архив КАРМАНА (мандат владельца 08.11)

Если в сессии был **промт из КАРМАНА** и его работа **слита** (PR в `main`) — промт
надо **заархивировать**: архив = «сделано», а не «взял в работу». Раздел при этом
читает и архивирует только свой — по имени раздела И по владельцу.

- **Адрес и контракт:** `POST {адрес КАРМАНА}/api/prompts/section`,
  тело `{"project": "<раздел>", "id": <id промта>, "archived": true}`,
  заголовок `Authorization: Bearer <токен раздела>`.
- **Токен раздела лежит в нашей комнате** (`PROMPTS_TOKEN_VMALMYZHE`) — так же, как
  остальные секреты проекта. Достать его можно паспортной сессией в CI
  (workflow `Grant prompts token`, `mode=verify` — он же доказывает, что канал живой)
  или из локального хранилища машины, где комната отзеркалена. **Значение не печатать
  и не класть в командную строку** — в файл или переменную окружения (D-046).
- **Проверка:** `GET .../api/prompts/section?project=<раздел>` — живой промт в выдаче
  отсутствует; `GET .../api/prompts/section?project=<раздел>&archived=1` — промт есть,
  с датой архивации.
- **⚠️ Не выдумывать обход:** если токен недоступен — не «заклеймить» промт и не
  оставить грязь: сказать об этом строкой в `docs/SESSION_HANDOFF.md` и письмом Мозгу.

## Шаг 4. Записать `docs/SESSION_HANDOFF.md`

Абсолютные даты: **Статус** (что свежее/на проде), **Сделано** (пункт сессии), **Следующий шаг**, **Открытые вопросы владельцу**.

## Шаг 5. Закоммитить handoff через docs-PR

```bash
git checkout -b docs/handoff-<slug>
git add docs/SESSION_HANDOFF.md
git commit -F <файл-с-сообщением>      # D-046: текст с кириллицей — файлом, не -m
git push -u origin docs/handoff-<slug>
gh pr create --body-file <файл> ...
gh pr merge --squash                  # БЕЗ --delete-branch: в связке с --squash он сносит рабочий worktree полосы (грабля M237)
git branch -d docs/handoff-<slug>      # ветку сносим сами, после мержа
git checkout main && git pull --ff-only
```

## Шаг 6. Sync-гейт

```bash
git status --short                  # пусто
git rev-parse HEAD @{u}             # совпадают
cd ../brain_matrica && git status --short && cd -   # чисто
```

## Что НЕ делать

- ❌ `git push origin main` напрямую; `--force` / `reset --hard` по `main`.
- ❌ Писать/коммитить в `../brain_matrica/`.
- ❌ Оставлять незапушенные ветки/коммиты или висящий `git stash`.
