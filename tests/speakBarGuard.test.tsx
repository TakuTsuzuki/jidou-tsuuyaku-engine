/**
 * S4-7 / AP-128: 本体の発話ドックも、発話アシストと同じ判定で「始められない理由」を出す。
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { SpeakBar } from '../src/renderer/src/components/SpeakBar'

const SAME = { available: false, reason: 'same_language_pair', action: 'select_other_language' } as const

function renderBar(props: Partial<Parameters<typeof SpeakBar>[0]> = {}) {
  return render(<>
    <select id="header-other-language" aria-label="header other"><option>ja</option></select>
    <SpeakBar speakState={{ phase: 'idle' }} draftEn="" onDraftChange={() => {}} pttKey="fn" pttReady {...props} />
  </>)
}

it('S4-7 押す前に分かる理由があれば、通訳ボタンと手入力を止めて理由と直し方を出す', () => {
  renderBar({ consecutiveGuard: SAME, meetingActive: true })
  expect(screen.getByRole('button', { name: /逐次通訳する/u })).toBeDisabled()
  expect(screen.getByRole('note')).toHaveTextContent('相手の言語と自分の言語が同じため通訳は不要です(議事録モード)。録音と文字起こしは継続します。')
  expect(screen.queryByPlaceholderText(/Enterでも/u)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '相手の言語を選ぶ' }))
  expect(document.activeElement).toBe(document.getElementById('header-other-language'))
})

it('S4-7 収録中は理由があってもボタンを止めない(確定できる)', () => {
  renderBar({ speakState: { phase: 'recording', partial: '' }, consecutiveGuard: SAME })
  expect(screen.getByRole('button', { name: /話し終えたら押す/u })).not.toBeDisabled()
  expect(screen.queryByRole('note')).toBeNull()
})

it('S4-7 通る判定なら従来どおり押せて手入力できる。準備中はボタンの文言で示す', () => {
  const { rerender } = renderBar({ consecutiveGuard: { available: true } })
  expect(screen.getByRole('button', { name: /逐次通訳する/u })).not.toBeDisabled()
  expect(screen.getByPlaceholderText(/Enterでも/u)).toBeVisible()
  rerender(<SpeakBar speakState={{ phase: 'idle', preparing: true }} draftEn="" onDraftChange={() => {}} pttKey="fn" pttReady consecutiveGuard={{ available: true }} />)
  expect(screen.getByRole('button', { name: /準備しています…/u })).not.toBeDisabled()
})
