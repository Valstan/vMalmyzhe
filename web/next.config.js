import path from 'path'
import { fileURLToPath } from 'url'

import { withPayload } from '@payloadcms/next/withPayload'

import { buildSecurityHeaders } from './src/lib/securityHeaders.mjs'
import { envValueOr } from './src/lib/envRule.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Адрес сервера — по ОБЩЕМУ правилу портала (`src/lib/envRule.mjs`):
// пустое или ПРОБЕЛЬНОЕ значение — «не задан» (иначе берётся запасное).
//
// Причина (промт КАРМАНА #1218). Прежде здесь стояла копия правила
// (`process.env.X || <запасное>`), а копия считала ПРОБЕЛЬНОЕ значение
// заданным: `new URL('   ')` бросает — то есть опечатка в prod-env роняла
// СБОРКУ с невнятной ошибкой, тогда как рантайм по тому же правилу такой адрес
// считает «не задан». Теперь правило одно (реализация — в plain-ESM-модуле,
// фасад для TypeScript — `src/lib/envValue.ts`).
const NEXT_PUBLIC_SERVER_URL = envValueOr(
  envValueOr(process.env.NEXT_PUBLIC_SERVER_URL, process.env.__NEXT_PRIVATE_ORIGIN),
  'http://localhost:3004',
)

// .js, а не .ts: Next 16 не грузит next.config.ts с импортами (компилятор
// отдаёт CJS `exports` в ESM-скоуп — проверено бисекцией 29.09). Single-source
// с рантаймом сохранён: origin ЕСА и сборка заголовков живут в
// `src/lib/securityHeaders.mjs`, который импортируют и конфиг, и TS-код (G311).
/** @type {import('next').NextConfig} */
const nextConfig = {
  // Позволяет агентам и локальным проверкам запускать изолированную сборку,
  // не мешая уже работающему dev-серверу соседнего проекта.
  //
  // Значение — по общему правилу портала (`src/lib/envValue.mjs`): пробельное
  // значение — «не задан» (иначе каталог сборки был бы пробелами).
  distDir: envValueOr(process.env.NEXT_DIST_DIR, '.next'),
  // Прод-VPS (мало RAM) не тянет `next build` (OOM). Сборка едет в CI
  // (GitHub Actions, ubuntu), на сервер кладём готовый standalone-сервер.
  // tracingRoot = web/ — чтобы server.js лёг в корень .next/standalone.
  //
  // ⚠️ standalone-сборка делает outputFileTracing, который МУТИРУЕТ локальный
  // node_modules. Поэтому standalone включаем ТОЛЬКО по флагу STANDALONE_BUILD=1
  // (его ставит deploy-prod.yml). Локальный `next build` — обычный, node_modules
  // не портит → можно собирать повторно без реинстолла.
  output: process.env.STANDALONE_BUILD === '1' ? 'standalone' : undefined,
  outputFileTracingRoot: __dirname,
  images: {
    remotePatterns: [
      ...[NEXT_PUBLIC_SERVER_URL].map((item) => {
        try {
          const url = new URL(item)
          return {
            hostname: url.hostname,
            protocol: url.protocol.replace(':', ''),
          }
        } catch {
          // Адрес не разбирается — удалённых картинок не будет, но и сборка
          // не упадёт: раньше `new URL` бросал прямо здесь, то есть одна
          // опечатка в prod-env останавливала сборку сайта целиком
          // (промт КАРМАНА #1218).
          console.warn(`[next.config] NEXT_PUBLIC_SERVER_URL не разбирается как адрес: ${item}`)
          return null
        }
      }).filter(Boolean),
    ],
  },
  reactStrictMode: true,
  // «X-Powered-By: Next.js, Payload» наружу не нужен: версия стека — подсказка
  // сканеру, а он и так стучит (журнал 12.09).
  poweredByHeader: false,
  // Заголовки безопасности — на все маршруты, включая /admin и /api.
  // Значение фиксируется на сборке: см. lib/securityHeaders.mjs.
  headers: async () => [{ source: '/(.*)', headers: buildSecurityHeaders() }],
}

export default withPayload(nextConfig, { devBundleServerPackages: false })
