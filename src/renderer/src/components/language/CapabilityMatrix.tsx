import type { LanguageCatalog, LanguageMode, LanguagePath } from '@shared/languageProfile'
import { LANGUAGE_MODE_LABEL } from './copy'

const PATH_LABEL: Record<LanguagePath, string> = {
  local: 'ローカル',
  direct: 'クラウド（直接）',
  relay: 'クラウド（リレー）'
}

export function CapabilityMatrix({
  source,
  target,
  catalog
}: {
  source: string
  target: string
  catalog: LanguageCatalog
}): React.JSX.Element {
  const label = (id: string): string => catalog.listed.find((language) => language.id === id)?.labelJa ?? id
  const modes: LanguageMode[] = ['listen', 'consecutive', 'simultaneous']
  const paths: LanguagePath[] = ['local', 'direct', 'relay']
  return (
    <div className="capability-matrix-scroll" tabIndex={0}>
      <table>
        <caption>{label(source)}と{label(target)}の利用可能な処理</caption>
        <thead>
          <tr>
            <th scope="col">機能</th>
            {paths.map((path) => <th key={path} scope="col">{PATH_LABEL[path]}</th>)}
          </tr>
        </thead>
        <tbody>
          {modes.map((mode) => (
            <tr key={mode}>
              <th scope="row">{LANGUAGE_MODE_LABEL[mode]}</th>
              {paths.map((path) => {
                const forward = catalog.capabilities.find((row) => row.source === source && row.target === target && row.mode === mode && row.path === path)
                const reverse = catalog.capabilities.find((row) => row.source === target && row.target === source && row.mode === mode && row.path === path)
                const copy =
                  forward?.status === 'business_verified' && reverse?.status === 'business_verified'
                    ? '✓ ビジネス品質確認済み'
                    : forward && reverse
                      ? '利用可能'
                      : '現在利用できません'
                return <td key={path} tabIndex={-1} aria-label={`${LANGUAGE_MODE_LABEL[mode]}、${PATH_LABEL[path]}、${copy}`}>{copy}</td>
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
