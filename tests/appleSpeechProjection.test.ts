import { expect, it } from 'vitest'
import { AppleSttEventMapper } from '../src/main/pipeline/stt/appleSpeech'

it('replaces the active fast draft when its refined audio start changes', () => {
  const mapper = new AppleSttEventMapper('en')
  mapper.map({type:'partial',stream:'fast',text:'Old amount. Next topic.',startMs:0,endMs:2100})
  const refined = mapper.map({type:'partial',stream:'fast',text:'Revised amount. Next topic.',startMs:120,endMs:2200})
  expect(refined).toEqual([
    expect.objectContaining({isFinal:false,text:'Revised amount. Next topic.'})
  ])
})

it('publishes natural accurate finals after a fast final refines the volatile start', () => {
  const mapper = new AppleSttEventMapper('en')
  mapper.map({type:'partial',stream:'fast',text:'Wrong amount. Next topic.',startMs:0,endMs:2500})
  expect(mapper.map({type:'final',stream:'accurate',text:'Correct amount.',startMs:120,endMs:1500,
    contentEndMs:1400})).toEqual([])
  const events = mapper.map({type:'final',stream:'fast',text:'Wrong amount. Next topic.',startMs:120,endMs:2600,
    tokens:[{text:'Wrong amount.',startMs:120,endMs:1400},{text:' Next topic.',startMs:1600,endMs:2400}]})
  expect(events).toEqual([
    expect.objectContaining({utteranceId:'apple-0',isFinal:true,text:'Correct amount.'}),
    expect.objectContaining({utteranceId:'apple-1',isFinal:false,text:'Next topic.'})
  ])
  const next = mapper.map({type:'final',stream:'accurate',text:'Next topic.',startMs:1500,endMs:2600,
    contentEndMs:2400})
  expect(next).toEqual([
    expect.objectContaining({utteranceId:'apple-1',isFinal:true,text:'Next topic.'})
  ])
  expect(mapper.finish()).toEqual([])
})

it('releases implicitly finalized coarse chunks once accurate results cover them, without waiting for EOF', () => {
  const mapper = new AppleSttEventMapper('en')
  mapper.map({type:'partial',stream:'fast',text:'Wrong amount. Next topic.',startMs:0,endMs:2000,
    finalizedThroughMs:0})
  expect(mapper.map({type:'final',stream:'accurate',text:'Correct amount.',startMs:0,endMs:1000,
    contentEndMs:900})).toEqual([])
  const draft = mapper.map({type:'partial',stream:'fast',text:'Unfinished tail',startMs:2000,endMs:2600,
    finalizedThroughMs:2000})
  expect(draft).toEqual([
    expect.objectContaining({isFinal:false,text:'Wrong amount. Next topic. Unfinished tail'})
  ])
  // No fast final is required by SpeechModuleResult's finalization contract.
  // The second accurate result covers the whole coarse chunk: release both now.
  const released = mapper.map({type:'final',stream:'accurate',text:'Next topic.',startMs:1000,endMs:2000,
    contentEndMs:1900})
  expect(released).toEqual([
    expect.objectContaining({utteranceId:'apple-0',isFinal:true,text:'Correct amount.'}),
    expect.objectContaining({utteranceId:'apple-1',isFinal:true,text:'Next topic.'}),
    expect.objectContaining({utteranceId:'apple-2',isFinal:false,text:'Unfinished tail'})
  ])
  expect(mapper.finish()).toEqual([])
})

it('consumes finalization progress even when the fast result has no text', () => {
  const mapper = new AppleSttEventMapper('en')
  mapper.map({type:'partial',stream:'fast',text:'Wrong amount.',startMs:0,endMs:1000,finalizedThroughMs:0})
  expect(mapper.map({type:'final',stream:'accurate',text:'Correct amount.',startMs:0,endMs:1000,
    contentEndMs:900})).toEqual([])
  expect(mapper.map({type:'final',stream:'fast',text:'',startMs:1000,endMs:1000,finalizedThroughMs:1000}))
    .toEqual([expect.objectContaining({isFinal:true,text:'Correct amount.'})])
})

it('removes a coarse silence suffix only after both streams have finalized through it', () => {
  const mapper = new AppleSttEventMapper('en')
  mapper.map({type:'partial',stream:'fast',text:'Wrong amount.',startMs:0,endMs:9700,finalizedThroughMs:0})
  mapper.map({type:'partial',stream:'fast',text:'',startMs:10000,endMs:11000,finalizedThroughMs:10000})
  expect(mapper.map({type:'final',stream:'accurate',text:'Correct amount.',startMs:0,endMs:9120,
    contentEndMs:9000,finalizedThroughMs:10000})).toEqual([
    expect.objectContaining({utteranceId:'apple-0',text:'Correct amount.',isFinal:true,endMs:9120})
  ])
  expect(mapper.finish()).toEqual([])
})

it('uses an empty accurate result to release a known final without inventing transcript text', () => {
  const mapper = new AppleSttEventMapper('en')
  mapper.map({type:'partial',stream:'fast',text:'Wrong amount.',startMs:0,endMs:9700,finalizedThroughMs:0})
  mapper.map({type:'partial',stream:'fast',text:'',startMs:10000,endMs:11000,finalizedThroughMs:10000})
  expect(mapper.map({type:'final',stream:'accurate',text:'Correct amount.',startMs:0,endMs:9120,
    contentEndMs:9000,finalizedThroughMs:9120})).toEqual([])
  expect(mapper.map({type:'final',stream:'accurate',text:'',startMs:9700,endMs:10000,
    finalizedThroughMs:10000})).toEqual([
    expect.objectContaining({text:'Correct amount.',isFinal:true,endMs:9120})
  ])
})

it('cuts only the finalized coarse padding and preserves the new volatile tail', () => {
  const mapper = new AppleSttEventMapper('en')
  mapper.map({type:'partial',stream:'fast',text:'Wrong amount.',startMs:0,endMs:9700,finalizedThroughMs:0})
  mapper.map({type:'partial',stream:'fast',text:'Do not cancel',startMs:9700,endMs:12000,
    finalizedThroughMs:10000})
  expect(mapper.map({type:'final',stream:'accurate',text:'Correct amount.',startMs:0,endMs:9120,
    contentEndMs:9000,finalizedThroughMs:10000})).toEqual([
    expect.objectContaining({utteranceId:'apple-0',text:'Correct amount.',isFinal:true,endMs:9120}),
    expect.objectContaining({utteranceId:'apple-1',text:'Do not cancel',isFinal:false,startMs:9700})
  ])
})

it('does not treat a queued accurate utterance as an empty gap while waiting for fast coverage', () => {
  const mapper = new AppleSttEventMapper('en')
  mapper.map({type:'partial',stream:'fast',text:'Wrong amount. Do not',startMs:0,endMs:9700,
    finalizedThroughMs:0})
  mapper.map({type:'partial',stream:'fast',text:'',startMs:10000,endMs:12000,finalizedThroughMs:10000})
  expect(mapper.map({type:'final',stream:'accurate',text:'Correct amount.',startMs:0,endMs:9120,
    contentEndMs:9000,finalizedThroughMs:9120})).toEqual([])
  expect(mapper.map({type:'final',stream:'accurate',text:'Do not cancel.',startMs:9120,endMs:11500,
    contentEndMs:11000,finalizedThroughMs:11500})).toEqual([])
  const released = mapper.map({type:'final',stream:'fast',text:'',startMs:11500,endMs:11500,
    finalizedThroughMs:11500})
  expect(released).toEqual([
    expect.objectContaining({utteranceId:'apple-0',text:'Correct amount.',isFinal:true}),
    expect.objectContaining({utteranceId:'apple-1',text:'Do not cancel.',isFinal:true})
  ])
})

it('does not leave the tail word of a committed utterance as a new draft (S62-3: "you." row)', () => {
  const mapper = new AppleSttEventMapper('en')
  mapper.map({type:'final',stream:'fast',text:'Okay, thank you.',startMs:28320,endMs:30840,finalizedThroughMs:30840,
    tokens:[{text:'Okay,',startMs:28320,endMs:29880},{text:' thank',startMs:29880,endMs:30120},{text:' you.',startMs:30120,endMs:30840}]})
  const committed = mapper.map({type:'final',stream:'accurate',text:'Okay, thank you.',startMs:28320,endMs:30480,
    contentEndMs:30420,finalizedThroughMs:30480})
  expect(committed).toEqual([expect.objectContaining({isFinal:true,text:'Okay, thank you.'})])
})
