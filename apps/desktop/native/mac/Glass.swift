// Puts Apple's Liquid Glass (macOS 26 and later) or the older window blur behind a window's page.
// The page is transparent where the material shows. Public AppKit only; called from bridge.c on the
// main thread, which is the thread Electron's main process runs on.
import AppKit

/// Never takes a click: everything belongs to the page above it.
private final class Backdrop: NSView {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

@MainActor private func backdrop(in root: NSView) -> Backdrop? {
  root.subviews.lazy.compactMap { $0 as? Backdrop }.first
}

@MainActor private func material(radius: CGFloat, blur: Bool) -> (NSView, Int32) {
  if #available(macOS 26.0, *), !blur {
    let glass = NSGlassEffectView()
    // Regular glass turns a flat grey on an area as large as a window. Clear glass doesn't, and the
    // page lays its own tint over it (--window-tint) to keep the text readable.
    glass.style = radius > 0 ? .regular : .clear
    glass.cornerRadius = radius
    glass.contentView = NSView()
    return (glass, 2)
  }
  let view = NSVisualEffectView()
  // A window of its own is a sidebar's material; a small floating panel is a popover's.
  view.material = radius > 0 ? .popover : .sidebar
  view.blendingMode = .behindWindow
  // A sidebar stays see-through behind other windows too; macOS would make it plain grey.
  view.state = radius > 0 ? .followsWindowActiveState : .active
  if radius > 0 {
    view.wantsLayer = true
    view.layer?.cornerRadius = radius
    view.layer?.cornerCurve = .continuous
    view.layer?.masksToBounds = true
  }
  return (view, 1)
}

/// Fills the window behind its page. Returns 2 for Liquid Glass and 1 for the older blur.
@MainActor @_cdecl("memento_glass_attach")
public func attach(_ view: UnsafeMutableRawPointer, _ radius: Double, _ blur: Bool) -> Int32 {
  let root = Unmanaged<NSView>.fromOpaque(view).takeUnretainedValue()
  backdrop(in: root)?.removeFromSuperview()
  // An opaque window backing blocks colours from reaching behind-window materials.
  if blur && radius == 0 {
    root.window?.isOpaque = false
    root.window?.backgroundColor = .clear
  }
  let host = Backdrop(frame: root.bounds)
  host.autoresizingMask = [.width, .height]
  let (effect, kind) = material(radius: radius, blur: blur)
  effect.frame = host.bounds
  effect.autoresizingMask = [.width, .height]
  host.addSubview(effect)
  root.addSubview(host, positioned: .below, relativeTo: nil)
  return kind
}
