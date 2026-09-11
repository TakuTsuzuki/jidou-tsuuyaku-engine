import { expect, it } from 'vitest'
import { cases, gradeSpeech } from '../scripts/e2e/local-speech-quality-cases'

it.each(cases)('accepts the independently authored known script: $id', fixture => {
  expect(gradeSpeech(fixture, fixture.text).pass).toBe(true)
})

it.each([
  ['en-amount','The amount is one thousand dollars, not one hundred dollars.'],
  ['ja-amount','金額は百万円です。十万円ではありません。'],
  ['en-date-count','The next review is not on Friday. Three people will attend.'],
  ['ja-date-count','次回の確認は金曜日ではありません。参加者は三人です。'],
  ['en-owners','Bob will send the revised agenda tomorrow. Alice will review it on Monday.'],
  ['ja-owners','佐藤さんが明日資料を送ります。田中さんが月曜日に確認します。']
])('rejects changed meaning even when the words and CER remain similar: %s', (id, actual) => {
  expect(gradeSpeech(cases.find(fixture => fixture.id === id)!, actual).pass).toBe(false)
})

it('allows number notation changes without swapping what is affirmed and denied', () => {
  expect(gradeSpeech(cases.find(f=>f.id==='en-amount')!, 'The amount is 100 dollars, not 1,000 dollars.').pass).toBe(true)
  expect(gradeSpeech(cases.find(f=>f.id==='ja-amount')!, '金額は10万円です。100万円ではありません。').pass).toBe(true)
  expect(gradeSpeech(cases.find(f=>f.id==='en-amount')!, 'The amount is $100, not $1000.').pass).toBe(true)
  expect(gradeSpeech(cases.find(f=>f.id==='ja-amount')!, '金額は100,000円です。1,000,000円ではありません。').pass).toBe(true)
})
