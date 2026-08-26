// S16-5: 逐次翻訳(flight直列化・dirty追走・finalize完走INV-3・abort後の再開)
import { describe, expect, it } from 'vitest'
import {
  IncrementalTranslator,
  type TranslateFn
} from '../src/main/pipeline/simul/IncrementalTranslator'

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

async function waitFor(cond: () => boolean, label = ''): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (cond()) return
    await tick()
  }
  throw new Error(`waitFor timeout: ${label}`)
}

/** スクリプト済みfake LLM。scriptsを順に消費し、無くなったら空ストリームを返す */
function makeFakeLlm(): {
  calls: Array<{ system: string; user: string }>
  scripts: Array<() => AsyncIterable<string>>
  translate: TranslateFn
} {
  const calls: Array<{ system: string; user: string }> = []
  const scripts: Array<() => AsyncIterable<string>> = []
  const translate: TranslateFn = (system, user) => {
    calls.push({ system, user })
    const script = scripts.shift()
    return script ? script() : (async function* (): AsyncIterable<string> {})()
  }
  return { calls, scripts, translate }
}

const chunks =
  (...cs: string[]) =>
  async function* (): AsyncIterable<string> {
    for (const c of cs) {
      await tick()
      yield c
    }
  }

function makeTranslator(
  translate: TranslateFn,
  over: Partial<{ minCommitChars: number; debounceMs: number }> = {}
): { translator: IncrementalTranslator; commits: string[]; errors: Error[] } {
  const commits: string[] = []
  const errors: Error[] = []
  const translator = new IncrementalTranslator(
    translate,
    { minCommitChars: over.minCommitChars ?? 6, debounceMs: over.debounceMs ?? 0 },
    {
      onCommit: (delta) => commits.push(delta),
      onError: (err) => errors.push(err)
    },
    { targetLang: 'en', context: '用語集: JIDO=自動' }
  )
  return { translator, commits, errors }
}

describe('S16-5 IncrementalTranslator: 基本フロー', () => {
  it('minCommitChars以上のソースでフライトし、文境界単位でdstへ昇格する', async () => {
    const fake = makeFakeLlm()
    fake.scripts.push(chunks('Hello, ', 'everyone. Wea')) // 末尾は文未満
    const { translator, commits } = makeTranslator(fake.translate)

    translator.addSource('こんにちは、皆さん。天気')
    await waitFor(() => commits.length > 0, 'first commit')

    // 文境界(.)までのみ昇格。未完の"Wea"はcontinueモードでは捨てられる
    expect(commits).toEqual(['Hello, everyone.'])
    expect(translator.dstCommitted).toBe('Hello, everyone.')
    expect(fake.calls[0].user).toContain('<source>こんにちは、皆さん。天気</source>')
    expect(fake.calls[0].user).toContain('<committed_translation></committed_translation>')
    expect(fake.calls[0].user).toContain('<mode>continue</mode>')
    // S30-1: 可変contextはsystemでなくuser側(<context>)。systemは固定規則のみ
    // (Apple FMがinstructions内の日英混在用語集で言語判定に失敗する実測への対処)
    expect(fake.calls[0].user).toContain('<context>用語集: JIDO=自動</context>')
    expect(fake.calls[0].system).not.toContain('JIDO=自動')
    translator.close()
  })

  it('minCommitChars未満ではフライトしない', async () => {
    const fake = makeFakeLlm()
    const { translator } = makeTranslator(fake.translate, { minCommitChars: 100 })
    translator.addSource('短い')
    await tick()
    await tick()
    expect(fake.calls.length).toBe(0)
    translator.close()
  })

  it('全角？までの訳をストリーム完了前にdstへ昇格する', async () => {
    const fake = makeFakeLlm()
    fake.scripts.push(chunks('準備はできましたか？', 'まだ未完'))
    const { translator, commits } = makeTranslator(fake.translate)

    translator.addSource('準備状況を確認します。')
    await waitFor(() => commits.length > 0, 'full-width question mark commit')

    expect(commits).toEqual(['準備はできましたか？'])
    expect(translator.dstCommitted).toBe('準備はできましたか？')
    translator.close()
  })

  // CORE-5: 非既定言語でも同じ終端集合を使う
  it('koの半角?までを同じ文末としてdstへ昇格する', async () => {
    const fake = makeFakeLlm()
    fake.scripts.push(chunks('준비됐어요?', ' 아직 미완성'))
    const { translator, commits } = makeTranslator(fake.translate)

    translator.addSource('준비 상태를 확인합니다.')
    await waitFor(() => commits.length > 0, 'ko question mark commit')

    expect(commits).toEqual(['준비됐어요?'])
    expect(translator.dstCommitted).toBe('준비됐어요?')
    translator.close()
  })
})

describe('S16-5 IncrementalTranslator: flight直列化とdirty追走', () => {
  it('実行中の新コミットは並行フライトせず、完了後1回だけ追走する', async () => {
    const fake = makeFakeLlm()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    fake.scripts.push(async function* (): AsyncIterable<string> {
      await gate
      yield 'First sentence.'
    })
    fake.scripts.push(chunks(' Second sentence.'))
    const { translator, commits } = makeTranslator(fake.translate)

    translator.addSource('最初のソースです。')
    await waitFor(() => fake.calls.length === 1, 'flight1 start')

    // フライト実行中に届いた新コミット×2 → 並行フライトは始まらない
    translator.addSource('追加その一。')
    translator.addSource('追加その二。')
    await tick()
    expect(fake.calls.length).toBe(1)

    release()
    await waitFor(() => commits.length >= 2, 'follow-up commit')

    // 追走はまとめて1回だけ(合計2フライト)。userには全ソースが載る
    expect(fake.calls.length).toBe(2)
    expect(fake.calls[1].user).toContain('最初のソースです。追加その一。追加その二。')
    expect(fake.calls[1].user).toContain('<committed_translation>First sentence.</committed_translation>')
    expect(translator.dstCommitted).toBe('First sentence. Second sentence.')
    translator.close()
  })
})

describe('S16-5 IncrementalTranslator: finalize完走(INV-3)', () => {
  it('finalizeは閾値未満のソースでも実行し、文末なしの残りも昇格して完走する', async () => {
    const fake = makeFakeLlm()
    fake.scripts.push(chunks('訳の', '断片')) // 文末記号なし
    const { translator, commits } = makeTranslator(fake.translate, { minCommitChars: 100 })

    translator.addSource('ソース')
    await translator.finalize()

    expect(fake.calls.length).toBe(1)
    expect(fake.calls[0].user).toContain('<mode>finalize</mode>')
    expect(commits).toEqual(['訳の断片'])
    expect(translator.dstCommitted).toBe('訳の断片')
    translator.close()
  })

  it('フライト実行中にfinalizeされたら、完了後にfinalizeフライトまで完走する', async () => {
    const fake = makeFakeLlm()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    fake.scripts.push(async function* (): AsyncIterable<string> {
      await gate
      yield 'First.'
    })
    fake.scripts.push(chunks(' Tail without period'))
    const { translator } = makeTranslator(fake.translate)

    translator.addSource('最初のソースです。')
    await waitFor(() => fake.calls.length === 1, 'flight1 start')
    const done = translator.finalize()
    release()
    await done

    expect(fake.calls.length).toBe(2)
    expect(fake.calls[1].user).toContain('<mode>finalize</mode>')
    expect(translator.dstCommitted).toBe('First. Tail without period')
    translator.close()
  })
})

describe('S16-5 IncrementalTranslator: abort後の再開', () => {
  it('確定訳の書き換えを検出したらdstを変えずフライトを破棄し、再フライトで回復する', async () => {
    const fake = makeFakeLlm()
    fake.scripts.push(chunks('確定済みの訳です。'))
    const { translator, commits, errors } = makeTranslator(fake.translate)

    translator.addSource('ソースその一です。')
    await waitFor(() => commits.length === 1, 'flight1')
    expect(translator.dstCommitted).toBe('確定済みの訳です。')

    // 2回目: LLMが確定訳を書き換える出力 → abort → 3回目で正しい続き
    fake.scripts.push(chunks('確定済みの誤訳を出す'))
    fake.scripts.push(chunks('そして続きです。'))
    translator.addSource('ソースその二です。')
    await waitFor(() => commits.length === 2, 'recovery commit')

    expect(errors.length).toBe(1)
    expect(errors[0].message).toContain('abort')
    expect(commits).toEqual(['確定済みの訳です。', 'そして続きです。'])
    expect(translator.dstCommitted).toBe('確定済みの訳です。そして続きです。')
    expect(fake.calls.length).toBe(3)
    translator.close()
  })

  it('連続失敗はフライトループを打ち切る(無限リトライしない)', async () => {
    const fake = makeFakeLlm()
    const boom = () =>
      // eslint-disable-next-line require-yield
      (async function* (): AsyncIterable<string> {
        await tick()
        throw new Error('network down')
      })()
    fake.scripts.push(boom, boom, boom, boom, boom)
    const { translator, errors } = makeTranslator(fake.translate)

    translator.addSource('ソースです、長さは十分。')
    await waitFor(() => errors.length >= 3, 'errors')
    await tick()
    await tick()
    expect(fake.calls.length).toBe(3) // 3連続失敗で打ち切り
    translator.close()
  })
})

describe('S30-1 stripTagJunk(小型FMのタグ漏れ除去)', () => {
  it('完成タグと末尾の未完タグを除去し、訳文本文は保持する', async () => {
    const { stripTagJunk } = await import('../src/main/pipeline/simul/IncrementalTranslator')
    expect(stripTagJunk('<committed_translation>Next Friday.</committed_translation>')).toBe(
      'Next Friday.'
    )
    expect(stripTagJunk('Hello world. <mo')).toBe('Hello world. ')
    expect(stripTagJunk('Plain translation text.')).toBe('Plain translation text.')
    // 数式等の不等号(タグ形でない)は保持する
    expect(stripTagJunk('a < b and c > d')).toBe('a < b and c > d')
  })
})
