import { describe, expect, it } from 'vitest'
import { minutesProseLanguageMismatch } from '../src/shared/minutesLanguage'

describe('S49 minutes output language', () => {
  it('日本語指定の英語段落と途中の韓国語を拒否する', () => {
    expect(minutesProseLanguageMismatch('We agreed.', 'ja')).toBe(true)
    expect(minutesProseLanguageMismatch('The budget is approved.', 'ja')).toBe(true)
    expect(minutesProseLanguageMismatch('The next stage of the project requires a complete review.', 'ja')).toBe(true)
    expect(minutesProseLanguageMismatch('現実感について 설명を追加する。', 'ja')).toBe(true)
    expect(minutesProseLanguageMismatch('最初は日本語。 The next stage requires a complete review of all the results.', 'ja')).toBe(true)
  })
  it('日本語段落に混じる短い英文を拒否する', () => {
    expect(minutesProseLanguageMismatch('公開日は十月一日とし、unanimous agreement was reached.', 'ja')).toBe(true)
    expect(minutesProseLanguageMismatch('運用監視を続ける。on-going task.', 'ja')).toBe(true)
    expect(minutesProseLanguageMismatch('我们同意了方案，agreement was reached.', 'zh')).toBe(true)
  })
  it('技術用語や出典を明示した原語引用を壊さない', () => {
    expect(minutesProseLanguageMismatch('APIとWebRTC AEC3の遅延を改善する。', 'ja')).toBe(false)
    expect(minutesProseLanguageMismatch('「Attention Is All You Need」を参照した。', 'ja', 'Attention Is All You Need')).toBe(false)
    expect(minutesProseLanguageMismatch('「This is an invented untranslated sentence」を確認。', 'ja')).toBe(true)
  })
  it('非既定言語でも別の文字体系の混入を拒否する', () => {
    expect(minutesProseLanguageMismatch('我们确认了项目的预算。', 'zh')).toBe(false)
    expect(minutesProseLanguageMismatch('我们确认した项目。', 'zh')).toBe(true)
    expect(minutesProseLanguageMismatch('프로젝트 예산을 확인했습니다.', 'ko')).toBe(false)
    expect(minutesProseLanguageMismatch('The budget was reviewed. 예산', 'en')).toBe(true)
    expect(minutesProseLanguageMismatch('تمت مراجعة ميزانية المشروع.', 'ar')).toBe(false)
  })
})
