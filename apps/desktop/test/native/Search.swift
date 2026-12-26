// From apps/desktop: swiftc native/mac/Controls.swift test/native/Search.swift -o /tmp/check-search && /tmp/check-search
import AppKit

@main @MainActor
struct SearchTest {
  static var events: [[String: Any]] = []

  static func main() {
    _ = NSApplication.shared
    let win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 820, height: 560),
                       styleMask: [.titled], backing: .buffered, defer: false)
    let root = win.contentView!
    let handle = Unmanaged.passUnretained(root).toOpaque()
    let page = NSTextField(frame: NSRect(x: 25, y: 30, width: 100, height: 30))
    root.addSubview(page)
    let emit: Emit = { json in
      MainActor.assumeIsolated {
        let data = Data(bytes: json, count: strlen(json))
        SearchTest.events.append(try! JSONSerialization.jsonObject(with: data) as! [String: Any])
      }
    }
    func apply(_ value: String, _ revision: Int = 0, zoom: Double = 1, focus: Bool = true) {
      let payload: [String: Any] = [
        "owner": 42, "id": "test", "x": 20, "y": 45, "width": 220, "height": 28,
        "zoom": zoom, "value": value, "label": "Search skills", "placeholder": "Search skills",
        "revision": revision, "focus": focus, "arrows": true, "dark": true,
      ]
      let json = String(decoding: try! JSONSerialization.data(withJSONObject: payload), as: UTF8.self)
      precondition(search(handle, json, emit))
    }

    apply("")
    let host = root.subviews.last!
    let field = host.subviews.first as! NSSearchField
    precondition(field.accessibilityLabel() == "Search skills")
    precondition(host.hitTest(NSPoint(x: 400, y: 300)) == nil)
    let editor = field.currentEditor() as! NSTextView
    precondition(events.first?["type"] as? String == "focus")
    editor.insertText("needle", replacementRange: NSRange(location: 0, length: 0))
    precondition(events.last?["value"] as? String == "needle")
    precondition(events.last?["revision"] as? Int == 1)
    // An old geometry message must not undo new typing.
    for scale in [0.8, 1, 1.5] {
      apply("", zoom: scale)
      precondition(field.stringValue == "needle")
      precondition(field.frame.width == 220 * scale)
      precondition(field.frame.origin.y == 45 * scale)
      precondition(host.subviews.count == 1)
    }
    for (selector, key) in [
      (#selector(NSResponder.moveDown(_:)), "ArrowDown"),
      (#selector(NSResponder.insertNewline(_:)), "Enter"),
      (#selector(NSResponder.cancelOperation(_:)), "Escape"),
      (#selector(NSResponder.insertTab(_:)), "Tab"),
    ] {
      editor.doCommand(by: selector)
      precondition(events.last?["key"] as? String == key)
    }
    let zoom = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command,
                                timestamp: 0, windowNumber: win.windowNumber, context: nil,
                                characters: "0", charactersIgnoringModifiers: "0",
                                isARepeat: false, keyCode: 29)!
    precondition(field.performKeyEquivalent(with: zoom))
    precondition(events.last?["key"] as? String == "0" && events.last?["meta"] as? Bool == true)
    apply("", 1, focus: false)
    precondition(field.stringValue.isEmpty && field.currentEditor() == nil)
    precondition(events.last?["type"] as? String == "blur")
    precondition(search(handle, #"{"id":"test","remove":true}"#, emit))
    precondition(root.subviews == [page])
    apply("remount")
    precondition(search(handle, "", emit))
    precondition(root.subviews == [page] && !win.isVisible)
    let json = systemColors()!
    defer { free(json) }
    let palettes = try! JSONDecoder().decode([String: [String: String]].self,
                                              from: Data(bytes: json, count: strlen(json)))
    for mode in ["light", "dark"] {
      for key in ["accent", "green", "orange", "red"] {
        let color = palettes[mode]![key]!
        precondition(color.hasPrefix("#") && color.count == 7)
      }
    }
  }
}
