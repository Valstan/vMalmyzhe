import type { CollectionAfterChangeHook, CollectionAfterDeleteHook } from 'payload'

import type { Page } from '../payload-types'
import { revalidatePaths, type RevalidateLogger } from './revalidatePaths'

// On-demand ISR для статических страниц (/pages/[slug]). Route-литерал
// '/pages/[slug]' покрывает все страницы независимо от кодировки slug.
//
// Сброс и строка журнала — общим правилом (`hooks/revalidatePaths.ts`): прежде
// и то и другое было написано здесь копией, а строка успеха писалась ДО сброса
// (промт КАРМАНА #1282).
const revalidatePagePaths = (payload: { logger: RevalidateLogger }) => {
  revalidatePaths(payload, 'pages', ['/pages/[slug]'], 'page')
}

export const revalidatePageDoc: CollectionAfterChangeHook<Page> = ({
  doc,
  req: { payload, context },
}) => {
  if (!context.disableRevalidate) revalidatePagePaths(payload)
  return doc
}

export const revalidatePageDelete: CollectionAfterDeleteHook<Page> = ({
  doc,
  req: { payload, context },
}) => {
  if (!context.disableRevalidate) revalidatePagePaths(payload)
  return doc
}
