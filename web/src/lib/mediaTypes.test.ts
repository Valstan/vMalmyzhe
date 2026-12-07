import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import * as mediaTypes from './mediaTypes'

// Правило «тип по существу» — ОДНО место на портал (промт КАРМАНА #1466).
//
// Причина. Правило «какой это тип файла» (снять параметры «; charset=…»,
// привести к нижнему регистру) было написано в проекте ТРЕМЯ копиями, и копии
// расходились:
//
//   * `lib/mediaTypes.ts::mimeEssence` — полное правило (но приватное, поэтому
//     его нельзя было переиспользовать);
//   * `lib/ingest.ts::imageExtensionFor` — своя копия: приводит к нижнему
//     регистру, но параметры НЕ снимает;
//   * `lib/ingest.ts::fetchImage` — своя копия: параметры снимает, но к нижнему
//     регистру НЕ приводит.
//
// Что из этого было. Внутри одной функции «какой это тип» спрашивалось двумя
// способами: SVG-семейство отсекалось по «типу по существу» (то есть
// «image/svg+xml; charset=utf-8» — тот же SVG), а известные типы и запасной
// подтип смотрели на строку как есть. То есть «image/png; charset=utf-8» давал
// расширение «pngcharsetutf8» — мусорное имя файла. И вторая копия правила
// («fetchImage») отдавала тип в том регистре, в каком его прислал источник, —
// а этот регистр потом уходит в `mimetype` коллекции Media, где allow-list
// проверяется РЕГИСТРОЗАВИСИМО ('IMAGE/PNG'.startsWith('image/') — false).
//
// Правило одно на портал: `lib/mediaTypes.ts::mimeEssence` — и потребители
// берут его оттуда. Сканер копий — ниже, на всё дерево `web/src`.

// Дерево исходников портала — для сканера копий.
const srcDir = fileURLToPath(new URL('..', import.meta.url))

const walk = (dir: string): string[] => {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = `${dir}${entry.name}`
    if (entry.isDirectory()) found.push(...walk(`${full}/`))
    else if (/\.(ts|tsx|mjs)$/.test(entry.name)) found.push(full)
  }
  return found
}

// Комментарии — не код: упоминание правила в прозе копией не считается.
const stripComments = (text: string): string =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

// Признак копии правила — строка, где тип приводится к существу СВОИМИ
// словами: срез по «;» (параметры) или приведение к нижнему регистру рядом со
// словом «mime»/«content-type».
const isOwnEssence = (line: string): boolean =>
  /mime|content-type/i.test(line) && /\.(split|toLowerCase)\(/.test(line)

describe('правило «тип по существу» — одно место на портал', () => {
  it('правило есть и оно одно: снимает параметры и приводит к нижнему регистру', () => {
    // Проверяем через модуль целиком: до правки этой функции не было вовсе, и
    // тест должен был сказать об этом ПОНЯТНОЙ строкой, а не падением импорта.
    const essence = (
      mediaTypes as unknown as { mimeEssence?: (mime: string) => string }
    ).mimeEssence

    expect(typeof essence).toBe('function')
    expect(essence?.('image/png; charset=utf-8')).toBe('image/png')
    expect(essence?.('IMAGE/PNG')).toBe('image/png')
    expect(essence?.('  image/svg+xml ; charset=utf-8 ')).toBe('image/svg+xml')
    expect(essence?.('')).toBe('')
  })

  it('своя копия правила в другом файле портала не заводится', () => {
    // Сканер — на всё дерево `web/src` (и plain-ESM-исходники тоже), чтобы
    // копия, переименованная иначе, тоже не проскочила.
    const offenders: string[] = []
    for (const file of walk(srcDir)) {
      const rel = file.slice(srcDir.length)
      if (rel === 'lib/mediaTypes.ts') continue
      if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) continue
      const text = stripComments(readFileSync(file, 'utf8'))
      for (const line of text.split('\n')) {
        if (isOwnEssence(line)) offenders.push(rel)
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('SVG не храним — семейством (промт КАРМАНА #1149)', () => {
  it('SVG в любом виде отсекается', () => {
    expect(mediaTypes.isSvgImageType('image/svg+xml')).toBe(true)
    expect(mediaTypes.isSvgImageType('image/svg')).toBe(true)
    expect(mediaTypes.isSvgImageType('image/svg+xml; charset=utf-8')).toBe(true)
    expect(mediaTypes.isSvgImageType('image/SVG+XML')).toBe(true)
  })

  it('другие типы — не SVG', () => {
    expect(mediaTypes.isSvgImageType('image/png')).toBe(false)
    expect(mediaTypes.isSvgImageType('image/png; charset=utf-8')).toBe(false)
    expect(mediaTypes.isSvgImageType('application/pdf')).toBe(false)
  })
})
