import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from '@babel/parser'
import { describe, expect, it } from 'vitest'
import { UI_MESSAGES } from '../src/shared/uiLanguage'

// Reuse the parser already installed by the React build. This checks the actual
// source messages, so adding a new button/notice cannot silently fall back to English.
function sourceMessages(): Set<string> {
  const messages = new Set<string>()
  type Node = { type?: string; value?: unknown; name?: string; [key: string]: unknown }
  const strings = (node: Node): void => {
    if (node.type === 'StringLiteral' && typeof node.value === 'string') messages.add(node.value)
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(item => { if (item && typeof item === 'object') strings(item) })
      else if (value && typeof value === 'object') strings(value as Node)
    }
  }
  const visit = (node: Node): void => {
    if (node.type === 'CallExpression') {
      const callee = node.callee as Node
      const property = callee.property as Node | undefined
      const name = callee.name ?? (property?.name === 'text' ? 'text' : '')
      const args = node.arguments as Node[]
      const english = name === 'uiText' ? args[2] : name === 't' || name === 'text' ? args[1] : undefined
      if (english?.type === 'StringLiteral' && typeof english.value === 'string') messages.add(english.value)
    }
    if (node.type === 'ObjectExpression') {
      const properties = node.properties as Node[]
      const value = (name: string): Node | undefined => properties.find(property => (property.key as Node)?.name === name)?.value as Node | undefined
      const ja = value('ja'), en = value('en')
      if (ja?.type === 'StringLiteral' && en?.type === 'StringLiteral' &&
        /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(String(ja.value))) messages.add(String(en.value))
    }
    if (node.type === 'VariableDeclarator' && /_EN$/u.test((node.id as Node).name ?? '')) strings(node.init as Node)
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(item => { if (item && typeof item === 'object') visit(item) })
      else if (value && typeof value === 'object') visit(value as Node)
    }
  }
  for (const file of readdirSync(join(process.cwd(), 'src'), { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/u.test(file)) continue
    const source = readFileSync(join(process.cwd(), 'src', file), 'utf8')
    visit(parse(source, { sourceType: 'module', plugins: ['typescript', ...(file.endsWith('.tsx') ? ['jsx' as const] : [])] }) as unknown as Node)
  }
  return messages
}

describe('R26: translated UI source coverage', () => {
  it('has real catalog entries for every static, templated, and table-based UI message', () => {
    const messages = sourceMessages()
    expect(messages.has('Cloud')).toBe(true)
    expect(messages.has('Audio and meeting content are sent to the cloud.')).toBe(true)
    for (const [language, catalog] of Object.entries(UI_MESSAGES)) {
      const missing = [...messages].filter(message => !Object.hasOwn(catalog, message))
      expect(missing, language).toEqual([])
    }
  })
})
