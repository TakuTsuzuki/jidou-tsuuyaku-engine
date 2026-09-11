import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

it.runIf(process.platform === 'darwin')('S49 公開見出しは同scriptの生成文脈で解決し、既知の仏文・別scriptを英語へ上書きしない', () => {
  const swift = readFileSync(join(process.cwd(), 'scripts/translate-apple.swift'), 'utf8')
  const start = swift.indexOf('/// S30-3: source="auto"')
  const end = swift.indexOf('@available(macOS 26.0, *)\nfunc translationErrorCode(', start)
  const scratch = mkdtempSync(join(tmpdir(), 'apple-language-context-'))
  try {
    const source = join(scratch, 'fixture.swift'), binary = join(scratch, 'fixture')
    writeFileSync(source, `import Foundation\nimport NaturalLanguage\n${swift.slice(start, end)}
let candidates = ["en", "ja", "zh-Hans", "ko", "es", "fr", "de", "pt-BR", "hi", "id", "vi", "ar"]
let english = "The team discussed the agenda items and service migration for the next project meeting."
let french = "L'équipe a discuté des changements nécessaires pour améliorer le service et préparer la prochaine réunion."
let checks = [
  detectLanguage(text: "agenda items", candidates: candidates, context: english) == "en",
  detectLanguage(text: "service migration", candidates: candidates, context: english) == "en",
  detectLanguage(text: "la prochaine réunion", candidates: candidates, context: french) == "fr",
  detectLanguage(text: "la prochaine réunion", candidates: candidates, context: english) == "fr",
  detectLanguage(text: "La réunion aura lieu demain et nous discuterons du budget.", candidates: candidates, context: english) == "fr",
  detectLanguage(text: "予算について話し合います", candidates: candidates, context: english) == "ja",
  detectLanguage(text: "agenda items", candidates: candidates, context: "short") == detectLanguage(text: "agenda items", candidates: candidates),
  detectLanguage(text: "service migration", candidates: candidates, context: "予算について話し合い、次の会議で必要な項目を確認しました。") == detectLanguage(text: "service migration", candidates: candidates)
]
print(checks.map { $0 ? "pass" : "fail" }.joined(separator: ","))
`)
    execFileSync('xcrun', ['swiftc', source, '-o', binary], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 })
    expect(execFileSync(binary, { encoding: 'utf8', timeout: 10_000 }).trim()).toBe(Array(8).fill('pass').join(','))
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}, 45_000)
