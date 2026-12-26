// From apps/desktop: swiftc native/mac/Glass.swift test/native/main.swift -o /tmp/check-glass && /tmp/check-glass
import AppKit

MainActor.assumeIsolated {
  _ = NSApplication.shared
  let root = NSView(frame: NSRect(x: 0, y: 0, width: 1180, height: 760))
  let handle = Unmanaged.passUnretained(root).toOpaque()
  if #available(macOS 26.0, *) {
    precondition(attach(handle, 0, false) == 2)
    let glass = root.subviews.first!.subviews.first as! NSGlassEffectView
    precondition(glass.style == .clear && glass.cornerRadius == 0)
    precondition(glass.frame == root.bounds)
    root.setFrameSize(NSSize(width: 820, height: 560))
    precondition(glass.frame == root.bounds)
  }
  precondition(attach(handle, 0, true) == 1)
  precondition(root.subviews.count == 1)
  let sidebar = root.subviews.first!.subviews.first as! NSVisualEffectView
  precondition(sidebar.material == .sidebar && sidebar.blendingMode == .behindWindow)
  precondition(sidebar.state == .active && sidebar.frame == root.bounds)
}
