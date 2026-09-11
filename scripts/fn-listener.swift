// --shortcut-service: JSON line RPC。通常comboはCarbon排他登録、修飾キー単独だけlisten-only。
// 以下は互換のPTTキー検出モード(CGEventTap, listen-only)。
// 使い方: fn-listener [fn|rcmd|ropt|rctrl](省略時 fn)
// stdout: READY / KEY_DOWN / KEY_UP / KEY_COMBO(対象キー+他キーの同時押し) / ERR_PERMISSION
// 要権限: システム設定 > プライバシーとセキュリティ > 入力監視(またはアクセシビリティ)
// ビルド: swiftc -O scripts/fn-listener.swift -o vendor/bin/fn-listener
import Cocoa
import Carbon

// build-native-fn-listener.mjsがビルド用copyだけにexact source SHAを埋め込む。
private let compiledFnListenerSourceSha256 = "__FN_LISTENER_SOURCE_SHA256__"
private let fnListenerBehaviorMarker = "jido.native.fn-listener.lineage.v1"
if CommandLine.arguments.dropFirst().first == "--source-sha256" {
    print("\(compiledFnListenerSourceSha256) \(fnListenerBehaviorMarker)")
    exit(0)
}

// Known products are inventory candidates, never evidence of an actual conflict.
// Generic KeyboardShortcuts persistence is recognized by its exact schema.
let hotkeyAppCatalog: [(String, String)] = [
    // Bundle IDs verified from installed application metadata on 2026-09-08.
    ("com.electron.aqua-voice", "Aqua Voice"), ("com.anthropic.claudefordesktop", "Claude"),
    ("io.github.imasanari.cmd-eikana", "⌘英かな")
]
let hotkeyAppCandidateNames = ["Raycast", "Alfred", "BetterTouchTool", "Karabiner-Elements", "Aqua Voice", "Claude", "ChatGPT", "superwhisper", "Wispr Flow", "⌘英かな"]
func installedHotkeyApps(_ suffix: String) -> [String: String] {
    if !suffix.isEmpty { return ["org.example.shortcuts" + suffix: "Test Shortcuts", "com.electron.aqua-voice" + suffix: "Aqua Voice"] }
    var apps: [String: String] = [:]
    for (id, name) in hotkeyAppCatalog where NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) != nil { apps[id] = name }
    var urls = NSWorkspace.shared.runningApplications.compactMap { $0.bundleURL }
    for root in [URL(fileURLWithPath: "/Applications"), FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications")] {
        let children = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
        urls += children.filter { $0.pathExtension == "app" }
        for folder in children where folder.pathExtension != "app" {
            urls += ((try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []).filter { $0.pathExtension == "app" }
        }
    }
    for url in urls {
        guard let bundle = Bundle(url: url), let id = bundle.bundleIdentifier,
              !id.hasPrefix("com.apple."), !id.hasPrefix("com.takutsuzuki.") else { continue }
        apps[id] = bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? url.deletingPathExtension().lastPathComponent
    }
    return apps
}

// S60-5: narrowly scoped preference changes, with a write-ahead recovery journal.
// Only verified preference formats; no process termination or key interception.
func manageHotkeyPreferences(_ args: [String]) throws -> [String: Any] {
    let scanning = args[0] == "--scan-hotkeys"
    let restoring = args[0] == "--restore-hotkeys"
    guard args.count == (restoring ? 2 : 3) || args.count == (restoring ? 3 : 4) else {
        throw NSError(domain: "hotkey_arguments", code: 1)
    }
    let journalPath = args[restoring ? 1 : 2]
    let suffix = args.count == (restoring ? 3 : 4) ? args.last! : ""
    guard suffix.isEmpty || suffix.range(of: #"^\.jido-test-[a-zA-Z0-9-]+$"#, options: .regularExpression) != nil else {
        throw NSError(domain: "hotkey_test_domain", code: 1)
    }
    if !restoring && !["fn", "rcmd", "ropt", "rctrl", "none"].contains(args[1]) {
        throw NSError(domain: "hotkey_key", code: 1)
    }
    let url = URL(fileURLWithPath: journalPath)
    let aquaURL = suffix.isEmpty
        ? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Aqua Voice/settings.json")
        : url.deletingLastPathComponent().appendingPathComponent("aqua-settings.json")
    var journal: [[String: Any]] = []
    if !scanning && FileManager.default.fileExists(atPath: journalPath) {
        guard let saved = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]] else {
            throw NSError(domain: "hotkey_backup", code: 1)
        }
        journal = saved
    }
    func saveJournal() throws {
        let data = try JSONSerialization.data(withJSONObject: journal, options: .sortedKeys)
        try data.write(to: url, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: journalPath)
    }
    func read(_ domain: String, _ key: String) -> Any {
        if domain == "AquaVoice87" {
            guard let data = try? Data(contentsOf: aquaURL),
                  let settings = try? JSONSerialization.jsonObject(with: data) as? [String: Any], settings["version"] as? Int == 87 else { return NSNull() }
            let entries = settings["hotkeys"] as? [[String: Any]] ?? []
            return Dictionary(uniqueKeysWithValues: entries.enumerated().map { (String($0.offset), $0.element as Any) })
        }
        CFPreferencesAppSynchronize(domain as CFString)
        return CFPreferencesCopyAppValue(key as CFString, domain as CFString) ?? NSNull()
    }
    func equal(_ a: Any, _ b: Any) -> Bool { (a as AnyObject).isEqual(b) }
    func write(_ domain: String, _ key: String, _ value: Any) throws {
        if domain == "AquaVoice87" {
            let original = try Data(contentsOf: aquaURL)
            guard var settings = try JSONSerialization.jsonObject(with: original) as? [String: Any], settings["version"] as? Int == 87,
                  let entries = value as? [String: Any], let previous = settings["hotkeys"] as? [Any], entries.count == previous.count else {
                throw NSError(domain: "hotkey_aqua_schema", code: 1)
            }
            let ordered = (0..<entries.count).compactMap { entries[String($0)] }
            guard ordered.count == entries.count else { throw NSError(domain: "hotkey_aqua_schema", code: 1) }
            settings["hotkeys"] = ordered
            let updated = try JSONSerialization.data(withJSONObject: settings, options: [.prettyPrinted, .sortedKeys])
            guard try Data(contentsOf: aquaURL) == original else { throw NSError(domain: "hotkey_concurrent_edit", code: 1) }
            try updated.write(to: aquaURL, options: .atomic)
            return
        }
        CFPreferencesSetAppValue(key as CFString, value is NSNull ? nil : value as CFPropertyList, domain as CFString)
        guard CFPreferencesAppSynchronize(domain as CFString), equal(read(domain, key), value) else {
            throw NSError(domain: "hotkey_preference_write", code: 1)
        }
    }
    let symbolic = "com.apple.symbolichotkeys" + suffix
    let hit = "com.apple.HIToolbox" + suffix
    var changed = 0; var skipped = 0; var planned = 0
    var appResults: [[String: Any]] = []
    let apps = installedHotkeyApps(suffix)
    if restoring {
        for record in journal.reversed() {
            guard let domain = record["domain"] as? String,
                  let key = record["key"] as? String, let before = record["before"], let after = record["after"],
                  (domain == symbolic && key == "AppleSymbolicHotKeys") || (domain == hit && key == "AppleFnUsageType") ||
                  (apps[domain] != nil && key.hasPrefix("KeyboardShortcuts_") && record["adapter"] as? String == "KeyboardShortcuts") ||
                  (domain == "AquaVoice87" && key == "hotkeys" && record["id"] is String) else {
                throw NSError(domain: "hotkey_backup_shape", code: 1)
            }
            if suffix.isEmpty {
                let appId = domain == "AquaVoice87" ? "com.electron.aqua-voice" : domain
                if ![symbolic, hit].contains(domain) && !NSRunningApplication.runningApplications(withBundleIdentifier: appId).isEmpty {
                    skipped += 1; continue
                }
            }
            if let id = record["id"] as? String {
                var current = read(domain, key) as? [String: Any] ?? [:]
                guard equal(current[id] ?? NSNull(), after) else { skipped += 1; continue }
                current[id] = before is NSNull ? nil : before
                try write(domain, key, current)
            } else {
                guard equal(read(domain, key), after) else { skipped += 1; continue }
                try write(domain, key, before)
            }
            changed += 1
        }
        // Leave the recovery journal available for inspection; retries are compare-before-write.
    } else {
        func change(_ domain: String, _ key: String, _ before: Any, _ after: Any, id: String? = nil) throws {
            if equal(before, after) { return }
            planned += 1
            if scanning { return }
            var record: [String: Any] = ["domain": domain, "key": key, "before": before, "after": after]
            if let id = id { record["id"] = id }
            if key.hasPrefix("KeyboardShortcuts_") { record["adapter"] = "KeyboardShortcuts" }
            journal.append(record)
            try saveJournal() // Never change preferences unless the original is durable.
            if let id = id {
                var current = read(domain, key) as? [String: Any] ?? [:]
                guard equal(current[id] ?? NSNull(), before) else { throw NSError(domain: "hotkey_concurrent_edit", code: 1) }
                current[id] = after
                try write(domain, key, current)
            } else {
                guard equal(read(domain, key), before) else { throw NSError(domain: "hotkey_concurrent_edit", code: 1) }
                try write(domain, key, after)
            }
            changed += 1
        }
        if args[1] == "fn" {
            try change(hit, "AppleFnUsageType", read(hit, "AppleFnUsageType"), 0)
        }
        let shortcuts = read(symbolic, "AppleSymbolicHotKeys") as? [String: Any] ?? [:]
        for id in shortcuts.keys.sorted() {
            guard let entry = shortcuts[id] as? [String: Any], (entry["enabled"] as? NSNumber)?.boolValue == true,
                  let value = entry["value"] as? [String: Any], value["type"] as? String == "standard",
                  let params = value["parameters"] as? [NSNumber], params.count == 3,
                  params[1].intValue == 49, [524288, 786432].contains(params[2].intValue) else { continue }
            var disabled = entry; disabled["enabled"] = false
            try change(symbolic, "AppleSymbolicHotKeys", entry, disabled, id: id)
        }
        for domain in apps.keys.sorted() {
            // Enumerate names only; never read unrelated preference values.
            let keys = CFPreferencesCopyKeyList(domain as CFString, kCFPreferencesCurrentUser, kCFPreferencesAnyHost) as? [String] ?? []
            let shortcutKeys = keys.filter { $0.hasPrefix("KeyboardShortcuts_") }
            let running = suffix.isEmpty && !NSRunningApplication.runningApplications(withBundleIdentifier: domain).isEmpty
            var matches = 0; var unrecognized = 0
            for key in shortcutKeys {
                let stored = read(domain, key)
                if let disabled = stored as? NSNumber, !disabled.boolValue { continue }
                guard let text = stored as? String, let data = text.data(using: .utf8),
                      let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      Set(value.keys) == Set(["carbonKeyCode", "carbonModifiers"]),
                      let code = value["carbonKeyCode"] as? Int, let modifiers = value["carbonModifiers"] as? Int else {
                    unrecognized += 1; continue
                }
                // Carbon option/control masks differ from NSEvent's masks above.
                let selected = ["fn": (63, 0), "rcmd": (54, 256), "ropt": (61, 2048), "rctrl": (62, 4096)][args[1]]
                let selectedMatches = selected.map { code == $0.0 && [0, $0.1].contains(modifiers) } ?? false
                guard (code == 49 && [2048, 6144].contains(modifiers)) || selectedMatches else { continue }
                matches += 1
                if !running { try change(domain, key, stored, false) }
            }
            let candidateName = apps[domain]?.lowercased() ?? ""
            let knownName = hotkeyAppCandidateNames.contains { candidateName == $0.lowercased() || candidateName.hasPrefix($0.lowercased() + " ") }
            if !shortcutKeys.isEmpty || knownName || hotkeyAppCatalog.contains(where: { $0.0 == domain }) {
                appResults.append(["bundleId": domain, "name": apps[domain]!, "matches": matches,
                                   "adapter": shortcutKeys.isEmpty ? "unsupported" : "KeyboardShortcuts",
                                   "unrecognized": unrecognized, "running": running])
            }
        }
        // Aqua Voice 0.19.12 / settings schema 87: empty keys means disabled.
        // Preserve all unrelated settings, and never guess a newer schema.
        let aquaId = "com.electron.aqua-voice" + suffix
        let aquaVersion = suffix.isEmpty ? NSWorkspace.shared.urlForApplication(withBundleIdentifier: aquaId).flatMap { Bundle(url: $0)?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String } : "0.19.12"
        if apps[aquaId] != nil && aquaVersion == "0.19.12" {
            let running = suffix.isEmpty && !NSRunningApplication.runningApplications(withBundleIdentifier: aquaId).isEmpty
            var matches = 0
            if let bytes = try? Data(contentsOf: aquaURL),
               let settings = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
               settings["version"] as? Int == 87, let hotkeys = settings["hotkeys"] as? [[String: Any]],
               hotkeys.allSatisfy({ Set($0.keys) == Set(["keys", "action"]) && $0["keys"] is String && $0["action"] is String }) {
                for (index, entry) in hotkeys.enumerated() {
                    let keys = entry["keys"] as! String
                    let selected = ["fn": ["Fn"], "rcmd": ["Meta", "MetaRight"], "ropt": ["Alt", "AltRight"], "rctrl": ["Control", "ControlRight"]][args[1]] ?? []
                    let tokens = keys.split(separator: "+").map { String($0).replacingOccurrences(of: "Left", with: "").replacingOccurrences(of: "Right", with: "") }.sorted()
                    guard selected.contains(keys) || tokens == ["Alt", "Space"] || tokens == ["Alt", "Control", "Space"] else { continue }
                    matches += 1
                    // This app caches the file and may overwrite it while running.
                    // Detect and report the conflict, then wait for the app to exit.
                    if running { continue }
                    var disabled = entry; disabled["keys"] = ""
                    try change("AquaVoice87", "hotkeys", entry, disabled, id: String(index))
                }
                appResults.removeAll { $0["bundleId"] as? String == aquaId }
                appResults.append(["bundleId": aquaId, "name": "Aqua Voice", "matches": matches, "adapter": "AquaVoice87", "unrecognized": 0, "running": running])
            }
        }
    }
    return ["changed": changed, "skipped": skipped, "planned": planned, "apps": appResults, "scannedApps": apps.count]
}
if ["--claim-hotkeys", "--restore-hotkeys", "--scan-hotkeys"].contains(CommandLine.arguments.dropFirst().first ?? "") {
    do {
        umask(0o077)
        let result = try manageHotkeyPreferences(Array(CommandLine.arguments.dropFirst()))
        print(String(data: try JSONSerialization.data(withJSONObject: result), encoding: .utf8)!)
        exit(0)
    } catch {
        fputs("Hotkey preferences could not be updated; recovery journal retained.\n", stderr)
        exit(1)
    }
}

// SHORTCUT_SERVICE_BEGIN
// State is driven by physical flags, never by toggling: left/right modifiers can overlap.
struct ShortcutInputState {
    static let modifiers: [(String, Int64, UInt64, UInt64)] = [
        ("fn", 63, 0x800000, 0x800000), ("rcmd", 54, 0x10, 0x100000),
        ("ropt", 61, 0x40, 0x80000), ("rctrl", 62, 0x2000, 0x40000)
    ]
    static let relevantFlags: UInt64 = 0x9E207F // command/shift/option/control/fn + device-side bits
    private var heldBindings = Set<String>()
    private var heldModifiers = Set<String>()
    private var combinedModifiers = Set<String>()
    private var heldKeys = Set<Int64>()
    mutating func seedHeldKeys(_ keys: Set<Int64>) { heldKeys = keys }

    mutating func hotkey(_ binding: String, down: Bool) -> [[String: Any]] {
        let changed = down ? heldBindings.insert(binding).inserted : heldBindings.remove(binding) != nil
        return changed ? [["event": "key", "bindingId": binding, "phase": down ? "down" : "up"]] : []
    }
    mutating func unregister(_ binding: String) -> [[String: Any]] {
        return heldBindings.remove(binding) != nil ? [["event": "reset"]] : []
    }
    mutating func flagsChanged(code: Int64, flags: UInt64) -> [[String: Any]] {
        var events: [[String: Any]] = []
        for (key, keyCode, physical, _) in Self.modifiers where keyCode == code {
            if flags & physical != 0 {
                if heldModifiers.insert(key).inserted { events.append(["event": "modifier", "key": key, "phase": "down"]) }
            } else if heldModifiers.remove(key) != nil {
                combinedModifiers.remove(key)
                events.append(["event": "modifier", "key": key, "phase": "up"])
            }
        }
        for (key, _, physical, aggregate) in Self.modifiers where heldModifiers.contains(key) {
            if !heldKeys.isEmpty || flags & Self.relevantFlags & ~(physical | aggregate) != 0 {
                if combinedModifiers.insert(key).inserted { events.append(["event": "modifier", "key": key, "phase": "combo"]) }
            }
        }
        return events
    }
    mutating func key(code: Int64, down: Bool) -> [[String: Any]] {
        if !down { heldKeys.remove(code); return [] }
        guard heldKeys.insert(code).inserted else { return [] }
        return Self.modifiers.compactMap { key, _, _, _ in
            guard heldModifiers.contains(key), combinedModifiers.insert(key).inserted else { return nil }
            return ["event": "modifier", "key": key, "phase": "combo"]
        }
    }
    mutating func resetModifiers() -> [[String: Any]] {
        heldModifiers.removeAll(); combinedModifiers.removeAll(); heldKeys.removeAll()
        // Carbon keys still held remain suppressed until key-up, even after gesture cancellation.
        return [["event": "reset"]]
    }
}

final class NativeShortcutService {
    private struct Binding { let code: UInt32; let modifiers: UInt32; let number: UInt32; let ref: EventHotKeyRef }
    private var bindings: [String: Binding] = [:]
    private var nextNumber: UInt32 = 0
    private var handler: EventHandlerRef?
    private var handlerStatus: OSStatus = noErr
    private var state = ShortcutInputState()
    private var tap: CFMachPort?
    private var tapSource: CFRunLoopSource?
    private var tapHealth: Timer?
    private var inputSource: DispatchSourceRead?
    private var input = Data()
    private var stopped = false
    private let signature: OSType = 0x4A49444F

    func emit(_ value: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: .sortedKeys) else { return }
        FileHandle.standardOutput.write(data + Data([10]))
    }
    private func emitAll(_ events: [[String: Any]]) { events.forEach(emit) }

    func run() {
        NSApplication.shared.setActivationPolicy(.prohibited)
        var types = [EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
                     EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased))]
        handlerStatus = InstallEventHandler(GetApplicationEventTarget(), { _, event, context in
            guard let event = event, let context = context else { return OSStatus(eventNotHandledErr) }
            return Unmanaged<NativeShortcutService>.fromOpaque(context).takeUnretainedValue().hotkeyEvent(event)
        }, types.count, &types, Unmanaged.passUnretained(self).toOpaque(), &handler)
        let source = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
        source.setEventHandler { [weak self] in self?.readInput() }
        inputSource = source
        source.resume()
        NSApplication.shared.run()
    }

    private func hotkeyEvent(_ event: EventRef) -> OSStatus {
        var key = EventHotKeyID()
        let status = GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil,
                                       MemoryLayout<EventHotKeyID>.size, nil, &key)
        guard status == noErr, key.signature == signature,
              let binding = bindings.first(where: { $0.value.number == key.id })?.key else { return OSStatus(eventNotHandledErr) }
        emitAll(state.hotkey(binding, down: GetEventKind(event) == UInt32(kEventHotKeyPressed)))
        return noErr
    }

    private func readInput() {
        var bytes = [UInt8](repeating: 0, count: 4096)
        let count = Darwin.read(STDIN_FILENO, &bytes, bytes.count)
        if count <= 0 {
            if count < 0 && errno == EINTR { return }
            shutdown(); return
        }
        input.append(contentsOf: bytes.prefix(count))
        while !stopped, let newline = input.firstIndex(of: 10) {
            let line = Data(input.prefix(upTo: newline))
            input.removeSubrange(...newline)
            if line.count > 16_384 { emit(["id": NSNull(), "ok": false, "reason": "invalid-request"]) }
            else { request(line) }
        }
        if input.count > 16_384 { emit(["id": NSNull(), "ok": false, "reason": "invalid-request"]); shutdown() }
    }

    private func integer(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              number.doubleValue.isFinite, number.doubleValue.rounded() == number.doubleValue,
              number.doubleValue >= 0, number.doubleValue <= 9_007_199_254_740_991 else { return nil }
        return number.intValue
    }
    private func request(_ line: Data) {
        guard let value = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
              let id = integer(value["id"]), let operation = value["op"] as? String else {
            emit(["id": NSNull(), "ok": false, "reason": "invalid-request"]); return
        }
        func reply(_ reason: String? = nil, status: OSStatus? = nil) {
            var response: [String: Any] = ["id": id, "ok": reason == nil]
            if let reason = reason { response["reason"] = reason }
            if let status = status { response["status"] = status }
            emit(response)
        }
        let fields = Set(value.keys)
        if operation == "shutdown", fields == Set(["id", "op"]) { reply(); shutdown(); return }
        if operation == "monitor-modifiers", fields.isSubset(of: Set(["id", "op", "enabled"])) {
            if let enabled = value["enabled"], CFGetTypeID(enabled as CFTypeRef) != CFBooleanGetTypeID() { reply("invalid-request"); return }
            if value["enabled"] as? Bool == false { stopMonitor(); reply() }
            else { reply(startMonitor()) }
            return
        }
        guard let bindingId = value["bindingId"] as? String,
              bindingId.range(of: #"^[a-zA-Z0-9_.:-]{1,128}$"#, options: .regularExpression) != nil else { reply("invalid-request"); return }
        if operation == "unregister", fields == Set(["id", "op", "bindingId"]) {
            if let previous = bindings[bindingId] {
                let status = UnregisterEventHotKey(previous.ref)
                guard status == noErr else { reply("registration-failed", status: status); return }
                bindings.removeValue(forKey: bindingId)
                emitAll(state.unregister(bindingId))
            }
            reply(); return
        }
        let functionKeys = Set([122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80, 90])
        guard operation == "register", fields == Set(["id", "op", "bindingId", "keyCode", "modifiers"]),
              let code = integer(value["keyCode"]), code <= 127, !(54...63).contains(code),
              let modifiers = integer(value["modifiers"]), modifiers & ~6912 == 0,
              modifiers & 6400 != 0 || functionKeys.contains(code) else { reply("invalid-request"); return }
        if let previous = bindings[bindingId] {
            reply(previous.code == code && previous.modifiers == modifiers ? nil : "already-registered"); return
        }
        guard bindings.count < 64, nextNumber < UInt32.max, handlerStatus == noErr else { reply("registration-failed", status: handlerStatus == noErr ? OSStatus(paramErr) : handlerStatus); return }
        nextNumber += 1
        var ref: EventHotKeyRef?
        let status = RegisterEventHotKey(UInt32(code), UInt32(modifiers), EventHotKeyID(signature: signature, id: nextNumber),
                                         GetApplicationEventTarget(), OptionBits(kEventHotKeyExclusive), &ref)
        guard status == noErr, let ref = ref else { reply("registration-failed", status: status); return }
        bindings[bindingId] = Binding(code: UInt32(code), modifiers: UInt32(modifiers), number: nextNumber, ref: ref)
        reply()
    }

    private func startMonitor() -> String? {
        if let tap = tap, CGEvent.tapIsEnabled(tap: tap) { return nil }
        if tap != nil { stopMonitor(reason: "monitor-disabled") }
        guard CGPreflightListenEventAccess() else { return "permission-denied" }
        let mask = [CGEventType.flagsChanged, .keyDown, .keyUp].reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
        guard let port = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
                                          eventsOfInterest: mask, callback: { _, type, event, context in
            if let context = context { Unmanaged<NativeShortcutService>.fromOpaque(context).takeUnretainedValue().modifierEvent(type, event) }
            return Unmanaged.passUnretained(event)
        }, userInfo: Unmanaged.passUnretained(self).toOpaque()) else { return "monitor-unavailable" }
        tap = port
        tapSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), tapSource, .commonModes)
        // A key already held when monitoring starts must also cancel a modifier-only gesture.
        state.seedHeldKeys(Set((0..<128).filter { !(54...63).contains($0) && CGEventSource.keyState(.combinedSessionState, key: CGKeyCode($0)) }.map(Int64.init)))
        CGEvent.tapEnable(tap: port, enable: true)
        tapHealth = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            guard let self = self, let tap = self.tap else { return }
            if !CGPreflightListenEventAccess() { self.stopMonitor(reason: "permission-denied") }
            else if !CFMachPortIsValid(tap) || !CGEvent.tapIsEnabled(tap: tap) { self.stopMonitor(reason: "monitor-disabled") }
        }
        return nil
    }
    private func modifierEvent(_ type: CGEventType, _ event: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput { stopMonitor(reason: "monitor-disabled"); return }
        let code = event.getIntegerValueField(.keyboardEventKeycode)
        if type == .flagsChanged { emitAll(state.flagsChanged(code: code, flags: event.flags.rawValue)) }
        else if type == .keyDown || type == .keyUp { emitAll(state.key(code: code, down: type == .keyDown)) }
    }
    private func stopMonitor(reason: String? = nil) {
        tapHealth?.invalidate(); tapHealth = nil
        if let source = tapSource { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        tapSource = nil
        let previous = tap; tap = nil
        if let previous = previous { CGEvent.tapEnable(tap: previous, enable: false); CFMachPortInvalidate(previous) }
        var event = state.resetModifiers()[0]
        if let reason = reason { event["reason"] = reason }
        emit(event)
    }
    private func shutdown() {
        guard !stopped else { return }
        stopped = true
        stopMonitor()
        for binding in bindings.values { UnregisterEventHotKey(binding.ref) }
        bindings.removeAll()
        if let handler = handler { RemoveEventHandler(handler) }
        handler = nil
        inputSource?.cancel(); inputSource = nil
        // This dedicated helper has no remaining owners; NSApplication.stop alone
        // may wait for another UI event even after stdin EOF.
        exit(0)
    }
}
// SHORTCUT_SERVICE_END

if CommandLine.arguments.dropFirst().first == "--shortcut-service" {
    NativeShortcutService().run()
    exit(0)
}

// 修飾キーはflagsChangedイベントのkeyCodeで左右を判別する
let KEYCODES: [String: Int64] = [
    "fn": 63,
    "rcmd": 54,
    "ropt": 61,
    "rctrl": 62
]

// トップレベルのguard束縛はローカル扱いになり、C関数ポインタのコールバックから
// 参照できない(キャプチャ禁止)ため、グローバル定数として初期化する
let targetKeyCode: Int64 = {
    let keyName = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "fn"
    guard let code = KEYCODES[keyName] else {
        print("ERR_UNKNOWN_KEY \(keyName)")
        exit(1)
    }
    return code
}()

var keyDownState = false

let mask =
    (CGEventMask(1) << CGEventType.flagsChanged.rawValue) |
    (CGEventMask(1) << CGEventType.keyDown.rawValue)

func callback(
    proxy _: CGEventTapProxy,
    type: CGEventType,
    event: CGEvent,
    refcon _: UnsafeMutableRawPointer?
) -> Unmanaged<CGEvent>? {
    if type == .flagsChanged {
        let code = event.getIntegerValueField(.keyboardEventKeycode)
        guard code == targetKeyCode else { return Unmanaged.passUnretained(event) }
        // 対象キーのflagsChangedは押下/解放で1回ずつ発火するためトグルで追跡する
        keyDownState.toggle()
        print(keyDownState ? "KEY_DOWN" : "KEY_UP")
        fflush(stdout)
    } else if type == .keyDown, keyDownState {
        // fn+矢印 / ⌘+C 等のコンボはPTT操作と区別するため通知
        print("KEY_COMBO")
        fflush(stdout)
    }
    return Unmanaged.passUnretained(event)
}

guard let tap = CGEvent.tapCreate(
    tap: .cgSessionEventTap,
    place: .headInsertEventTap,
    options: .listenOnly,
    eventsOfInterest: mask,
    callback: callback,
    userInfo: nil
) else {
    print("ERR_PERMISSION")
    fflush(stdout)
    exit(2)
}

let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
CGEvent.tapEnable(tap: tap, enable: true)
print("READY")
fflush(stdout)
CFRunLoopRun()
