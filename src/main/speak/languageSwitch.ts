import type { SpeakState } from '@shared/types'

export type LanguageSwapDegradeReason = 'quota_exhausted' | 'connection_failed' | 'cloud_terminal'

export interface ControlledLiveResumeToken {
  readonly activeEpoch: number
  readonly generation: number
}

/** 境界で live を止めた時点の同時通訳の意図。OFF・障害停止で世代が進むと stillOn は偽になる */
export interface LiveResumeIntent {
  stillOn(): boolean
}

export interface SpeakLanguageSwitchDependencies {
  phaseNow(): SpeakState['phase']
  waitUntilIdle(): Promise<void>
  stopLiveInput(): void
  cancelUnsentLive(): void
  drainCommittedLive(): Promise<void>
  applySelection(activeEpoch: number): Promise<void>
  /** S3: live を止める直前に呼ぶ。意図が OFF なら null */
  liveIntent(): LiveResumeIntent | null
  resumeLive(): Promise<void>
}

/**
 * Owns only the utterance/phrase boundary. Capture and AudioJournal are not
 * inputs to this class and therefore cannot be stopped or discarded here.
 */
export class SpeakLanguageSwitchBoundary {
  private generation = 0
  private boundary: Promise<{ readonly wasLive: boolean }> | null = null
  private resumeToken: ControlledLiveResumeToken | null = null
  /** 境界で控えた意図。revokeResume で捨て、resume はこれがまだ有効なときだけ live を立て直す */
  private resumeIntent: LiveResumeIntent | null = null

  constructor(private readonly deps: SpeakLanguageSwitchDependencies) {}

  async swap(activeEpoch: number): Promise<ControlledLiveResumeToken | null> {
    const generation = ++this.generation
    this.resumeToken = null
    const boundary = this.boundary ??= this.waitForBoundary()
    let result: { readonly wasLive: boolean }
    try {
      result = await boundary
    } finally {
      if (this.boundary === boundary) this.boundary = null
    }
    if (generation !== this.generation) return null
    await this.deps.applySelection(activeEpoch)
    if (generation !== this.generation || !result.wasLive) return null
    const token = { activeEpoch, generation }
    this.resumeToken = token
    return token
  }

  /** same/null pair: 進行中phraseの境界まで待ち、通訳を再開せず停止する。 */
  async deactivate(): Promise<void> {
    const generation = ++this.generation
    this.resumeToken = null
    const boundary = this.boundary ??= this.waitForBoundary()
    try {
      await boundary
    } finally {
      if (this.boundary === boundary) this.boundary = null
    }
    // 後着swap/deactivateがあれば、後着だけが次の効果を所有する。
    if (generation !== this.generation) return
  }

  degrade(_reason: LanguageSwapDegradeReason): void {
    this.generation += 1
    this.resumeToken = null
    this.resumeIntent = null
  }

  /**
   * S3(監査 2026-09-24): 利用者の OFF・障害停止の後に、言語切替の完了で live を立て直さない。
   * 選択の適用は止めない(言語は切り替える)
   */
  revokeResume(): void {
    this.resumeToken = null
    this.resumeIntent = null
  }

  async resume(token: ControlledLiveResumeToken | null): Promise<boolean> {
    if (!token || token !== this.resumeToken || token.generation !== this.generation) return false
    this.resumeToken = null
    const intent = this.resumeIntent
    this.resumeIntent = null
    if (!intent?.stillOn()) return false
    await this.deps.resumeLive()
    return true
  }

  private async waitForBoundary(): Promise<{ readonly wasLive: boolean }> {
    const phase = this.deps.phaseNow()
    if (phase === 'live') {
      this.resumeIntent = this.deps.liveIntent()
      this.deps.stopLiveInput()
      this.deps.cancelUnsentLive()
      await this.deps.drainCommittedLive()
      return { wasLive: true }
    }
    if (phase !== 'idle') await this.deps.waitUntilIdle()
    return { wasLive: false }
  }
}
