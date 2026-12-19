import ExpoModulesCore
import UIKit

// Diagnostics for test builds: where fingers land while the live workout's number pad is open, as
// iOS saw them, so the app can tell which of them never reached its JavaScript. Nothing is recorded
// until the app starts it, which only builds that send diagnostics do (src/diagnostics).
public final class LeveTouchTraceModule: Module {
  private var recorder: TouchRecorder?

  public func definition() -> ModuleDefinition {
    Name("LeveTouchTrace")

    // Starts again from nothing, on the window that is showing.
    AsyncFunction("start") {
      if let old = self.recorder { old.view?.removeGestureRecognizer(old) }
      let window = UIApplication.shared.connectedScenes
        .compactMap { $0 as? UIWindowScene }
        .flatMap(\.windows)
        .first(where: \.isKeyWindow)
      guard let window else {
        self.recorder = nil
        return
      }
      let recorder = TouchRecorder()
      window.addGestureRecognizer(recorder)
      self.recorder = recorder
    }.runOnQueue(.main)

    // Stops recording and hands back what was recorded since start.
    AsyncFunction("stop") { () -> [[String: Any]] in
      guard let recorder = self.recorder else { return [] }
      recorder.view?.removeGestureRecognizer(recorder)
      self.recorder = nil
      return recorder.records.map(\.payload)
    }.runOnQueue(.main)
  }
}

/** One finger on the glass: when it landed and lifted, in milliseconds on the touches' own clock. */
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
 * Watches every touch on the window and never takes part: it never recognises, never cancels or
 * delays a touch, and lets every other recogniser run alongside it.
 */
private final class TouchRecorder: UIGestureRecognizer, UIGestureRecognizerDelegate {
  /** A burst of typing is a few dozen touches; this bounds a pad left open. */
  static let limit = 400
  private(set) var records: [TouchRecord] = []
  private var open: [ObjectIdentifier: Int] = [:]

  init() {
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesBegan = false
    delaysTouchesEnded = false
    delegate = self
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesBegan(touches, with: event)
    for touch in touches where records.count < Self.limit {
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
