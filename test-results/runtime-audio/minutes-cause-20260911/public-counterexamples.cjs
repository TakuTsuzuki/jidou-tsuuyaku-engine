// Public fake-only reproduction of the previously executed in-memory review cases.
// No native helper, application, recording, or external API is used.
// Run from /Users/taku/自動通訳くん/engine:
// /Users/taku/.nvm/versions/node/v20.19.3/bin/node --import tsx test-results/runtime-audio/minutes-cause-20260911/public-counterexamples.cjs
const root = require('node:path').resolve(__dirname, '../../..');
const { DetailedMinutesGenerator, MinutesGenerationCache } = require(root + '/src/main/pipeline/minutes/DetailedMinutesGenerator.ts');
const { LocalMinutesFinalizer } = require(root + '/src/main/pipeline/minutes/LocalMinutesFinalizer.ts');
const brief = { agenda: '', participants: '', myRole: '', glossary: [] };
const source = [
  { id: 'public1', text: 'The budget is not approved.', speaker: 'S1', lang: 'en', isFinal: true, startMs: 0 },
  { id: 'public2', text: 'The launch date is undecided.', speaker: 'S1', lang: 'en', isFinal: true, startMs: 1000 }
];
const section = (summary, ids) => ({ title: '計画', summary, evidenceIds: ids, details: [] });
const wrap = value => ({ choices: [{ message: { content: JSON.stringify(value) } }] });
async function runCase(id, draft, throws) {
  let fm = 0, mt = 0;
  const llm = { local: true, provider: 'public-fake', qualityModel: 'fake', client: { chat: { completions: { create: async () => { fm++; return wrap(draft); } } } } };
  const generator = new DetailedMinutesGenerator(llm, { minutesTranslator: { name: 'public-fake', async *translateStream() { mt++; if (throws) throw new Error('public fake failure'); yield '発売日は未定である。'; } } });
  const result = await generator.generateDocument(source, brief, 'ja', { deadlineMs: Date.now() + 300000 });
  console.log(JSON.stringify({ id, fm, mt, retainedSections: result.document.sections.filter(s => !s.unavailable).length, unavailableIds: result.document.sections.filter(s => s.unavailable).flatMap(s => s.evidenceIds) }));
  return result;
}
(async () => {
  await runCase('one-field-MT-failure', { sections: [section('予算は承認されていない。', ['E1']), section('The launch date is undecided.', ['E2'])] }, true);
  await runCase('invalid-reference-unused-action', { sections: [section('予算は未承認であり、発売日は未定である。', ['E1', 'E2'])], actions: [{ text: 'The team will approve the budget.', evidenceIds: ['UNKNOWN'], speaker: 'S1', owner: 'S1', deadline: '' }] }, false);
  await runCase('coverage-remains-after-one-repair', { sections: [section('予算は承認されていない。', ['E1'])] }, false);
  const valid = await runCase('valid-control', { sections: [section('予算は未承認であり、発売日は未定である。', ['E1', 'E2'])] }, false);
  let calls = 0;
  const llm = { local: true, provider: 'public-fake', qualityModel: 'fake', client: { chat: { completions: { create: async () => { calls++; return wrap({ overview: '予算は未承認であり、発売日は未定である。', checks: [] }); } } } } };
  const document = { ...valid.document, sections: [...valid.document.sections, { title: '未要約の発言', summaries: [], synopses: [], details: [], evidenceIds: ['E3'], unavailable: true }] };
  const edit = await new LocalMinutesFinalizer(llm, new MinutesGenerationCache()).edit(document, valid.evidence, brief, 'ja');
  console.log(JSON.stringify({ id: 'source-unavailable-propagates-to-editor', calls, overviewPresent: !!edit.overview, complete: edit.complete }));

  const checkedDocument = { evidenceCount: 1, sections: [{ title: '発売計画', synopses: [], summaries: ['発売案は撤回された。'], evidenceIds: ['E1'], details: [] }], decisions: [], actions: [], participants: [], questions: [] };
  const evidence = [{ evidenceId: 'E1', segmentId: 'public1', speaker: 'S1', startMs: 0, text: 'The launch plan was withdrawn.' }];
  let fm = 0, mt = 0;
  const checkedLlm = { local: true, qualityModel: 'fake', client: { chat: { completions: { create: async () => { fm++; return wrap({ overview: '発売案は撤回された。', checks: [{ statement: 'The launch plan was withdrawn.', sourceIds: ['N0'] }] }); } } } } };
  const minutesTranslator = { name: 'public-fake', async *translateStream() { mt++; throw new Error('public fake MT failure'); } };
  const result = await new LocalMinutesFinalizer(checkedLlm, new MinutesGenerationCache(), { minutesTranslator }).edit(checkedDocument, evidence, brief, 'ja');
  console.log(JSON.stringify({ id: 'valid-overview-lost-on-check-repair-failure', fm, mt, overviewPresent: !!result.overview, complete: result.complete, sourceSummaryRetained: checkedDocument.sections[0].summaries.length === 1 }));
})().catch(() => { console.error('public-counterexample-run-failed'); process.exitCode = 1; });
