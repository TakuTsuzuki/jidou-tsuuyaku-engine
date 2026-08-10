import { describe, expect, it } from 'vitest'
import {
  containment,
  judgeMeCandidate,
  judgeRemoteCandidate,
  LogArbiter,
  textNgrams,
  type ArbiterConfig,
  type ArbiterHistory
} from '@shared/logArbiter'

const cfg: ArbiterConfig = {
  windowMs: 30_000,
  containmentThreshold: 0.55,
  aiOutTailMs: 8_000,
  remoteActiveMs: 10_000
}

const emptyHistory = (): ArbiterHistory => ({ spoken: [], remote: [] })

describe('S19-1: LogArbiter調停ルール', () => {
  it('実地再現: 送出訳の細切れエコーを表記差があってもdropする', () => {
    const history = emptyHistory()
    history.spoken.push({
      text: "Um, my name is Taku Tsudzuki, and I have a lovely little daughter and a lovely little wife, and I'm a thirty-three-year-old man living the best days of my life.",
      atMs: 1_000
    })

    expect(
      judgeRemoteCandidate(
        'My name is Taku Suzuki.',
        6_000,
        [{ startMs: 2_000, endMs: 3_000 }],
        history,
        cfg
      )
    ).toBe('drop-echo')
  })

  it('同じ文面でもAI送出時間窓外ならacceptする', () => {
    const history = emptyHistory()
    history.spoken.push({ text: 'My name is Taku Suzuki.', atMs: 1_000 })

    expect(
      judgeRemoteCandidate(
        'My name is Taku Suzuki.',
        12_001,
        [{ startMs: 2_000, endMs: 4_000 }],
        history,
        cfg
      )
    ).toBe('accept')
  })

  it('AI送出時間窓内でも無関係な相手発話はacceptする', () => {
    const history = emptyHistory()
    history.spoken.push({ text: 'We should finalize the budget by Friday.', atMs: 1_000 })

    expect(
      judgeRemoteCandidate(
        'Do you have any pet?',
        5_000,
        [{ startMs: 2_000, endMs: 3_000 }],
        history,
        cfg
      )
    ).toBe('accept')
  })

  it('相手final直後の同文me混入だけをdropする', () => {
    const history = emptyHistory()
    history.remote.push({ text: "Do you have any pets? What's her name?", atMs: 10_000 })

    expect(judgeMeCandidate('Do you have any pets', 12_000, [], history, cfg)).toBe(
      'drop-reverse'
    )
    expect(judgeMeCandidate('I have a dog named Pochi', 12_000, [], history, cfg)).toBe(
      'accept'
    )
    expect(judgeMeCandidate('Do you have any pets', 20_001, [], history, cfg)).toBe('accept')
  })

  it('実地再現(2026-08-10): AI送出窓内の自送出訳セルフエコーme候補をdropする(v3)', () => {
    // 仮想マイク誤解決でAI英語音声がmeマイクとして拾い直され、
    // "Test, test, mic check." のmeセグメントが7連発した実地ケース
    const history = emptyHistory()
    history.spoken.push({ text: 'Uh, test, test, mic check.', atMs: 1_000 })
    const aiOut = [{ startMs: 2_000, endMs: 3_000 }]

    expect(judgeMeCandidate('Test, test, mic check.', 5_000, aiOut, history, cfg)).toBe(
      'drop-echo'
    )
  })

  it('セルフエコーと同文でもAI送出時間窓外のme候補はacceptする(本当に自分で言った場合を守る)', () => {
    const history = emptyHistory()
    history.spoken.push({ text: 'Test, test, mic check.', atMs: 1_000 })
    const aiOut = [{ startMs: 2_000, endMs: 3_000 }]

    // end(3_000)+aiOutTailMs(8_000)=11_000 を超えた候補は窓外
    expect(judgeMeCandidate('Test, test, mic check.', 11_001, aiOut, history, cfg)).toBe(
      'accept'
    )
  })

  it('AI送出窓内でも無関係なme発話はacceptする(同時通訳中の実発話を殺さない)', () => {
    const history = emptyHistory()
    history.spoken.push({ text: 'Uh, test, test, mic check.', atMs: 1_000 })
    const aiOut = [{ startMs: 2_000, endMs: 30_000 }]

    expect(
      judgeMeCandidate('来週のスケジュールを確認します', 5_000, aiOut, history, cfg)
    ).toBe('accept')
    expect(
      judgeMeCandidate('The schedule looks fine to me today.', 5_000, aiOut, history, cfg)
    ).toBe('accept')
  })

  it('AI送出区間が空(=実音声を送っていない)なら、spoken同文のremote候補もacceptする', () => {
    // V11 speaking中シナリオ: フェーズだけspeakingに固定され実際のAI音声送出がない場合、
    // 相手の正当な発話(過去の送出訳と似た文面でも)をエコー扱いで殺してはならない
    const history = emptyHistory()
    history.spoken.push({ text: 'The budget review is scheduled for next Friday.', atMs: 1_000 })

    expect(
      judgeRemoteCandidate(
        'The quarterly budget review is scheduled for next Friday.',
        5_000,
        [],
        history,
        cfg
      )
    ).toBe('accept')
  })

  it('非既定ペア(zh): 中文送出のセルフエコーme候補をdropする', () => {
    const history = emptyHistory()
    history.spoken.push({ text: '测试,测试,麦克风测试。', atMs: 1_000 })
    const aiOut = [{ startMs: 2_000, endMs: 3_000 }]

    expect(judgeMeCandidate('麦克风测试。', 5_000, aiOut, history, cfg)).toBe('drop-echo')
  })

  it('非既定ペア: 中文送出の断片エコーをdropする', () => {
    const history = emptyHistory()
    history.spoken.push({ text: '我叫铃木拓', atMs: 1_000 })

    expect(
      judgeRemoteCandidate(
        '我叫铃木',
        5_000,
        [{ startMs: 2_000, endMs: 3_000 }],
        history,
        cfg
      )
    ).toBe('drop-echo')
  })
})

describe('S19-1: textNgrams/containment境界', () => {
  it('空文字とCJK 1文字は空集合、ラテン1単語は1-gramにする', () => {
    expect(textNgrams('')).toEqual(new Set())
    expect(textNgrams('我')).toEqual(new Set())
    expect(textNgrams(' HELLO! ')).toEqual(new Set(['hello']))
  })

  it('混在文はラテン単語とCJK文字バイグラムの和集合にする', () => {
    expect(textNgrams('Hello, 世界!')).toEqual(new Set(['hello', '世界']))
  })

  it('containmentはcandidate側を分母にし、空集合なら0にする', () => {
    expect(containment(new Set(), new Set(['hello']))).toBe(0)
    expect(containment(new Set(['my', 'name']), new Set(['my', 'name', 'is']))).toBe(1)
    expect(containment(new Set(['my', 'name']), new Set(['my']))).toBe(0.5)
  })
})

describe('S19-4: LogArbiterクラスのjudgeMeはAI送出タイムラインを参照する', () => {
  it('rememberSpoken済みの訳がAI送出窓内にmeへ回り込んだらdrop-echoする', () => {
    const arbiter = new LogArbiter(cfg, () => [{ startMs: 2_000, endMs: 3_000 }])
    arbiter.rememberSpoken('Uh, test, test, mic check.', 1_000)

    expect(arbiter.judgeMe('Test, test, mic check.', 5_000)).toBe('drop-echo')
    expect(arbiter.judgeMe('来週の予定について話します', 5_000)).toBe('accept')
  })
})
