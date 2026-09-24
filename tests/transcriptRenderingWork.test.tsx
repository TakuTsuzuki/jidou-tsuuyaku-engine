import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import * as view from '@shared/transcriptView'
import type { TranscriptSegment } from '@shared/types'
import { TranscriptPane } from '../src/renderer/src/components/TranscriptPane'

describe('長い会議でも速報だけを描画する', () => {
  it('partialの1文字更新で確定済み200行を再計算しない。表示形式の変更は全行に反映する', () => {
    const rows:TranscriptSegment[]=Array.from({length:200},(_,i)=>({
      id:`final-${i}`,speaker:'S1',lang:'ja',text:`確定済みの発言${i}`,isFinal:true,startMs:i*1000
    }))
    const partial:TranscriptSegment={id:'live',speaker:'S1',lang:'ja',text:'速報',isFinal:false,startMs:201000}
    const props={meetingLang:'ja' as const,myLang:'ja' as const,listening:true,
      display:{grouping:'utterance' as const,format:'original' as const,speakers:'both' as const},onDisplayChange:vi.fn(),onPaneMenu:vi.fn()}
    const lines=vi.spyOn(view,'transcriptLines')
    const mounted=render(<TranscriptPane {...props} segments={[...rows,partial]} />)
    lines.mockClear()
    mounted.rerender(<TranscriptPane {...props} segments={[...rows,{...partial,text:'速報です'}]} />)
    expect(screen.getByText('速報です')).toBeTruthy()
    expect(lines).toHaveBeenCalledTimes(1)
    lines.mockClear()
    mounted.rerender(<TranscriptPane {...props} display={{...props.display,format:'translated_with_original'}} segments={[...rows,partial]} />)
    expect(lines).toHaveBeenCalledTimes(201)
    lines.mockRestore()
  })
})

it('S1-13 partial updates do not rerender the application shell or minutes', async () => {
  const { act } = await import('@testing-library/react')
  const { useSyncExternalStore } = await import('react')
  const { TranscriptState } = await import('../src/renderer/src/transcriptState')
  const { LiveTranscriptPane } = await import('../src/renderer/src/components/TranscriptPane')
  const source = new TranscriptState()
  const shell = vi.fn()
  function Shell() {
    const hasFinal = useSyncExternalStore(source.subscribe, source.hasFinal)
    shell()
    return <><span>{hasFinal ? '保存可能' : '認識中'}</span><LiveTranscriptPane source={source}
      meetingLang="zh" myLang="ja" listening display={{grouping:'utterance',format:'original',speakers:'both'}}
      onDisplayChange={() => {}} onPaneMenu={() => {}} /></>
  }
  render(<Shell />)
  shell.mockClear()
  const segment: TranscriptSegment = {id:'current',speaker:'S1',lang:'zh',text:'请确认',isFinal:false,startMs:0}
  act(() => source.upsert(segment))
  act(() => source.upsert({...segment,text:'请确认预算'}))
  expect(screen.getByText('请确认预算')).toBeTruthy()
  expect(shell).not.toHaveBeenCalled()
  act(() => source.upsert({...segment,text:'请确认预算。',isFinal:true}))
  expect(screen.getByText('保存可能')).toBeTruthy()
  expect(shell).toHaveBeenCalledTimes(1)
})
