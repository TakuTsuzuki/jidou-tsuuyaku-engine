import { Component, type ErrorInfo, type ReactNode } from 'react'

/**
 * S30-12: 描画エラーで**画面全体が真っ暗になるのを防ぐ**境界。
 *
 * 実地(2026-08-11): LLMが議事録のactionItemsを文字列でなく`{task, deadline}`で返し、
 * Reactが "Objects are not valid as a React child" を投げてツリー全体がunmountされ、
 * ウィンドウが真っ暗になった。会議中にコクピットが消えるのは致命的なので、
 * 壊れたパネルだけを切り離して通訳・字幕の動作は続けさせる。
 *
 * 通訳経路(main)は無傷なので、ここで再描画できれば会議は継続できる。
 */
export class ErrorBoundary extends Component<
  { children: ReactNode; label: string },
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

  render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="panel-error">
        <p>⚠︎ {this.props.label}の表示でエラーが発生しました(通訳・字幕は動作しています)</p>
        <button className="secondary" onClick={() => this.setState({ error: null })}>
          再表示
        </button>
      </div>
    )
  }
}
