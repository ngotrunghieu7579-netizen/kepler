import AppKit

// Resolve both appearances explicitly. Memento's chosen theme may differ from the desktop's.
@MainActor @_cdecl("memento_colors")
public func systemColors() -> UnsafeMutablePointer<CChar>? {
  func palette(_ appearance: NSAppearance.Name) -> [String: String] {
    var values: [String: String] = [:]
    NSAppearance(named: appearance)?.performAsCurrentDrawingAppearance {
      let colors: [String: NSColor] = [
        "accent": .controlAccentColor, "green": .systemGreen,
        "orange": .systemOrange, "red": .systemRed,
      ]
      for (key, color) in colors {
        guard let rgb = color.usingColorSpace(.sRGB) else { continue }
        let bytes = [rgb.redComponent, rgb.greenComponent, rgb.blueComponent].map {
          min(255, max(0, Int(($0 * 255).rounded())))
        }
        values[key] = String(format: "#%02x%02x%02x", bytes[0], bytes[1], bytes[2])
      }
    }
    return values
  }
  let colors = ["light": palette(.aqua), "dark": palette(.darkAqua)]
  guard let data = try? JSONEncoder().encode(colors) else { return nil }
  return strdup(String(decoding: data, as: UTF8.self))
}

// One overlay per window, owned by its content view. Empty areas must still reach Chromium.
private final class ControlHost: NSView {
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? {
    let hit = super.hitTest(point)
    return hit === self ? nil : hit
  }

  func place(_ control: NSControl, rect: NSRect, zoom: CGFloat) {
    control.frame = NSRect(x: rect.minX * zoom, y: rect.minY * zoom,
                           width: rect.width * zoom, height: rect.height * zoom)
    // Scale AppKit's bezel, icons and editor together, keeping the focus ring native.
    control.bounds = NSRect(origin: .zero, size: rect.size)
  }
}

private struct Command: Decodable {
  let id: String
  let remove: Bool?
}

private struct Search: Decodable {
  let id: String
  let owner, revision: Int
  let x, y, width, height, zoom: CGFloat
  let value, placeholder, label: String
  let dark: Bool
  let focus, select, arrows: Bool?
  let activeResult: String?
}

public typealias Emit = @convention(c) (UnsafePointer<CChar>) -> Void

private final class SearchField: NSSearchField, NSSearchFieldDelegate {
  private var send: Emit?
  private var owner = 0
  private var revision = 0
  private var lastValue = ""
  private var arrows = false
  private weak var page: NSResponder?
  private var activeResult: String?
  private var editing = false

  func update(_ request: Search, emit: @escaping Emit) {
    send = emit
    owner = request.owner
    arrows = request.arrows == true
    delegate = self
    target = self
    action = #selector(changed)
    sendsSearchStringImmediately = true
    setAccessibilityLabel(request.label)
    if placeholderString != request.placeholder { placeholderString = request.placeholder }
    let theme: NSAppearance.Name = request.dark ? .darkAqua : .aqua
    if appearance?.name != theme { appearance = NSAppearance(named: theme) }
    if request.revision >= revision {
      revision = request.revision
      lastValue = request.value
      if stringValue != request.value && (currentEditor() as? NSTextView)?.hasMarkedText() != true {
        stringValue = request.value
      }
    }
    if request.focus == true && currentEditor() == nil {
      rememberPage()
      window?.makeFirstResponder(self)
    } else if request.focus == false {
      releaseFocus()
    }
    if request.select == true { currentEditor()?.selectAll(nil) }
    if activeResult != request.activeResult {
      activeResult = request.activeResult
      if let result = activeResult, !result.isEmpty, editing {
        NSAccessibility.post(element: self, notification: .announcementRequested, userInfo: [
          .announcement: result, .priority: NSAccessibilityPriorityLevel.medium.rawValue,
        ])
      }
    }
  }

  private func rememberPage() {
    guard let responder = window?.firstResponder, responder !== self,
          !(responder is NSTextView) else { return }
    page = responder
  }

  override func mouseDown(with event: NSEvent) {
    rememberPage()
    super.mouseDown(with: event)
  }

  func releaseFocus() {
    if currentEditor() != nil || window?.firstResponder === self {
      window?.makeFirstResponder(page)
    }
  }

  private func notify(_ type: String, key: String? = nil, event source: NSEvent? = nil) {
    guard let id = identifier?.rawValue, let send else { return }
    var event: [String: Any] = [
      "type": type, "id": id, "value": stringValue, "revision": revision, "owner": owner,
    ]
    if let key {
      let flags = (source ?? NSApp.currentEvent)?.modifierFlags ?? []
      event["key"] = key
      event["shift"] = flags.contains(.shift)
      event["meta"] = flags.contains(.command)
      event["alt"] = flags.contains(.option)
      event["ctrl"] = flags.contains(.control)
    }
    if let data = try? JSONSerialization.data(withJSONObject: event) {
      String(decoding: data, as: UTF8.self).withCString(send)
    }
  }

  // The field editor takes keyboard events before Chromium. Leave text editing to AppKit,
  // but keep the same app shortcuts as a focused web input.
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard let editor = currentEditor(), let key = event.charactersIgnoringModifiers?.lowercased(),
          !event.modifierFlags.isDisjoint(with: [.command, .control]),
          !event.modifierFlags.contains(.option) else {
      return super.performKeyEquivalent(with: event)
    }
    if key == "z" && event.modifierFlags.contains(.command) {
      if event.modifierFlags.contains(.shift) {
        editor.undoManager?.redo()
      } else {
        editor.undoManager?.undo()
      }
      return true
    }
    if ["+", "=", "-", "0"].contains(key) {
      notify("key", key: key, event: event)
      return true
    }
    return super.performKeyEquivalent(with: event)
  }

  override func becomeFirstResponder() -> Bool {
    guard super.becomeFirstResponder() else { return false }
    if !editing {
      editing = true
      notify("focus")
    }
    return true
  }

  func controlTextDidEndEditing(_ obj: Notification) {
    if editing {
      editing = false
      notify("blur")
    }
  }

  // The cancel button sends an action, normal editing sends a notification. Coalesce the two.
  @objc private func changed() {
    guard stringValue != lastValue else { return }
    lastValue = stringValue
    revision += 1
    notify("change")
  }

  func controlTextDidChange(_ obj: Notification) { changed() }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
    guard !textView.hasMarkedText() else { return false }
    let key: String
    switch command {
    case #selector(insertNewline(_:)), #selector(insertLineBreak(_:)): key = "Enter"
    case #selector(cancelOperation(_:)): key = "Escape"
    case #selector(insertTab(_:)), #selector(insertBacktab(_:)): key = "Tab"
    case #selector(moveUp(_:)) where arrows: key = "ArrowUp"
    case #selector(moveDown(_:)) where arrows: key = "ArrowDown"
    default: return false
    }
    notify("key", key: key)
    return true
  }
}

// An empty message resets a crashed or reloaded page. No native pointers survive a window close.
@MainActor @_cdecl("memento_search")
public func search(_ view: UnsafeMutableRawPointer, _ json: UnsafePointer<CChar>,
                   _ emit: @escaping Emit) -> Bool {
  let root = Unmanaged<NSView>.fromOpaque(view).takeUnretainedValue()
  let existing = root.subviews.lazy.compactMap { $0 as? ControlHost }.first
  if json.pointee == 0 {
    existing?.removeFromSuperview()
    return true
  }
  let data = Data(bytes: json, count: strlen(json))
  let decoder = JSONDecoder()
  guard let command = try? decoder.decode(Command.self, from: data) else { return false }
  let id = NSUserInterfaceItemIdentifier(command.id)
  let current = existing?.subviews.first { $0.identifier == id } as? SearchField
  if command.remove == true {
    current?.releaseFocus()
    current?.removeFromSuperview()
    if existing?.subviews.isEmpty == true { existing?.removeFromSuperview() }
    return true
  }
  guard let request = try? decoder.decode(Search.self, from: data) else { return false }
  let host = existing ?? ControlHost(frame: root.bounds)
  if existing == nil {
    host.autoresizingMask = [.width, .height]
    root.addSubview(host, positioned: .above, relativeTo: nil)
  }
  let field = current ?? SearchField(frame: .zero)
  if current == nil {
    field.identifier = id
    host.addSubview(field)
  }
  let rect = NSRect(x: request.x, y: request.y, width: request.width, height: request.height)
  host.place(field, rect: rect, zoom: request.zoom)
  field.update(request, emit: emit)
  return true
}
