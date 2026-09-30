// S73: macOS カレンダー(EventKit)ヘルパー。会議ノートを「自動通訳くん」カレンダーの予定として残す。
//
// 方針(docs/design/CALENDAR-SYNC-2026-09-21.md):
//   - 予定は選択した書き込み可能カレンダー内だけを更新・削除する。
//     calendarId 未指定は互換のアプリ所有カレンダー(title 固定)。
//   - Google / iCloud / Exchange は macOS にアカウント登録済みなら EventKit 越しに同じに見える。
//     直結 API は持たない。
//   - 方針(題名の借用・本文の切り詰め)は TS 側の純関数が持ち、ここは事実の読み書きだけ。
//
// プロトコル(1 コマンド = 1 プロセス。JSON は stdin 1 本、stdout 1 行):
//   calendar-apple status
//     → {"authorization":"fullAccess"|"writeOnly"|"denied"|"restricted"|"notDetermined"}
//   calendar-apple request-contacts-access
//     → {"granted":true,"authorization":"authorized"}  (S74-8: 出席者の表示名をメールから引くため。notDetermined ならダイアログ)
//   calendar-apple contact-names stdin {"emails":[".."]}
//     → {"authorization":"authorized"|..,"names":{"a@example.com":"川上 太郎"}}  (許可が無ければ names は空。ダイアログは出さない)
//   calendar-apple request-access
//     → {"granted":true,"authorization":"fullAccess"}  (notDetermined なら OS の許可ダイアログを出す)
//   calendar-apple calendars
//     → {"calendars":[{"id":"..","title":"..","sourceId":"..","source":"..","sourceType":"calDAV",
//                      "isDelegate":false,"allowsContentModifications":true,"isSubscribed":false,
//                      "isDefault":false,"type":"calDAV"}]}
//     S78: 読み取り専用・委任も含む全イベントカレンダー。「自分のカレンダー」の選択と書き込み先の一覧の材料
//     (どれを使うかは TS 側が決める)。isDelegate = 他の利用者から委任されたアカウント(EKSource.isDelegate)
//   calendar-apple create-calendar stdin {"title":"自動通訳くん","colorHex":"#2AA7A0"} → {"calendarId":".."}
//   calendar-apple overlapping   stdin {"startMs":..,"endMs":..,"calendarIds":[".."],"excludeEventIds":[".."]}
//     → {"events":[{"eventId":"..","calendarId":"..","title":"..","startMs":..,"endMs":..,"calendar":"..","allDay":false,
//                    "canceled":false,"availability":"busy","url":"..","notes":"..","ownerEmail":"..",
//                    "attendees":[{"name":"..","email":"..","isCurrentUser":false,"isOrganizer":false,
//                                  "type":"person","status":"accepted"}]}]}
//     S78: 読むのは calendarIds のカレンダーだけ(利用者が「自分のカレンダー」に選んだもの)。
//     一致するカレンダーが無ければ何も読まない(EventKit の calendars: nil は全カレンダーの意味なので渡さない)
//   calendar-apple upsert        stdin {"eventId":".."|null,"calendarId":"..","title":"..","startMs":..,
//                                       "endMs":..,"notes":"..","url":".."|null}
//     → {"eventId":"..","calendar":"..","created":true}
//   calendar-apple delete        stdin {"eventId":".."}
//     → {"deleted":true}
//   失敗: stdout {"error":"<code>","message":".."} + exit 1。code は
//     access_denied / invalid_input / calendar_unavailable / save_failed / not_found

import Contacts
import EventKit
import Foundation
import CoreGraphics

// build-native-calendar-apple.mjs がビルド用 copy だけに exact source SHA を埋め込む。
private let compiledCalendarAppleSourceSha256 = "__CALENDAR_APPLE_SOURCE_SHA256__"
private let calendarAppleBehaviorMarker = "jido.native.calendar-apple.lineage.v1"

func emitLine(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object),
        let line = String(data: data, encoding: .utf8) else { return }
  FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
}

func fail(_ code: String, _ message: String) -> Never {
  emitLine(["error": code, "message": message])
  exit(1)
}

func readInput() -> [String: Any] {
  let data = FileHandle.standardInput.readDataToEndOfFile()
  guard !data.isEmpty,
        let object = try? JSONSerialization.jsonObject(with: data),
        let dict = object as? [String: Any] else {
    fail("invalid_input", "stdin must be one JSON object")
  }
  return dict
}

func millis(_ value: Any?) -> Double? {
  if let number = value as? NSNumber { return number.doubleValue }
  return nil
}

func date(fromMs value: Any?) -> Date? {
  guard let ms = millis(value), ms.isFinite else { return nil }
  return Date(timeIntervalSince1970: ms / 1000)
}

func ms(_ date: Date) -> Double {
  (date.timeIntervalSince1970 * 1000).rounded()
}

func authorizationLabel(_ status: EKAuthorizationStatus) -> String {
  switch status {
  case .fullAccess: return "fullAccess"
  case .writeOnly: return "writeOnly"
  case .denied: return "denied"
  case .restricted: return "restricted"
  case .notDetermined: return "notDetermined"
  @unknown default: return "unknown"
  }
}

let store = EKEventStore()

/// 許可ダイアログはプロセス外(tccd)が出す。callback は任意 queue なので main run loop を回して待つ。
func requestFullAccess() -> (granted: Bool, status: EKAuthorizationStatus) {
  var done = false
  var granted = false
  store.requestFullAccessToEvents { ok, _ in
    granted = ok
    done = true
  }
  while !done {
    RunLoop.main.run(mode: .default, before: Date(timeIntervalSinceNow: 0.1))
  }
  return (granted, EKEventStore.authorizationStatus(for: .event))
}

/// 読み書きに fullAccess が要る。許可 prompt は request-access だけが所有する。
func ensureFullAccess() {
  let status = EKEventStore.authorizationStatus(for: .event)
  if status != .fullAccess {
    fail("access_denied", "calendar access is \(authorizationLabel(status))")
  }
}

func sourceTypeLabel(_ sourceType: EKSourceType) -> String {
  switch sourceType {
  case .local: return "local"
  case .calDAV: return "calDAV"
  case .exchange: return "exchange"
  case .mobileMe: return "mobileMe"
  case .subscribed: return "subscribed"
  case .birthdays: return "birthdays"
  @unknown default: return "other"
  }
}

/// calendarId は EventKit の一意 ID。明示された場合は title へ縮退しない。
func writableCalendar(id: String) -> EKCalendar {
  // S78-5: 他の利用者から委任されたアカウントのカレンダーには書かない(議事録がその人のアカウントへ同期する)
  guard let calendar = store.calendars(for: .event).first(where: {
    $0.calendarIdentifier == id && $0.allowsContentModifications && !($0.source?.isDelegate ?? false)
  }) else {
    fail("calendar_unavailable", "calendar is missing or read-only")
  }
  return calendar
}

/// アプリ所有カレンダー。無ければ既定 source → iCloud → ローカルの順で作る
/// (Google の CalDAV は新規カレンダー作成を拒むため順に試す)。
func color(hex: String) -> CGColor? {
  let value = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
  guard value.count == 6, let rgb = UInt32(value, radix: 16) else { return nil }
  return CGColor(
    red: CGFloat((rgb >> 16) & 0xff) / 255,
    green: CGFloat((rgb >> 8) & 0xff) / 255,
    blue: CGFloat(rgb & 0xff) / 255,
    alpha: 1
  )
}

func createCalendar(title: String, colorHex: String?) -> EKCalendar {
  var candidates: [EKSource] = []
  if let source = store.defaultCalendarForNewEvents?.source { candidates.append(source) }
  candidates.append(contentsOf: store.sources.filter {
    $0.sourceType == .calDAV && $0.title.localizedCaseInsensitiveContains("icloud")
  })
  candidates.append(contentsOf: store.sources.filter { $0.sourceType == .local })
  var seen = Set<String>()
  // S78: 他の利用者から委任されたアカウントには作らない(議事録がその人のアカウントへ同期する)
  for source in candidates where !seen.contains(source.sourceIdentifier) && !source.isDelegate {
    seen.insert(source.sourceIdentifier)
    let calendar = EKCalendar(for: .event, eventStore: store)
    calendar.title = title
    calendar.source = source
    if let colorHex {
      guard let calendarColor = color(hex: colorHex) else {
        fail("invalid_input", "colorHex must be #RRGGBB")
      }
      calendar.cgColor = calendarColor
    }
    do {
      try store.saveCalendar(calendar, commit: true)
      return calendar
    } catch {
      continue
    }
  }
  fail("calendar_unavailable", "could not create calendar \"\(title)\" in any source")
}

func runCreateCalendar() {
  let input = readInput()
  guard let title = input["title"] as? String, !title.isEmpty else {
    fail("invalid_input", "title required")
  }
  var colorHex: String?
  if input["colorHex"] != nil {
    guard let value = input["colorHex"] as? String else {
      fail("invalid_input", "colorHex must be #RRGGBB")
    }
    colorHex = value
  }
  ensureFullAccess()
  let calendar = createCalendar(title: title, colorHex: colorHex)
  emitLine(["calendarId": calendar.calendarIdentifier])
}

func runStatus() {
  emitLine(["authorization": authorizationLabel(EKEventStore.authorizationStatus(for: .event))])
}

func contactsAuthorizationLabel(_ status: CNAuthorizationStatus) -> String {
  switch status {
  case .authorized: return "authorized"
  case .denied: return "denied"
  case .restricted: return "restricted"
  case .notDetermined: return "notDetermined"
  @unknown default: return "unknown"
  }
}

let contactStore = CNContactStore()

func runRequestContactsAccess() {
  let status = CNContactStore.authorizationStatus(for: .contacts)
  if status == .notDetermined {
    var done = false
    contactStore.requestAccess(for: .contacts) { _, _ in done = true }
    while !done { RunLoop.main.run(mode: .default, before: Date(timeIntervalSinceNow: 0.1)) }
  }
  let after = CNContactStore.authorizationStatus(for: .contacts)
  emitLine(["granted": after == .authorized, "authorization": contactsAuthorizationLabel(after)])
}

/// 読むだけ。メール完全一致(大文字小文字無視)の連絡先の氏名を返す。見つからないメールは返さない
func runContactNames() {
  let input = readInput()
  let emails = (input["emails"] as? [String] ?? []).prefix(200)
  let status = CNContactStore.authorizationStatus(for: .contacts)
  guard status == .authorized else {
    emitLine(["authorization": contactsAuthorizationLabel(status), "names": [String: String]()])
    return
  }
  let keys: [CNKeyDescriptor] = [CNContactFormatter.descriptorForRequiredKeys(for: .fullName)]
  var names: [String: String] = [:]
  for email in emails {
    let trimmed = email.trimmingCharacters(in: .whitespaces)
    if trimmed.isEmpty { continue }
    let predicate = CNContact.predicateForContacts(matchingEmailAddress: trimmed)
    guard let contact = (try? contactStore.unifiedContacts(matching: predicate, keysToFetch: keys))?.first,
          let name = CNContactFormatter.string(from: contact, style: .fullName),
          !name.trimmingCharacters(in: .whitespaces).isEmpty else { continue }
    names[trimmed.lowercased()] = name
  }
  emitLine(["authorization": contactsAuthorizationLabel(status), "names": names])
}

func runRequestAccess() {
  let status = EKEventStore.authorizationStatus(for: .event)
  if status == .notDetermined {
    let result = requestFullAccess()
    emitLine(["granted": result.granted && result.status == .fullAccess,
              "authorization": authorizationLabel(result.status)])
  } else {
    emitLine(["granted": status == .fullAccess, "authorization": authorizationLabel(status)])
  }
}

func calendarTypeLabel(_ type: EKCalendarType) -> String {
  switch type {
  case .local: return "local"
  case .calDAV: return "calDAV"
  case .exchange: return "exchange"
  case .subscription: return "subscription"
  case .birthday: return "birthday"
  @unknown default: return "other"
  }
}

func runCalendars() {
  guard EKEventStore.authorizationStatus(for: .event) == .fullAccess else {
    fail("access_denied", "calendar access is not granted")
  }
  let defaultId = store.defaultCalendarForNewEvents?.calendarIdentifier
  let calendars = store.calendars(for: .event)
    .map { calendar -> [String: Any] in
      [
        "id": calendar.calendarIdentifier,
        "title": calendar.title,
        "sourceId": calendar.source?.sourceIdentifier ?? "",
        "source": calendar.source?.title ?? "",
        "sourceType": calendar.source.map { sourceTypeLabel($0.sourceType) } ?? "other",
        "isDelegate": calendar.source?.isDelegate ?? false,
        "allowsContentModifications": calendar.allowsContentModifications,
        "isSubscribed": calendar.isSubscribed,
        "isDefault": calendar.calendarIdentifier == defaultId,
        "type": calendarTypeLabel(calendar.type)
      ]
    }
  emitLine(["calendars": calendars])
}

func runOverlapping() {
  let input = readInput()
  guard let start = date(fromMs: input["startMs"]), let end = date(fromMs: input["endMs"]), end > start else {
    fail("invalid_input", "startMs/endMs required and endMs > startMs")
  }
  let excludeIds = Set(input["excludeEventIds"] as? [String] ?? [])
  guard let calendarIds = input["calendarIds"] as? [String] else {
    fail("invalid_input", "calendarIds required")
  }
  ensureFullAccess()
  let wanted = Set(calendarIds)
  let calendars = store.calendars(for: .event).filter { wanted.contains($0.calendarIdentifier) }
  // calendars: nil / [] を渡すと EventKit は全カレンダーを読む。自分のカレンダーが無ければ何も読まない
  guard !calendars.isEmpty else {
    emitLine(["events": [[String: Any]]()])
    return
  }
  let predicate = store.predicateForEvents(withStart: start, end: end, calendars: calendars)
  let events = store.events(matching: predicate)
    .filter { event in
      guard let id = event.eventIdentifier else { return true }
      return !excludeIds.contains(id)
    }
    .map { event -> [String: Any] in
      let organizerUrl = event.organizer?.url.absoluteString.lowercased()
      let attendees = (event.attendees ?? []).map { participant -> [String: Any] in
        let absolute = participant.url.absoluteString
        let email = absolute.lowercased().hasPrefix("mailto:")
          ? String(absolute.dropFirst(7)).removingPercentEncoding ?? String(absolute.dropFirst(7))
          : ""
        let type: String
        switch participant.participantType {
        case .person: type = "person"
        case .room: type = "room"
        case .resource: type = "resource"
        case .group: type = "group"
        default: type = "unknown"
        }
        return [
          "name": participant.name ?? "",
          "email": email,
          "isCurrentUser": participant.isCurrentUser,
          "isOrganizer": organizerUrl != nil && absolute.lowercased() == organizerUrl,
          "type": type,
          "status": participant.participantStatus == .declined ? "declined" : participant.participantStatus == .accepted ? "accepted" : "other"
        ]
      }
      // Google/CalDAV のアカウント source は多くの場合アカウントのメールを題名に持つ(自分の判定に使う)
      let sourceTitle = event.calendar.source?.title ?? ""
      return [
        "eventId": event.eventIdentifier ?? "",
        "calendarId": event.calendar.calendarIdentifier,
        "title": event.title ?? "",
        "startMs": ms(event.startDate),
        "endMs": ms(event.endDate),
        "calendar": event.calendar.title,
        "allDay": event.isAllDay,
        "canceled": event.status == .canceled,
        "availability": event.availability == .free ? "free" : event.availability == .busy ? "busy" : event.availability == .tentative ? "tentative" : event.availability == .unavailable ? "unavailable" : "notSupported",
        "url": event.url?.absoluteString ?? "",
        "notes": event.notes ?? "",
        "ownerEmail": sourceTitle.contains("@") ? sourceTitle : "",
        "attendees": attendees
      ]
    }
  emitLine(["events": events])
}

func runUpsert() {
  let input = readInput()
  guard let title = input["title"] as? String,
        let start = date(fromMs: input["startMs"]), let end = date(fromMs: input["endMs"]), end > start else {
    fail("invalid_input", "title/startMs/endMs required and endMs > startMs")
  }
  ensureFullAccess()
  guard let calendarId = input["calendarId"] as? String, !calendarId.isEmpty else {
    fail("invalid_input", "calendarId required")
  }
  let calendar = writableCalendar(id: calendarId)
  var event: EKEvent
  var created = false
  // 既存 ID が選択カレンダーの予定を指すときだけ更新する。
  if let id = input["eventId"] as? String, !id.isEmpty,
     let existing = store.event(withIdentifier: id),
     existing.calendar.calendarIdentifier == calendar.calendarIdentifier {
    event = existing
  } else {
    event = EKEvent(eventStore: store)
    event.calendar = calendar
    created = true
  }
  event.title = title
  event.startDate = start
  event.endDate = end
  event.isAllDay = false
  event.notes = input["notes"] as? String
  if let url = input["url"] as? String, let parsed = URL(string: url) {
    event.url = parsed
  } else {
    event.url = nil
  }
  do {
    try store.save(event, span: .thisEvent, commit: true)
  } catch {
    fail("save_failed", error.localizedDescription)
  }
  emitLine(["eventId": event.eventIdentifier ?? "", "calendar": calendar.title, "created": created])
}

func runDelete() {
  let input = readInput()
  guard let id = input["eventId"] as? String, !id.isEmpty else {
    fail("invalid_input", "eventId required")
  }
  ensureFullAccess()
  guard let calendarId = input["calendarId"] as? String, !calendarId.isEmpty else {
    fail("invalid_input", "calendarId required")
  }
  let selectedCalendarId = writableCalendar(id: calendarId).calendarIdentifier
  guard let event = store.event(withIdentifier: id) else {
    emitLine(["deleted": false, "reason": "not_found"])
    return
  }
  // 削除も選択カレンダーの予定に限る。
  guard event.calendar.calendarIdentifier == selectedCalendarId else {
    fail("not_found", "event is not in the selected calendar")
  }
  do {
    try store.remove(event, span: .thisEvent, commit: true)
  } catch {
    fail("save_failed", error.localizedDescription)
  }
  emitLine(["deleted": true])
}

let arguments = CommandLine.arguments.dropFirst()
guard let command = arguments.first else {
  fail("invalid_input", "usage: calendar-apple status|request-access|calendars|create-calendar|overlapping|upsert|delete")
}
_ = compiledCalendarAppleSourceSha256
_ = calendarAppleBehaviorMarker
switch command {
case "status": runStatus()
case "request-access": runRequestAccess()
case "request-contacts-access": runRequestContactsAccess()
case "contact-names": runContactNames()
case "calendars": runCalendars()
case "create-calendar": runCreateCalendar()
case "overlapping": runOverlapping()
case "upsert": runUpsert()
case "delete": runDelete()
default: fail("invalid_input", "unknown command \(command)")
}
