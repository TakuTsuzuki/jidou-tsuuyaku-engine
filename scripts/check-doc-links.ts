/**
 * 文書間リンクの健全性検証(2026-08-11 のドキュメント再設計で導入)。
 *
 * 再設計で AGENTS.md → PRINCIPLES(#core-n)→ ANTIPATTERNS(#ap-nn)→ SPECS という
 * リンクの連鎖が体系の背骨になった。リンクが1本切れると「詳細はリンク先」という前提が崩れ、
 * 索引だけが残って中身へ辿れなくなる。**章の移動・見出しの改名で簡単に切れる**ので機械で守る。
 *
 * 検証するもの:
 *   1. 相対リンクの参照先ファイルが実在するか
 *   2. `#anchor` 付きなら、参照先にその見出しが実在するか
 *
 * 検証しないもの: 外部URL(http/https)。到達性はネットワーク依存なので対象外。
 *
 *   npm run check:docs
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, normalize, relative, resolve } from 'node:path'

const root = resolve(__dirname, '..')

/** GitHub 互換の見出しアンカー(日本語をそのまま残す)。 */
function toAnchor(heading: string): string {
  return heading
    .replace(/[^\w぀-ヿ㐀-鿿\- ]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
}

function anchorsOf(file: string): Set<string> {
  const out = new Set<string>()
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^#{1,6}\s+(.*?)\s*$/.exec(line)
    if (m) out.add(toAnchor(m[1]))
  }
  return out
}

function markdownFiles(dir: string): string[] {
  const found: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) found.push(...markdownFiles(full))
    else if (name.endsWith('.md')) found.push(full)
  }
  return found
}

const targets = [join(root, 'AGENTS.md'), ...markdownFiles(join(root, 'docs'))]
const anchorCache = new Map<string, Set<string>>()
const broken: string[] = []

for (const file of targets) {
  const base = dirname(file)
  const body = readFileSync(file, 'utf8')
  // 参照先が .md のリンクだけを見る(画像・外部URLは対象外)
  for (const m of body.matchAll(/\[[^\]]*\]\((?!https?:)([^)\s]+\.md(?:#[^)\s]*)?)\)/g)) {
    const link = m[1]
    const [path, frag] = link.split('#')
    const target = normalize(join(base, path))
    let exists = true
    try {
      statSync(target)
    } catch {
      exists = false
    }
    const where = `${relative(root, file)}: ${link}`
    if (!exists) {
      broken.push(`${where}  (参照先のファイルが無い)`)
      continue
    }
    if (!frag) continue
    if (!anchorCache.has(target)) anchorCache.set(target, anchorsOf(target))
    if (!anchorCache.get(target)!.has(frag.toLowerCase())) {
      broken.push(`${where}  (参照先にその見出しが無い)`)
    }
  }
}

if (broken.length > 0) {
  console.error(`文書間リンクが ${broken.length} 件切れています:\n`)
  for (const b of broken) console.error(`  ${b}`)
  console.error('\n見出しを変えたら、それを指すリンクも直してください。')
  process.exit(1)
}
console.log(`OK: ${targets.length} ファイルの文書間リンクはすべて解決します`)
