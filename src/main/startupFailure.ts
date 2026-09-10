import { app, dialog } from 'electron'
import { resolveUiLanguage, uiText } from '@shared/uiLanguage'

/** Also usable when the main module failed before registering its handlers. */
export async function reportStartupFailure(error: unknown): Promise<void> {
  console.error('[startup] fatal initialization error', error)
  try {
    await app.whenReady()
    const language = resolveUiLanguage('system', app.getLocale())
    dialog.showErrorBox(
      uiText(language, '起動に失敗しました', 'Could not start the app'),
      uiText(language, '初期化に失敗しました。アプリを再起動してください。解決しない場合はサポートへお問い合わせください。', 'Initialization failed. Restart the app. If the problem continues, contact support.')
    )
  } catch {
    // Keep the diagnostic above when even the native dialog is unavailable.
  } finally {
    app.exit(1)
  }
}
