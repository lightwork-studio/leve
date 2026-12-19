import ExpoModulesCore
import UIKit
import UIKit.UIGestureRecognizerSubclass

// Diagnostics for test builds: where fingers land on the live workout's number pad, as iOS saw
// them, so the app can tell which of them never reached its JavaScript. Nothing is recorded until
// the app starts it, which only builds that send diagnostics do (src/diagnostics), and only
// touches on the pad itself are kept.
public final class LeveTouchTraceModule: Module {
  private var recorder: TouchRecorder?

  public func definition() -> ModuleDefinition {
    Name("LeveTouchTrace")

    // Starts again from nothing, for the pad view with this React tag.
    AsyncFunction("start") { (padTag: Int) in
      self.detach()
      guard let pad = self.appContext?.findView(withTag: padTag, ofType: UIView.self),
        let host = Self.touchHandlerView(above: pad)
      else { return }
      let recorder = TouchRecorder(pad: pad)
      host.addGestureRecognizer(recorder)
      self.recorder = recorder
    }.runOnQueue(.main)

    // Stops recording and hands back what was recorded since start: nothing if it never ran.
    AsyncFunction("stop") { () -> [String: Any]? in
      guard let recorder = self.recorder else { return nil }
      self.detach()
      return ["touches": recorder.records.map(\.payload), "truncated": recorder.truncated]
    }.runOnQueue(.main)

    // A JavaScript reload while the pad is open never stops it.
    OnDestroy {
      DispatchQueue.main.async { self.detach() }
    }
  }

  private func detach() {
    if let recorder { recorder.view?.removeGestureRecognizer(recorder) }
    recorder = nil
  }

  /**
   * The nearest view at or above the pad that holds React Native's own touch handler. On that view
   * the handler never waits for the recorder: it waits only for recognizers outside its view
   * (RCTSurfaceTouchHandler's canBePreventedByGestureRecognizer), which one on the window would be.
   */
  private static func touchHandlerView(above pad: UIView) -> UIView? {
    var view: UIView? = pad
    while let current = view {
      let handlers = current.gestureRecognizers ?? []
      if handlers.contains(where: { NSStringFromClass(type(of: $0)).contains("RCTSurfaceTouchHandler") })
      {
        return current
      }
      view = current.superview
    }
    return nil
  }
}

/** One finger on the pad: when it landed and lifted, in milliseconds on the touches' own clock. */
private struct TouchRecord {
  var landed: Double
  var x: Double
  var y: Double
  var lifted: Double?
  var cancelled = false

  var payload: [String: Any] {
    var out: [String: Any] = ["t": landed, "x": x, "y": y]
    if let lifted { out["up"] = lifted }
    if cancelled { out["cancelled"] = true }
    return out
  }
}

/**
 * Watches the touches that land on the pad and never takes part: it never recognizes, never
 * cancels or delays a touch, and lets every other recognizer run alongside it.
 */
private final class TouchRecorder: UIGestureRecognizer, UIGestureRecognizerDelegate {
  /** A burst of typing is a few dozen touches; this bounds a pad left open. */
  static let limit = 400
  private weak var pad: UIView?
  private(set) var records: [TouchRecord] = []
  private(set) var truncated = false
  private var open: [ObjectIdentifier: Int] = [:]

  init(pad: UIView) {
    self.pad = pad
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesBegan = false
    delaysTouchesEnded = false
    delegate = self
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesBegan(touches, with: event)
    guard let pad else { return }
    for touch in touches {
      guard let view = touch.view, view.isDescendant(of: pad) else { continue }
      guard records.count < Self.limit else {
        truncated = true
        continue
      }
      // Window points, as React Native's pageX and pageY are on a full-screen root view.
      let point = touch.location(in: nil)
      open[ObjectIdentifier(touch)] = records.count
      records.append(TouchRecord(landed: touch.timestamp * 1000, x: point.x, y: point.y))
    }
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesEnded(touches, with: event)
    lift(touches, cancelled: false)
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesCancelled(touches, with: event)
    lift(touches, cancelled: true)
  }

  private func lift(_ touches: Set<UITouch>, cancelled: Bool) {
    for touch in touches {
      guard let index = open.removeValue(forKey: ObjectIdentifier(touch)) else { continue }
      records[index].lifted = touch.timestamp * 1000
      records[index].cancelled = cancelled
    }
  }

  override func reset() {
    super.reset()
    open.removeAll()
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    true
  }
}
