import { Component, type ErrorInfo, type ReactNode } from 'react'

/**
 * S30-12/S31-5: 描画エラーで**画面が消えるのを防ぐ**境界。
 *
 * 実地(2026-08-11)で2度起きている:
 * - LLMが議事録のactionItemsを`{task, deadline}`で返し "Objects are not valid as a React child"(S30-12)
 * - 版ズレで preload が新チャンネルを知らず `unknown channel: history:changed`(S31-5)
 *
 * どちらもReactがツリー全体をunmountし、**`TTS_AUDIO`の購読ごと消える**。
 * mainは送信に成功し続けるため`ttsAudioBytes`は増え、しかし相手には何も届かない
 * ——「画面が死んだ」ことに気づけないまま通訳だけが壊れる、最悪の失敗の形になる。
 *
 * 最上位(main.tsx)とパネル単位の両方に置き、壊れた範囲だけを切り離す。
 */
export class ErrorBoundary extends Component<
  { children: ReactNode; label: string; onRecover?: () => void },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // mainのログへ運ぶ(JIDO_DEBUG時にconsole転送される。無人の会議中でも後追いできる)
    console.error(`[dbg] ErrorBoundary(${this.props.label}): ${error.message}`, info.componentStack)
  }

  private recover = (): void => {
    if (this.props.onRecover) this.props.onRecover()
    else this.setState({ error: null })
  }

  render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="panel-error">
        <p>
          ⚠︎ {this.props.label}の表示でエラーが発生しました
          {this.props.onRecover ? '' : '(通訳・字幕は動作しています)'}
        </p>
        <p className="panel-error-detail">{error.message}</p>
        <button className="secondary" onClick={this.recover}>
          {this.props.onRecover ? '再読み込み' : '再表示'}
        </button>
      </div>
    )
  }
}
