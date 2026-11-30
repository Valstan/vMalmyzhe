# Линза проекта «вМалмыже»

> Живая карта: **что за проект, из каких модулей он состоит, как они связаны,
> где живёт опыт и как устроен приём нового задания**. Заведена 30.11.2026
> (промт КАРМАНА #207).
>
> **Правило жизни линзы:** изменился проект — изменилась карта. Правка линзы идёт
> **тем же PR**, что меняет проект (постулат П-10, закреплено в `AGENTS.md`).

---

## 1. Что за проект

**вмалмыже.рф** — районный/городской портал Малмыжского кластера (вместе с ДК
Малмыж и Калинино ЦКС). Это контентный портал: жители читают новости и
объявления по рубрикам, редактор наполняет его через админку, внешние сервисы
экосистемы (Тренер, Сабантуй, Казанская, ПОЗВОНИ, КАРМАН) входят на него через
**единый вход ЕСА**. Проект живой: на проде сотни новостей, публикация идёт
через шлюз ВК.

**Для чего линза:** новый агент или человек должен понять, «где что лежит и с
чем связано», не перечитывая код. Ниже — карта ровно в этом смысле.

## 2. Стек

| Слой | Технология | Версия | Где |
|---|---|---|---|
| Фронт | Next.js (App Router) | 16.4.3 | `web/` |
| CMS | Payload CMS (`@payloadcms/next`) | 3.90.1 | `web/src/` |
| БД | PostgreSQL (`@payloadcms/db-postgres`) | 17.5 локально | `web/src/payload.config.ts` |
| Язык | TypeScript | 5.7.3 | `web/` |
| Менеджер пакетов | pnpm (corepack) | 10.15.0 | `web/package.json` |
| UI-библиотека | React / ReactDOM | 19.2.1 | `web/` |
| Тесты (веб) | vitest | 3.2.7 | `web/src/**/*.test.ts` |
| Линт | ESLint + `eslint-config-next` | 9.16 | `web/eslint.config.mjs` |
| Мёртвый код | knip | 6.16 | `web/knip.json` |
| Вход экосистемы | FastAPI + SQLAlchemy (async) + Jinja-шаблоны | Python 3.12 | `esa/` |
| Тесты (ЕСА) | pytest | — | `esa/tests/` |
| Деплой | GitHub Actions → сборка standalone → systemd + nginx | — | `.github/workflows/`, `deploy/` |

Интерфейс и контент — **только русский**. Декоративная тема не переносилась из
донора; дизайн-токены заданы в `design/inbox/2026-07-30/design-tokens.md`
(«тёплый городской вестник»).

## 3. Модули

| Модуль | Путь | Что делает | Граница |
|---|---|---|---|
| **Портал** | `web/` | Next + Payload: фронт, админка, REST/GraphQL API, ingest | Фронт и админка — один процесс |
| Коллекции | `web/src/collections/` | `Users`, `Media`, `Pages`, `Posts`, `Sections`, `Banners` | Схема контента |
| Глобалы | `web/src/globals/` | `HomeContent`, `SiteHeader`, `SiteFooter` | Тексты главной, шапка, подвал |
| Общие библиотеки | `web/src/lib/` | `auth/{esa,esaInternal,nextPath,oidc,session,errors}`, `ingest`, `metrika`, `faq`, `jsonLd`, `lexicalText`, `RichText`, `format`, `safeRevalidate`, `withRetry`, `secretsVault`, `site`, `portal`, `securityHeaders.mjs` | Общий стек веба |
| Хуки | `web/src/hooks/` | `revalidateSiteContent`, `revalidatePost`, `revalidatePageDoc`, `revalidatePortal`, `populatePublishedAt` | ISR-ревалидация и даты |
| API-маршруты | `web/src/app/api/` | вход (`start`, `callback`, `logout`, `me`, `password`, `vk-return`), `ingest/posts`, `banners/[id]/click` | Наш API (не Payload) |
| Миграции | `web/src/migrations/` | Снапшоты схемы Payload (`*.ts` + `.sql`) | Схема БД на проде |
| **ЕСА** | `esa/` | OIDC-провайдер экосистемы: страница входа, каталог сервисов, внутренний API для портала | Отдельный сервис, свой стек |
| Деплой-обвязка | `deploy/` | systemd-юниты (`vmalmyzhe.service`, `esa.service`), nginx-конфиги (`esa.conf`, `esa-tls.conf`, `setka_maps.conf`), хук certbot | Прод-машина |
| CI/CD | `.github/workflows/` | `ci.yml` (гейты), `deploy-prod.yml`, `deploy-esa.yml`, `apply-migration.yml`, `audit-deps.yml`, `probe-prod.yml`, `vault-*` (зеркало/паспорт/обмен токена), `grant-*` | GitHub Actions |
| Скрипты воркфлоу | `.github/scripts/` | `vault-mirror.sh`, `vault-grant.sh`, `vault-prompts-section.sh`, `vault-token-swap.sh` | Работа с комнатой КАРМАНА |
| Импорт из ВК | `scripts/` | `vk-fetch.mjs` (выгрузка), `vk-import.mjs` (заливка), `selection*.json` (отбор) | Ручной отбор редактором |
| Дизайн | `design/` | бриф 30.07, токены, мудборд, скриншоты «до/после» | Референс, не источник правды |
| Документация | `docs/` | `SESSION_HANDOFF.md` (состояние), `PUBLISHING.md` (runbook публикации), `ESA_MOVE.md` (порядок выкатки ЕСА), `brain/` (эта система) | — |
| Почта Мозгу | `mailbox/to-brain/` | письма экосистеме: переносимые находки, отчёты, вопросы | Односторонняя: мы пишем |
| Связь с владельцем | `hotline/outbox/*.jsonl` | лента исходящих сообщений агенту в телефоне владельца | Формат — JSONL, по строке на сообщение |
| Памятки агента | `.claude/commands/` | `start.md`, `close_session.md` — исполняемые шаги сессии | Общие для любых инструментов |

## 4. Связи

### 4.1. Кто вызывает кого

```
посетитель ──► edge (TLS) ──► nginx ──► Next/Payload ──► PostgreSQL «vmalmyzhe»
                                        │
                                        ├── /api/auth/* ──► OIDC-клиент ЕСА
                                        └── /internal/* ──► ЕСА (loopback + общий токен)

посетитель ──► вход.вмалмыже.рф ──► nginx ──► ЕСА (FastAPI) ──► PostgreSQL «esa»
внешние сервисы экосистемы (Тренер, Сабантуй, Казанская, ПОЗВОНИ, КАРМАН) ──► ЕСА (OIDC)

Сарафан-шлюз (ВК) ──► POST /api/ingest/posts ──► Payload ──► хук populatePublishedAt
                                                    └──► хуки ревалидации ──► ISR-кеш

редактор ──► /admin (Payload Admin) ──► PostgreSQL
владелец ──► лента hotline (телефон) ──► агент ──► PR/письмо Мозгу
КАРМАН ──► GET /api/prompts/section?project=vMalmyzhe ──► промты раздела
Мозг (brain_matrica) ──► ../brain_matrica/mailboxes/vMalmyzhe/from-brain/ (только чтение)
мы ──► mailbox/to-brain/*.md (письма Мозгу)
```

### 4.2. Ключевые связи подробнее

- **Портал ↔ ЕСА.** Портал сам инициирует OIDC (Authorization Code + PKCE S256,
  `state`+`nonce`), получает код, обменивает на токены, проверяет `id_token` по
  JWKS (RS256) и ставит собственную сессионную cookie. Каталог сервисов портал
  читает через **внутренний API ЕСА**: только loopback **и** общий токен, nginx
  наружу не выпускает (`/internal/*` снаружи → 404). Обе половины переехали в
  этот репозиторий 27.11.2026 (`docs/ESA_MOVE.md`).
- **Контент → сайт.** ВК (через шлюз Сарафана) → `scripts/vk-fetch.mjs` →
  ручной отбор редактором → `scripts/vk-import.mjs` → `POST /api/ingest/posts`.
  Ключ доставки доказывает «я шлюз», отдельный ключ публикации даёт право
  публиковать; без него ingest сохраняет **черновиком** (штатная деградация).
- **Правка в админке → сайт.** Хуки `revalidate*` сбрасывают ISR-кеш;
  `populatePublishedAt` проставляет дату публикации, если её не задал импортёр.
- **Секреты.** Ключи комнаты КАРМАНА и прод-секреты живут **вне репозитория**
  (prod-env на машине, `web/.env` локально). Зеркало и выдача идут по паспорту
  (ADR-0012): сессией по OIDC из раннера, а не комнатным токеном с бокса.

### 4.3. Точки входа кода (для разведчика)

| Что искать | Где начинать |
|---|---|
| Роут страницы | `web/src/app/(frontend)/**/page.tsx` |
| Лента новостей | `web/src/app/(frontend)/news/` (`page.tsx`, `page/[n]`, `section/[slug]`, `[slug]`) |
| Статические страницы | `web/src/app/(frontend)/pages/[slug]/page.tsx` |
| Поиск | `web/src/app/(frontend)/search/page.tsx` |
| Вход на портале | `web/src/app/(frontend)/login/page.tsx` + `web/src/app/api/auth/*` |
| Гард возврата (open-redirect) | `web/src/lib/auth/nextPath.ts` — **одно правило на все входы** (OIDC, пароль, ВК) |
| Каталог сервисов | `web/src/app/(frontend)/services/page.tsx` |
| Админка | `web/src/app/(payload)/admin/**` |
| Схема контента | `web/src/payload.config.ts` → `collections/`, `globals/` |
| Приём контента | `web/src/app/api/ingest/posts/route.ts` + `web/src/lib/ingest.ts` |
| OIDC-логика портала | `web/src/lib/auth/{esa,esaInternal,oidc,session}.ts` |
| Схемы ОIDC ЕСА | `esa/app/oidc/service.py`, `esa/app/routes/oidc.py` |
| Внутренний API ЕСА | `esa/app/routes/internal.py` |
| Страницы ЕСА | `esa/app/routes/pages.py` + `esa/app/templates/` |
| Безопасность/заголовки | `web/src/lib/securityHeaders.mjs` + `web/next.config.js` |
| Редиректы легаси-URL | `web/src/middleware.ts` |

## 5. Приём и разбор нового задания

Маршрут, роли и артефакты — в [`INTAKE.md`](INTAKE.md); реестр ролей — в
[`ROLES.md`](ROLES.md). Здесь только место в общей карте:

1. Промт приходит из канала КАРМАНА (`/api/prompts/section?project=vMalmyzhe`)
   или от владельца.
2. **Координатор** принимает промт, читает конституцию (`AGENTS.md`) и
   постулаты, разбирает задание, определяет характер (мелкое / крупное /
   спорное) и маршрут.
3. Простая задача → **программист** (плюс критик/тестер, если правка кода или
   видно поведение). Сложная → **совет** → программист → критик → тестер.
4. Результат — ветка + PR + проверки; **решение за человеком** (постулат П-7).
5. Разбор пишется в `docs/brain/sessions/` — туда же, где проект уже хранит
   знания (постулат П-14).

## 6. Где проект хранит знание

| Хранилище | Что в нём | Кто пишет |
|---|---|---|
| `AGENTS.md` | Конституция: правила, границы, гейты | владелец (правила), координатор (постулаты-ссылки) |
| `docs/brain/` | Мозг: постулаты, линза, приём, реестр, журнал разборов | координатор |
| `docs/brain/sessions/*.md` | Разборы промтов: кого звали, что решили, что сделали | координатор |
| `docs/SESSION_HANDOFF.md` | Состояние проекта сейчас, следующий шаг, вопросы владельцу | сессия (`close_session`) |
| `docs/PUBLISHING.md`, `docs/ESA_MOVE.md` | Рабочие инструкции (runbook'и) | тот, кто отработал |
| `mailbox/to-brain/*.md` | Переносимые находки экосистеме | любой, кто нашёл переносимое |
| `.claude/commands/*.md` | Исполняемые памятки (старт/закрытие сессии) | сессия |
| `hotline/outbox/*.jsonl` | Лента сообщений владельцу | сессия |
| `git log` / PR | История решений | git |
| `../brain_matrica/` | Долговременная память экосистемы | **только Мозг**; мы читаем |

## 7. Что в линзе не хранится

Секреты, IP и хосты боксов, имена машин, пути на сервере, SSH-алиасы, прод-порты
в описании прода — репозиторий публичный (D-038, постулат П-5). Человекочитаемые
реквизиты живут в `docs/INFRA.local.md` (не отслеживается). Текст линзы ссылается
на файлы и модули, а не на машины.

## 8. Чек-лист обновления линзы

Задача изменила проект? Отметить нужное и править **в том же PR**:

- [ ] Новый/переименованный модуль → §3 (модули) и §4.1 (связи)
- [ ] Новый маршрут, API или вебхук → §4.3 (точки входа)
- [ ] Новая связь между модулями → §4.1/§4.2
- [ ] Новый внешний поток (шлюз, партнёр) → §4.1
- [ ] Новое место хранения знаний → §6
- [ ] Новый стек, версия, зависимость → §2
- [ ] Изменились роли/границы/порядок приёма → `ROLES.md`, `INTAKE.md` (постулат П-22)
- [ ] Разбор показал, что линза врёт → §3–§4 + запись в `sessions/`
