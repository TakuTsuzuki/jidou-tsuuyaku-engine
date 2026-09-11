export const cases = [
  {id:'en-negation',language:'en',text:'We cannot approve this budget. Do not send the contract today.',critical:[/wecannotapprovethisbudget/u,/donotsendthecontracttoday/u]},
  {id:'en-date-count',language:'en',text:'The next review is on Friday. Three people will attend.',critical:[/thenextreviewisonfriday/u,/3peoplewillattend/u]},
  {id:'en-amount',language:'en',text:'The amount is one hundred dollars, not one thousand dollars.',critical:[/theamountis100dollarsnot1000dollars/u]},
  {id:'en-owners',language:'en',text:'Alice will send the revised agenda tomorrow. Bob will review it on Monday.',critical:[/alicewillsendtherevisedagendatomorrow/u,/bobwillreviewitonmonday/u]},
  {id:'ja-negation',language:'ja',text:'この予算は承認しません。契約書は今日は送らないでください。',critical:[/この予算は承認しません/u,/契約書は今日は送らないでください/u]},
  {id:'ja-date-count',language:'ja',text:'次回の確認は金曜日です。参加者は三人です。',critical:[/次回の確認は金曜日です/u,/参加者は3人です/u]},
  {id:'ja-amount',language:'ja',text:'金額は十万円です。百万円ではありません。',critical:[/金額は10万円です100万円ではありません/u]},
  {id:'ja-owners',language:'ja',text:'田中さんが明日資料を送ります。佐藤さんが月曜日に確認します。',critical:[/田中さんが明日資料を送ります/u,/佐藤さんが月曜日に確認します/u]}
] as const
const normalized=(s:string)=>s.normalize('NFKC').toLowerCase()
  .replace(/\$([0-9,]+)/gu,(_,amount:string)=>`${amount.replaceAll(',','')} dollars`)
  .replace(/100,000円/gu,'10万円').replace(/1,000,000円/gu,'100万円')
  .replace(/don't/gu,'do not').replace(/one thousand|1,000/gu,'1000').replace(/one hundred/gu,'100').replace(/three|三/gu,'3')
  .replace(/百万円/gu,'100万円').replace(/十万円/gu,'10万円').replace(/[\p{P}\p{Z}\s]/gu,'')
export function characterError(reference:string,actual:string):number {
  const a=[...normalized(reference)],b=[...normalized(actual)]
  let row=Array.from({length:b.length+1},(_,i)=>i)
  for(let i=1;i<=a.length;i++){
    const next=[i]
    for(let j=1;j<=b.length;j++)next[j]=Math.min(next[j-1]+1,row[j]+1,row[j-1]+Number(a[i-1]!==b[j-1]))
    row=next
  }
  return row[b.length]/Math.max(1,a.length)
}
export function gradeSpeech(fixture: typeof cases[number], actual: string): { pass: boolean; criticalPass: boolean; characterErrorRate: number } {
  const criticalPass=fixture.critical.every(pattern=>pattern.test(normalized(actual)))
  const characterErrorRate=characterError(fixture.text,actual)
  return {pass:criticalPass&&characterErrorRate<=0.12,criticalPass,characterErrorRate}
}
