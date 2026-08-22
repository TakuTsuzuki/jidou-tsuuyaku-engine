/**
 * UI parity runs must stay deterministic and I/O-free. Other E2E runs are
 * allowed to exercise the real macOS audio path; using the broad JIDO_E2E
 * flag here previously made a button-driven runtime smoke silently audio-less.
 */
export function shouldStartSystemAudioTap(
  tapActive: boolean,
  languageUiParityRun: boolean
): boolean {
  return !tapActive && !languageUiParityRun
}
