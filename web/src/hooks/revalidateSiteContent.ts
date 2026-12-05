import type { GlobalAfterChangeHook } from 'payload'

import { revalidatePaths } from './revalidatePaths'

// On-demand ISR для глобалов контента сайта.
// home → главная.
//
// Сброс и строка журнала — общим правилом (`hooks/revalidatePaths.ts`): прежде
// и то и другое было написано здесь копией, а строка успеха писалась ДО сброса
// (промт КАРМАНА #1282).
export const revalidateHome: GlobalAfterChangeHook = ({ doc, req: { payload, context } }) => {
  if (!context.disableRevalidate) {
    revalidatePaths(payload, 'home', ['/'], 'page')
  }
  return doc
}

// header/footer рендерятся в корневом layout на КАЖДОЙ странице →
// инвалидируем весь поддеревом как layout.
export const revalidateChrome: GlobalAfterChangeHook = ({ doc, req: { payload, context } }) => {
  if (!context.disableRevalidate) {
    revalidatePaths(payload, 'header/footer', ['/'], 'layout')
  }
  return doc
}
