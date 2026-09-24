import type { Lang, MeetingBrief, TranscriptSegment } from '@shared/types'
import { config } from '../../config'
import type { Llm } from '../llm'
import type { MinutesDetail } from '@shared/minutesDetail'
import { DetailedMinutesGenerator, MinutesGenerationCache, renderDocument, sourceComment, toStructuredMinutes, type MinutesGenerationOptions } from './DetailedMinutesGenerator'
import type { StructuredMinutes } from '@shared/minutesStructured'
import { LocalMinutesFinalizer } from './LocalMinutesFinalizer'
import { buildRoster } from '@shared/minutesV2/roster'
import { replaceInternalSpeakerIds } from '@shared/minutesV2/invariants'

const labels: Record<Lang, [string, string, string]> = {
  ja: ['会議全体の整理', '最終整理は一部未完了です。議題別の詳細と文字起こしを確認してください。', '原文と照合した変更・論点'],
  en: ['Meeting synthesis', 'Final editing is incomplete. See topic details and the transcript.', 'Source-checked changes and issues'],
  zh: ['会议整体整理', '最终整理尚未全部完成。请查看各议题详情和文字记录。', '经原文核对的变更与议题'],
  ko: ['회의 전체 정리', '최종 정리가 일부 미완료입니다. 주제별 상세 내용과 대화 기록을 확인하세요.', '원문으로 확인한 변경 및 쟁점'],
  es: ['Síntesis de la reunión', 'La edición final está incompleta. Consulte los detalles y la transcripción.', 'Cambios y cuestiones contrastados'],
  fr: ['Synthèse de la réunion', 'La révision finale est incomplète. Consultez les détails et la transcription.', 'Changements et questions vérifiés'],
  de: ['Gesamtüberblick', 'Die abschließende Bearbeitung ist unvollständig. Siehe Details und Transkript.', 'Anhand der Quelle geprüfte Änderungen'],
  pt: ['Síntese da reunião', 'A revisão final está incompleta. Consulte os detalhes e a transcrição.', 'Alterações e questões verificadas'],
  hi: ['बैठक का समग्र सार', 'अंतिम संपादन अधूरा है। विषयों का विवरण और प्रतिलेख देखें।', 'मूल पाठ से सत्यापित बदलाव और मुद्दे'],
  id: ['Rangkuman rapat', 'Penyuntingan akhir belum selesai. Lihat rincian topik dan transkrip.', 'Perubahan dan masalah yang diverifikasi'],
  vi: ['Tổng hợp cuộc họp', 'Biên tập cuối chưa hoàn tất. Xem chi tiết chủ đề và bản chép lời.', 'Thay đổi và vấn đề đã đối chiếu'],
  ar: ['خلاصة الاجتماع', 'التحرير النهائي غير مكتمل. راجع تفاصيل المواضيع والنص الأصلي.', 'التغييرات والقضايا التي تم التحقق منها']
}

/** Saved local minutes add final editing to the same source summaries used by Live. */
export class MinutesGenerator {
  private readonly generator: DetailedMinutesGenerator
  private readonly cache: MinutesGenerationCache

  constructor(private llm: Llm, private readonly options: MinutesGenerationOptions = {}) {
    this.cache = options.cache ?? new MinutesGenerationCache()
    this.generator = new DetailedMinutesGenerator(llm, { ...options, cache: this.cache })
  }

  async generate(segments: TranscriptSegment[], brief: MeetingBrief, lang: Lang,
    detail: MinutesDetail = 'standard'): Promise<string> {
    return (await this.generateWithStructure(segments, brief, lang, detail)).markdown
  }

  /** S74-1: Markdown と構造化議事録を同じ 1 回の生成から返す(停止時に二度生成しない) */
  async generateWithStructure(segments: TranscriptSegment[], brief: MeetingBrief, lang: Lang,
    detail: MinutesDetail = 'standard'): Promise<{ markdown: string; structured: StructuredMinutes }> {
    const result = await this.generateRaw(segments, brief, lang, detail)
    // S5-3 v2 / MINUTES-REBUILD §1: 停止時の自動議事録でも本文の内部話者 ID(S? 等)を表示名へ置き換える
    const roster = buildRoster([...new Set(segments.map((segment) => segment.speaker))], null)
    return { ...result, markdown: replaceInternalSpeakerIds(result.markdown, roster) }
  }

  private async generateRaw(segments: TranscriptSegment[], brief: MeetingBrief, lang: Lang,
    detail: MinutesDetail): Promise<{ markdown: string; structured: StructuredMinutes }> {
    // M2(監査 2026-09-24): cloud も必ず終端させる(旧: 期限なし。応答しない provider で議事録が残らなかった)
    if (!this.llm.local) return this.generator.generateStructured(segments, brief, lang, detail, { budget: config.liveMinutes.finalCloudBudget })
    const deadlineMs = Date.now() + config.liveMinutes.finalTotalBudgetMs
    const snapshot = structuredClone(brief)
    // Complete source summaries first; editing uses the same deadline's remaining time.
    const { document, evidence } = await this.generator.generateDocument(segments, snapshot, lang, { deadlineMs })
    const structured = toStructuredMinutes(document, evidence)
    if (!document.evidenceCount) return { markdown: await this.generator.generate([], snapshot, lang, detail), structured }
    const edit = await new LocalMinutesFinalizer(this.llm, this.cache, { minutesTranslator: this.options.minutesTranslator }).edit(document, evidence, snapshot, lang, { deadlineMs })
    const [title, incomplete, checked] = labels[lang]
    const sourceIds = new Map(evidence.map(e => [e.evidenceId, e]))
    const editorial = [`## ${title}`, '', ...(!edit.complete || document.incompleteEvidenceIds?.length ? [`> ${incomplete}`, ''] : []), edit.overview,
      ...(edit.checks.length ? ['', `### ${checked}`, ...edit.checks.map(c => `- ${c.statement}${sourceComment(c.evidenceIds, sourceIds)}`)] : [])].join('\n')
    return { markdown: `${editorial}\n\n${renderDocument(document, evidence, snapshot, lang, detail)}`, structured }
  }
}
