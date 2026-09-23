import { shell } from 'electron'

/**
 * アプリの外(既定ブラウザ・Finder・システム設定)を開く**唯一の実行系**。
 *
 * 前提(CORE-0b): 自動 UI 探索(`scripts/e2e/ui-explore.ts`)は「押せるものを全部押す」ので、
 * 外部を開く導線が素通しだと**利用者の既定ブラウザや Finder が勝手に開く**(2026-09-17 の
 * 探索で実際に法務文書が開いた)。E2E 実行では開かずに記録だけ残し、副作用をアプリの外へ出さない。
 * 行き先の検査(S37-5 の allowlist)は呼び出し側の責務で、ここは実行と抑止だけを持つ。
 */
const e2e = (): boolean => process.env.JIDO_E2E === '1'

interface SuppressedOpen { kind: 'url' | 'path'; target: string; at: string }
const suppressed: SuppressedOpen[] = []

/** E2E で抑止した外部オープンの記録(debug server / テストが読む) */
export function suppressedExternalOpens(): readonly SuppressedOpen[] {
  return suppressed
}

function note(kind: SuppressedOpen['kind'], target: string): void {
  const label = kind === 'url' && /^https:\/\/(checkout|billing)\.stripe\.com\//.test(target)
    ? new URL(target).origin : target
  suppressed.push({ kind, target: label, at: new Date().toISOString() })
  console.info(`[external-open] suppressed in E2E: ${kind} ${label}`)
}

/** 既定ブラウザ等で URL を開く。E2E では開かない。 */
export async function openExternalUrl(url: string): Promise<void> {
  if (e2e()) { note('url', url); return }
  await shell.openExternal(url)
}

/** ローカルのファイル・フォルダを関連付けアプリで開く。E2E では開かない。戻り値は失敗理由(空文字=成功)。 */
export async function openLocalPath(path: string): Promise<string> {
  if (e2e()) { note('path', path); return '' }
  return shell.openPath(path)
}
