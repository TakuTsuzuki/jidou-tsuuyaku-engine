import { clipboard, Menu, type BrowserWindow } from 'electron'

/**
 * S26-8⑥: 全域のテキスト用コンテキストメニュー(macOS標準の定石)。
 * 編集可能フィールド=カット/コピー/ペースト/すべて選択、選択テキスト=コピー。
 * どちらでもない場所は各オブジェクトのメニュー(履歴行・発言ログ行)が担う。
 * Electronは既定で右クリックメニューを出さないため、明示的に配線する
 */
export function attachTextContextMenu(window: BrowserWindow): void {
  window.webContents.on('context-menu', (_e, params) => {
    const items: Electron.MenuItemConstructorOptions[] = []
    if (params.isEditable) {
      items.push(
        { label: 'カット', role: 'cut', enabled: params.editFlags.canCut },
        { label: 'コピー', role: 'copy', enabled: params.editFlags.canCopy },
        { label: 'ペースト', role: 'paste', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { label: 'すべて選択', role: 'selectAll', enabled: params.editFlags.canSelectAll }
      )
    } else if (params.selectionText.trim()) {
      items.push({ label: 'コピー', role: 'copy' })
    }
    if (items.length > 0) Menu.buildFromTemplate(items).popup({ window })
  })
}

export type PaneMenuResult = {
  action: 'none' | 'copyAll' | 'copyMinutes' | 'export' | 'reset' | 'settings'
}

/**
 * S26-8⑧: ペインのコンテキストメニュー(階層フォールバック)。
 * 「オブジェクト(セグメント)→ペイン→グローバル(新しい会議/設定)」の3層で、
 * コンテンツペイン上の右クリックが無反応になることを禁止する(macOSの定石)。
 * ペインヘッダの「…」も同一メニューを開く(⑨)。コピーの実データはrendererが持つため、
 * セグメントコピーのみmainのclipboardで即実行し、残りはactionで返してrendererが実行する
 */
export function showPaneMenu(
  window: BrowserWindow | null,
  p: {
    pane: 'transcript' | 'minutes'
    /** 発言ログ: カーソル直下のセグメント(空白部・ヘッダ「…」からはundefined) */
    segment?: { original: string; full: string }
    hasContent: boolean
    canExport: boolean
    exporting: boolean
  }
): Promise<PaneMenuResult> {
  return new Promise((resolve) => {
    let resolved = false
    const done = (r: PaneMenuResult): void => {
      if (!resolved) {
        resolved = true
        resolve(r)
      }
    }
    const items: Electron.MenuItemConstructorOptions[] = []
    if (p.pane === 'transcript') {
      if (p.segment) {
        const seg = p.segment
        items.push(
          {
            label: '原文をコピー',
            click: () => {
              clipboard.writeText(seg.original)
              done({ action: 'none' })
            }
          },
          {
            label: '原文+訳をコピー',
            click: () => {
              clipboard.writeText(seg.full)
              done({ action: 'none' })
            }
          },
          { type: 'separator' }
        )
      }
      items.push({
        label: '発言ログをすべてコピー',
        enabled: p.hasContent,
        click: () => done({ action: 'copyAll' })
      })
    } else {
      items.push({
        label: '議事録をコピー',
        enabled: p.hasContent,
        click: () => done({ action: 'copyMinutes' })
      })
    }
    items.push(
      {
        label: p.exporting ? '議事録を書き出し中…' : '議事録を書き出す…',
        enabled: p.canExport && !p.exporting,
        click: () => done({ action: 'export' })
      },
      { type: 'separator' },
      {
        label: '新しい会議を開始(ログ・議事録を初期化)…',
        click: () => done({ action: 'reset' })
      },
      { label: '設定…', click: () => done({ action: 'settings' }) }
    )
    Menu.buildFromTemplate(items).popup({
      window: window ?? undefined,
      callback: () => setTimeout(() => done({ action: 'none' }), 50)
    })
  })
}

export type HeaderMenuResult = {
  action: 'none' | 'reset' | 'export' | 'toggle-recording' | 'toggle-live' | 'show-caption'
}

/**
 * S26-7: ヘッダー「…」オーバーフローメニュー(ネイティブ)。
 * 使用頻度の低い操作をツールバーから追い出し、常設ボタンを最小限に保つ
 * (DESIGN-UI-COCKPIT-V2 v1.6: ヘッダーの情報設計)。
 * 実処理はrendererが結果を受けて行う(確認ダイアログ・状態更新のため)。
 */
export function showHeaderMenu(
  window: BrowserWindow | null,
  state: {
    hasTranscript: boolean
    exporting: boolean
    listening: boolean
    recording: boolean
    live: boolean
    liveAvailable: boolean
  }
): Promise<HeaderMenuResult> {
  return new Promise((resolve) => {
    let resolved = false
    const done = (r: HeaderMenuResult): void => {
      if (!resolved) {
        resolved = true
        resolve(r)
      }
    }
    const menu = Menu.buildFromTemplate([
      {
        label: '字幕ウィンドウを表示',
        accelerator: 'Control+Alt+Space',
        click: () => done({ action: 'show-caption' })
      },
      { type: 'separator' },
      {
        label: state.recording
          ? '会議音声の保存を停止'
          : '会議音声を保存…',
        type: 'checkbox',
        checked: state.recording,
        enabled: state.listening,
        click: () => done({ action: 'toggle-recording' })
      },
      {
        label: state.live ? '同時通訳を停止' : '同時通訳を開始',
        type: 'checkbox',
        checked: state.live,
        enabled: state.live || state.liveAvailable,
        click: () => done({ action: 'toggle-live' })
      },
      { type: 'separator' },
      {
        label: 'スレッド更新(ログ・議事録を初期化して新しい会議へ)…',
        click: () => done({ action: 'reset' })
      },
      {
        label: state.exporting ? '議事録を書き出し中…' : '議事録を書き出す…',
        enabled: state.hasTranscript && !state.exporting,
        click: () => done({ action: 'export' })
      }
    ])
    menu.popup({
      window: window ?? undefined,
      callback: () => setTimeout(() => done({ action: 'none' }), 50)
    })
  })
}
