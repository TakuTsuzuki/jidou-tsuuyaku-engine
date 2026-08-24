/**
 * S42-4: 使い捨てuserData(検証ハーネスが渡す--user-data-dirや一時ディレクトリ)での
 * 起動かどうかの判定。検証インスタンスを正規起動と誤認して使い続けると、APIキー等の
 * 正規設定が「未設定」に見える(2026-08-23実地: 放置された署名検証インスタンス。AP-33)。
 */
export function isEphemeralUserData(userDataPath: string, tmpDirs: string[]): boolean {
  return tmpDirs.some((tmp) => {
    if (!tmp) return false
    const normalized = tmp.endsWith('/') ? tmp.slice(0, -1) : tmp
    return userDataPath === normalized || userDataPath.startsWith(`${normalized}/`)
  })
}

/** macOSで一時領域とみなすルート。os.tmpdir()(/var/folders/…)に加え/tmp系を含める */
export function defaultTmpRoots(osTmpDir: string): string[] {
  return [osTmpDir, '/tmp', '/private/tmp', '/private/var/folders', '/var/folders']
}
