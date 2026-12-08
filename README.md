# vMalmyzhe

**вМалмыже.РФ** — районный портал Малмыжского кластера: лента новостей и
объявлений по рубрикам, редакторская админка, вход экосистемы (ЕСА) и каталог
сервисов. Наполнен живым контентом, публикация идёт через шлюз ВК.

**Стек:** Next.js 16.4.3 + Payload CMS 3.90.1 + PostgreSQL · TypeScript 5.7.3 ·
pnpm 10 (corepack) · Python 3.12 + FastAPI (сервис ЕСА). Язык интерфейса и
контента — только русский (RU).

> **Карта проекта — в [`docs/brain/LENS.md`](docs/brain/LENS.md):** модули, связи,
> потоки, точки входа. Здесь — короткий вход и быстрый старт; правила проекта —
> в [`AGENTS.md`](AGENTS.md), порядок работы с заданиями — в
> [`docs/brain/INTAKE.md`](docs/brain/INTAKE.md).

## Что внутри

**Портал** (`web/`): Next + Payload. Коллекции `Users`, `Media`, `Pages`, `Posts`,
`Sections`, `Banners`; глобалы `SiteHeader`, `SiteFooter`, `HomeContent`. Фронт:
главная, `pages/[slug]`, лента новостей `news` (+ постранично, по рубрикам, по
слагу), поиск, `login`, `services`, `sitemap`, `rss.xml`, `llms.txt`.

**ЕСА** (`esa/`): единый вход экосистемы — OIDC-провайдер, страница входа,
каталог сервисов, внутренний API для портала.

Стиль — «тёплый городской вестник» (токены: `design/inbox/2026-07-30/`).

## Быстрый старт (локально)

```bash
corepack prepare pnpm@10.15.0 --activate
corepack pnpm -C web install
cp web/.env.example web/.env        # подставить DATABASE_URI (БД vmalmyzhe) и PAYLOAD_SECRET
corepack pnpm -C web generate:importmap
corepack pnpm -C web generate:types
corepack pnpm -C web dev            # http://localhost:3004  ·  админка /admin
```

## Структура

| Путь | Что |
|---|---|
| [`web/`](web/) | Next + Payload приложение (коллекции, фронт, админка, ingest) |
| [`esa/`](esa/) | ЕСА — единый вход экосистемы (FastAPI, OIDC, каталог сервисов) |
| [`deploy/`](deploy/) | systemd-юниты и nginx-конфиги прод-сервера |
| [`scripts/`](scripts/) | выгрузка и импорт новостей из ВК |
| [`design/`](design/) | бриф, дизайн-токены, скриншоты |
| [`docs/`](docs/) | `SESSION_HANDOFF.md` (стикер: состояние сейчас), `archive/` (хроника сессий), `PUBLISHING.md`, `ESA_MOVE.md`, [`brain/`](docs/brain/) (система мозга проекта) |
| [`mailbox/to-brain/`](mailbox/to-brain/) | письма Мозгу (переносимые находки) |
| [`.github/workflows/`](.github/workflows/) | CI: гейты, `deploy-prod.yml`, `deploy-esa.yml`, `apply-migration.yml` |

## Деплой (кратко)

Сборка едет в CI (GitHub Actions), на сервер по SSH кладётся standalone-артефакт,
рестартится systemd-юнит `vmalmyzhe.service`. Подробности — в `.github/workflows/deploy-prod.yml`.
Секреты/переменные репозитория и подготовку бокса делает оркестратор (brain).
