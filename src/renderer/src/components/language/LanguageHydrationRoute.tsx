import { useEffect, useRef, useState } from 'react'
import type { LanguageUpdateCheckResult } from '@shared/languageProfile'

export type LanguageHydrationViewState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'read_error' }
  | { readonly kind: 'future_version' | 'catalog_update_required' }
  | { readonly kind: 'catalog_integrity_error' }
  | { readonly kind: 'catalog_policy_blocked' }
  | { readonly kind: 'setup_progress_corrupt' }
  | { readonly kind: 'setup_progress_future_version' }

export function LanguageHydrationRoute({
  state,
  onRetry,
  onUpdate,
  onReset,
  onExit
}: {
  state: LanguageHydrationViewState
  onRetry: () => void
  onUpdate: () => void | Promise<LanguageUpdateCheckResult>
  onReset: () => void
  onExit: () => void
}): React.JSX.Element {
  const heading = useRef<HTMLHeadingElement>(null)
  const [updateUnavailable, setUpdateUnavailable] = useState(false)
  useEffect(() => {
    if (state.kind !== 'loading') heading.current?.focus()
  }, [state.kind])

  if (state.kind === 'loading') {
    return (
      <main aria-label="言語設定" aria-busy="true" data-language-shared-root="hydration">
        <h1>言語設定</h1>
        <p role="status" aria-live="polite">言語設定を読み込んでいます。</p>
        <progress aria-label="読み込み中" />
      </main>
    )
  }

  let title = '言語設定を確認してください'
  let copy = ''
  let primary: React.JSX.Element
  if (state.kind === 'read_error') {
    title = '言語設定を読み込めませんでした'
    copy = '言語設定を読み込めませんでした。もう一度お試しください。'
    primary = <button type="button" onClick={onRetry}>再試行</button>
  } else if (state.kind === 'setup_progress_corrupt') {
    title = '未完了の言語設定を復元できませんでした'
    copy = '未完了の言語設定を復元できませんでした。'
    primary = <button type="button" onClick={onReset}>最初から設定</button>
  } else if (state.kind === 'setup_progress_future_version') {
    title = 'アプリの更新が必要です'
    copy = 'この未完了の言語設定は新しいバージョンで作成されています。アプリを更新してください。'
    primary = <button type="button" onClick={() => void requestUpdate()}>アプリを更新</button>
  } else if (state.kind === 'catalog_integrity_error') {
    title = '言語データを確認できません'
    copy = '言語データを確認できません。アプリを再インストールまたは更新してください。会議は開始していません。'
    primary = <button type="button" onClick={() => void requestUpdate()}>更新を確認</button>
  } else if (state.kind === 'catalog_policy_blocked') {
    title = '言語の再選択が必要です'
    copy = '現在利用できない言語があります。別の言語を選んでください。'
    primary = <button type="button" onClick={onReset}>言語を再選択</button>
  } else {
    title = 'アプリの更新が必要です'
    copy = 'この言語設定は新しいバージョンで作成されています。アプリを更新してください。'
    primary = <button type="button" onClick={() => void requestUpdate()}>アプリを更新</button>
  }

  async function requestUpdate(): Promise<void> {
    const result = await onUpdate()
    if (result?.kind === 'unavailable') setUpdateUnavailable(true)
  }

  return (
    <main aria-label="言語設定" data-language-shared-root="hydration">
      <h1 ref={heading} tabIndex={-1}>{title}</h1>
      <p role="alert" aria-live="polite">
        {updateUnavailable
          ? '自動更新はこのアプリでは利用できません。管理者または公式配布元に更新方法を確認してください。'
          : copy}
      </p>
      <div>{primary}<button type="button" onClick={onExit}>終了</button></div>
    </main>
  )
}
