import type { MyCalendarsView } from '@shared/myCalendars'
import { useUiLanguage } from '../language/UiLanguageProvider'

/**
 * S78-4: 「自分のカレンダー」の選択欄。設定の常設欄と、リンクするときの確認シートで同じ部品を使う。
 * アカウントごとにカレンダーを並べ、委任されたアカウント(他の人のもの)はそれと分かるように示す。
 */
export function MyCalendarsPicker({
  view,
  selected,
  disabled = false,
  onChange
}: {
  view: MyCalendarsView
  selected: readonly string[]
  disabled?: boolean
  onChange: (ids: string[]) => void
}): React.JSX.Element {
  const { text: t } = useUiLanguage()
  if (view.groups.length === 0) {
    return <p className="settings-inline-note" data-my-calendars="empty">{view.authorization === 'fullAccess'
      ? t('このMacにカレンダーが見つかりません。', 'No calendars were found on this Mac.')
      : view.authorization === 'error'
        ? t('カレンダーを読み込めませんでした。設定を開き直してください。', 'Could not load your calendars. Please reopen Settings.')
        : t('カレンダーへのアクセスが許可されていないため、カレンダーを表示できません。', 'Calendars cannot be shown because calendar access is not allowed.')}</p>
  }
  const toggle = (id: string, checked: boolean): void => {
    onChange(checked ? [...selected.filter((value) => value !== id), id] : selected.filter((value) => value !== id))
  }
  return <div className="my-calendars" data-my-calendars="list">
    {view.groups.map((group) => (
      <fieldset key={group.sourceId || group.source} className="my-calendars-account" disabled={disabled}>
        <legend>
          {group.source || t('アカウント名なし', 'Unnamed account')}
          {group.isDelegate && <small> {t('(他の人から委任されたアカウント)', '(delegated by another person)')}</small>}
        </legend>
        {group.calendars.map((calendar) => (
          <label key={calendar.id} className="my-calendars-choice">
            <input
              type="checkbox"
              checked={selected.includes(calendar.id)}
              onChange={(event) => toggle(calendar.id, event.target.checked)}
            />
            {' '}{calendar.title}
          </label>
        ))}
      </fieldset>
    ))}
  </div>
}
