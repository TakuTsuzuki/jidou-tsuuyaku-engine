/** P-09 Personal entry: BYOK direct-provider edition. */
export const EDITION = 'personal' as const
export const BUNDLE_MARKER = 'jido-personal-edition'

/** P-09: preserves the shared bootstrap shape without importing Commercial code. */
export function createCommercialEdition() {
  return {
    install(): void {},
    handleDeepLink(_: string): Promise<void> {
      return Promise.resolve()
    }
  }
}
