import { clipboard, Menu, type BrowserWindow } from 'electron'
import type { UiLanguage } from '@shared/types'
import { uiText } from '@shared/uiLanguage'

/**
 * S26-8⑥: 全域のテキスト用コンテキストメニュー(macOS標準の定石)。
 * 編集可能フィールド=カット/コピー/ペースト/すべて選択、選択テキスト=コピー。
 * どちらでもない場所は各オブジェクトのメニュー(履歴行・発言ログ行)が担う。
 * Electronは既定で右クリックメニューを出さないため、明示的に配線する
 */
export function attachTextContextMenu(
  window: BrowserWindow,
  language: () => UiLanguage = () => 'ja'
): void {
  window.webContents.on('context-menu', (_e, params) => {
    const t = uiText.bind(null, language())
    const items: Electron.MenuItemConstructorOptions[] = []
    if (params.isEditable) {
      items.push(
        { label: t('カット', 'Cut'), role: 'cut', enabled: params.editFlags.canCut },
        { label: t('コピー', 'Copy'), role: 'copy', enabled: params.editFlags.canCopy },
        { label: t('ペースト', 'Paste'), role: 'paste', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { label: t('すべて選択', 'Select All'), role: 'selectAll', enabled: params.editFlags.canSelectAll }
      )
    } else if (params.selectionText.trim()) {
      items.push({ label: t('コピー', 'Copy'), role: 'copy' })
    }
    if (items.length > 0) Menu.buildFromTemplate(items).popup({ window })
  })
}

export type PaneMenuResult = {
  action: 'none' | 'copyAll' | 'copyMinutes' | 'export' | 'exportTranscript' | 'reset' | 'settings'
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
    uiLanguage?: UiLanguage
  }
): Promise<PaneMenuResult> {
  return new Promise((resolve) => {
    const t = uiText.bind(null, p.uiLanguage ?? 'ja')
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
            label: t('原文をコピー', 'Copy original'),
            click: () => {
              clipboard.writeText(seg.original)
              done({ action: 'none' })
            }
          },
          {
            label: t('原文+訳をコピー', 'Copy original + translation'),
            click: () => {
              clipboard.writeText(seg.full)
              done({ action: 'none' })
            }
          },
          { type: 'separator' }
        )
      }
      items.push(
        {
          label: t('発言ログをすべてコピー', 'Copy entire transcript'),
          enabled: p.hasContent,
          click: () => done({ action: 'copyAll' })
        },
        {
          // S5-2: 議事録生成(LLM)を経ない、発言ログだけの即時書き出し
          label: t('発言ログを書き出す(Markdown)…', 'Export transcript (Markdown)…'),
          enabled: p.canExport && !p.exporting,
          click: () => done({ action: 'exportTranscript' })
        }
      )
    } else {
      items.push({
        label: t('議事録をコピー', 'Copy minutes'),
        enabled: p.hasContent,
        click: () => done({ action: 'copyMinutes' })
      })
    }
    items.push(
      {
        label: p.exporting ? t('詳細議事録を生成中…', 'Generating detailed minutes…') : t('詳細議事録を生成…', 'Generate detailed minutes…'),
        enabled: p.canExport && !p.exporting,
        click: () => done({ action: 'export' })
      },
      { type: 'separator' },
      {
        label: t('新しいノート(現在のノートを閉じる)…', 'New note (close the current note)…'),
        click: () => done({ action: 'reset' })
      },
      { label: t('設定…', 'Settings…'), click: () => done({ action: 'settings' }) }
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
    liveRequiresBoost: boolean
    uiLanguage?: UiLanguage
  }
): Promise<HeaderMenuResult> {
  return new Promise((resolve) => {
    const t = uiText.bind(null, state.uiLanguage ?? 'ja')
    let resolved = false
    const done = (r: HeaderMenuResult): void => {
      if (!resolved) {
        resolved = true
        resolve(r)
      }
    }
    const menu = Menu.buildFromTemplate([
      {
        label: t('字幕ウィンドウを表示', 'Show captions window'),
        accelerator: 'Control+Alt+Space',
        click: () => done({ action: 'show-caption' })
      },
      { type: 'separator' },
      {
        label: state.recording
          ? t('会議音声の保存を停止', 'Stop saving meeting audio')
          : t('会議音声を保存…', 'Save meeting audio…'),
        type: 'checkbox',
        checked: state.recording,
        enabled: state.listening,
        click: () => done({ action: 'toggle-recording' })
      },
      {
        label: state.live
          ? t('同時通訳を停止', 'Stop simultaneous interpretation')
          : state.liveRequiresBoost
            ? t('同時通訳を開始…', 'Start simultaneous interpretation…')
            : t('同時通訳を開始', 'Start simultaneous interpretation'),
        type: 'checkbox',
        checked: state.live,
        enabled: state.live || state.liveAvailable || state.liveRequiresBoost,
        click: () => done({ action: 'toggle-live' })
      },
      { type: 'separator' },
      {
        label: t('新しいノート(現在のノートを閉じる)…', 'New note (close the current note)…'),
        click: () => done({ action: 'reset' })
      },
      {
        label: state.exporting ? t('詳細議事録を生成中…', 'Generating detailed minutes…') : t('詳細議事録を生成…', 'Generate detailed minutes…'),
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
