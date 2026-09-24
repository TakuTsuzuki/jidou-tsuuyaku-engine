import { localProcessing } from '../src/shared/processingState'
import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppStatus } from '@shared/types'
import { OperationalStatusNotice } from '../src/renderer/src/components/OperationalStatusNotice'
import { UiLanguageProvider } from '../src/renderer/src/language/UiLanguageProvider'
import { DEFAULT_SETTINGS } from '@shared/types'

const base: AppStatus = {
  listening: false,
  sttEngine: 'test',
  sttReady: true,
  translatorReady: true,
  processingState: localProcessing({ kind: 'checking' })
}

describe('operational status notice', () => {
  afterEach(() => { delete window.cockpit })
  it('raw command、absolute path、ABI detailを利用者向け固定文へ閉じる', () => {
    render(<OperationalStatusNotice
      status={{
        ...base,
        message: 'NinjaMic diagnostics ABI: Command failed: /Users/private/workspace/vendor/bin/helper --token secret'
      }}
      onRetryWhisperModel={() => undefined}
    />)

    expect(screen.getByRole('status')).toHaveTextContent('一部の処理を確認できませんでした')
    expect(screen.queryByText(/Command failed|\/Users\/private|ABI|secret/u)).toBeNull()
  })

  it('利用者向けの短い復旧案内はHeader外の通知欄に保持する', () => {
    render(<OperationalStatusNotice
      status={{ ...base, message: 'クラウド接続を確認できません。端末内で会議を続けています。' }}
      onRetryWhisperModel={() => undefined}
    />)
    expect(screen.getByRole('status')).toHaveTextContent('クラウド接続を確認できません')
  })

  it('永続的なセットアップissueがあっても、別の分類済み運用通知を隠さない', () => {
    render(<OperationalStatusNotice
      status={{
        ...base,
        systemIssue: {
          code: 'audio-output-setup',
          messageId: 'audio-output-check-failed'
        },
        notice: {
          code: 'cloud',
          severity: 'warning',
          messageId: 'cloud-unavailable',
          occurredAt: 1
        }
      }}
      onRetryWhisperModel={() => undefined}
    />)
    expect(screen.getByRole('status')).toHaveTextContent('クラウド処理を利用できません')
  })

  it('renders typed operational copy in English', async () => {
    window.cockpit = {
      getSettings: async () => ({ ...DEFAULT_SETTINGS, uiLanguage: 'en', hasOpenaiKey: false }),
      on: () => () => undefined
    } as never
    render(<UiLanguageProvider><OperationalStatusNotice
      status={{ ...base, notice: {
        code: 'cloud', severity: 'warning', messageId: 'cloud-unavailable', occurredAt: 1
      } }}
      onRetryWhisperModel={() => undefined}
    /></UiLanguageProvider>)
    expect(await screen.findByText(/Cloud processing is unavailable/u)).toBeVisible()
  })
})
