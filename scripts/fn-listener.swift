// PTTキーのグローバル検出ヘルパー(CGEventTap, listen-only)。
// 使い方: fn-listener [fn|rcmd|ropt|rctrl](省略時 fn)
// stdout: READY / KEY_DOWN / KEY_UP / KEY_COMBO(対象キー+他キーの同時押し) / ERR_PERMISSION
// 要権限: システム設定 > プライバシーとセキュリティ > 入力監視(またはアクセシビリティ)
// ビルド: swiftc -O scripts/fn-listener.swift -o vendor/bin/fn-listener
import Cocoa

// build-native-fn-listener.mjsがビルド用copyだけにexact source SHAを埋め込む。
private let compiledFnListenerSourceSha256 = "__FN_LISTENER_SOURCE_SHA256__"
private let fnListenerBehaviorMarker = "jido.native.fn-listener.lineage.v1"
if CommandLine.arguments.dropFirst().first == "--source-sha256" {
    print("\(compiledFnListenerSourceSha256) \(fnListenerBehaviorMarker)")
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
