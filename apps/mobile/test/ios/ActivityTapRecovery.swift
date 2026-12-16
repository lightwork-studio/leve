import Foundation

// Each phase runs in a separate process. No scene or React observer exists when the intent runs.
@main
struct ActivityTapRecovery {
  static func main() async throws {
    let root = URL(fileURLWithPath: CommandLine.arguments[2])
    let inbox = LeveActivityInbox(root: root)
    switch CommandLine.arguments[1] {
    case "tap":
      // A lock-screen Skip, in a process iOS ends before Leve's JavaScript reads it.
      restDefaults.removePersistentDomain(forName: restSuite)
      LeveRestOverride(defaults: restDefaults).store(skipped)
      for target in ["unchanged:log", "edited:log"] {
        let applied = await inbox.deliver(source: "system-activity", target: target) { _ in }
        precondition(!applied) // The files must still be there when the person opens Leve.
      }
    case "recover":
      // The next launch finds the skip under the rest's key, and only there.
      let restored = LeveRestOverride(defaults: restDefaults)
      precondition(restored.change(for: "rest-1") == skipped)
      precondition(restored.change(for: "rest-0") == nil)
      let taps = try await inbox.pending()
      precondition(Set(taps.map(\.target)) == ["unchanged:log", "edited:log"])
      for tap in taps {
        precondition(!tap.reviewOnly && tap.source == "system-activity")
        try await inbox.finish(id: tap.id.uuidString, applied: tap.target == "unchanged:log", reviewed: false)
      }
    case "review":
      let taps = try await inbox.pending()
      precondition(taps.count == 1 && taps[0].reviewOnly && taps[0].target == "edited:log")
      try await inbox.finish(id: taps[0].id.uuidString, applied: false, reviewed: true)
    case "verify":
      // A later tap replaces it, for this process and the next.
      let extended = LeveRestChange(key: "rest-2", start: 90_000, end: 165_000)
      LeveRestOverride(defaults: restDefaults).store(extended)
      let next = LeveRestOverride(defaults: restDefaults)
      precondition(next.change(for: "rest-2") == extended && next.change(for: "rest-1") == nil)
      restDefaults.removePersistentDomain(forName: restSuite)
      verifyRestActions()
      verifyLogDeadline()
      verifyLogReview()
      verifyRepsActions()
      verifyRepsOverride()
      let cold = LeveActivityInbox(root: root)
      let loading = await cold.needsConsumer()
      precondition(loading)
      let wake = try await cold.enqueue(source: "activity", target: "cold:log")
      let receipt = Task { try await cold.result(for: wake.id, waitForStartup: true) }
      try await Task.sleep(nanoseconds: 150_000_000)
      let queued = try await cold.pending()
      precondition(queued.contains { $0.id == wake.id && !$0.reviewOnly })
      try await cold.finish(id: wake.id.uuidString, applied: true, reviewed: false)
      let accepted = try await receipt.value
      precondition(accepted)
      let pending = try await inbox.pending()
      precondition(pending.isEmpty)
      for applied in [true, false] {
        let tap = try await inbox.enqueue(source: "system-activity", target: "opaque-ticket:log")
        try await inbox.finish(id: tap.id.uuidString, applied: applied, reviewed: !applied)
        let result = try await inbox.result(for: tap.id)
        precondition(result == applied)
      }
      // A prior v1 ticket, a malformed payload, and a new tap can share one inbox.
      let directory = root.appendingPathComponent("LeveActivityTaps-v1")
      let oldID = UUID(), badID = UUID()
      let old: [String: Any] = ["id": oldID.uuidString, "source": "activity",
                                "target": "previous:log", "timestamp": 1]
      try JSONSerialization.data(withJSONObject: old).write(to: directory.appendingPathComponent(oldID.uuidString))
      try Data("{".utf8).write(to: directory.appendingPathComponent(badID.uuidString))
      let newTap = try await inbox.enqueue(source: "activity", target: "new:log")
      let mixed = try await inbox.pending()
      precondition(mixed.count == 3)
      precondition(mixed.contains { $0.id == oldID && $0.target == "previous:log" && !$0.reviewOnly })
      precondition(mixed.contains { $0.id == newTap.id && $0.target == "new:log" && !$0.reviewOnly })
      precondition(mixed.contains { $0.id == badID && $0.reviewOnly && $0.target.isEmpty })
      for tap in mixed {
        try await inbox.finish(id: tap.id.uuidString, applied: !tap.reviewOnly, reviewed: tap.reviewOnly)
      }
      let remaining = try await inbox.pending()
      precondition(remaining.isEmpty)
      let blocked = root.appendingPathComponent("regular-file")
      try Data().write(to: blocked)
      let unreadable = LeveActivityInbox(root: blocked)
      UserDefaults.standard.removeObject(forKey: "LeveReviewWorkout")
      let applied = await unreadable.deliver(source: "activity", target: "ticket:log") { _ in
        preconditionFailure("A failed write cannot deliver a tap")
      }
      precondition(!applied && UserDefaults.standard.bool(forKey: "LeveReviewWorkout"))
      try await verifyPromptReceipts(root: root.appendingPathComponent("receipts"))
      verifyLayoutCache()
      verifyTimingRecords()
    default:
      preconditionFailure("Unexpected test phase")
    }
  }

  static let restSuite = "LeveActivityTapRecovery.rest"
  static let restDefaults = UserDefaults(suiteName: restSuite)!
  static let skipped = LeveRestChange(key: "rest-1", start: 0, end: 0)
  static let repsSuite = "LeveActivityTapRecovery.reps"
  static let repsDefaults = UserDefaults(suiteName: repsSuite)!

  // The intent learns the app's answer as soon as the app has it: five Logs answered after 5 ms
  // each take well under the 100 ms a single poll used to wait. An unanswered Log still gives up.
  static func verifyPromptReceipts(root: URL) async throws {
    let inbox = LeveActivityInbox(root: root)
    _ = try await inbox.pending() // The app is running and reading the inbox.
    let started = ContinuousClock.now
    for index in 0..<5 {
      let tap = try await inbox.enqueue(source: "activity", target: "prompt-\(index):log")
      let answer = Task {
        try await Task.sleep(nanoseconds: 5_000_000)
        try await inbox.finish(id: tap.id.uuidString, applied: index != 2, reviewed: index == 2)
      }
      let applied = try await inbox.result(for: tap.id)
      precondition(applied == (index != 2))
      try await answer.value
    }
    let elapsed = ContinuousClock.now - started
    precondition(elapsed < .milliseconds(300), "Receipts took \(elapsed)")

    let unanswered = try await inbox.enqueue(source: "activity", target: "unanswered:log")
    let waiting = ContinuousClock.now
    let applied = try await inbox.result(for: unanswered.id)
    precondition(!applied && ContinuousClock.now - waiting >= .milliseconds(1_900))
    // A late answer after the timeout changes nothing and keeps the ticket handled.
    try await inbox.finish(id: unanswered.id.uuidString, applied: true, reviewed: false)

    // A cancelled intent stops waiting at once and throws, so deliver asks for a review.
    let cancelled = try await inbox.enqueue(source: "activity", target: "cancelled:log")
    let wait = Task { try await inbox.result(for: cancelled.id) }
    try await Task.sleep(nanoseconds: 20_000_000)
    let cancelling = ContinuousClock.now
    wait.cancel()
    do {
      _ = try await wait.value
      preconditionFailure("A cancelled wait must throw")
    } catch is CancellationError {}
    precondition(ContinuousClock.now - cancelling < .milliseconds(500))
    try await inbox.finish(id: cancelled.id.uuidString, applied: false, reviewed: true)
    let left = try await inbox.pending()
    precondition(left.isEmpty)

    // A cold start, which loads Leve's JavaScript first, gets eight seconds.
    let cold = LeveActivityInbox(root: root.appendingPathComponent("cold"))
    let slow = try await cold.enqueue(source: "activity", target: "slow:log")
    let coldStart = ContinuousClock.now
    let coldApplied = try await cold.result(for: slow.id, waitForStartup: true)
    precondition(!coldApplied && ContinuousClock.now - coldStart >= .milliseconds(7_900))
  }

  // Timings wait in the App Group only while the app records them, and only the latest are kept.
  static func verifyTimingRecords() {
    let suite = "LeveActivityTapRecovery.timings"
    let defaults = UserDefaults(suiteName: suite)!
    defaults.removePersistentDomain(forName: suite)
    let start = Date(timeIntervalSince1970: 1_765_400_000)

    // An App Store build never turns recording on, so nothing is kept.
    LeveActivityTiming.record("rest update", 12, defaults: defaults, now: start)
    precondition(LeveActivityTiming.take(defaults: defaults).isEmpty)

    LeveActivityTiming.setRecording(true, defaults: defaults)
    LeveActivityTiming.record("layout", .nan, defaults: defaults, now: start)
    for i in 0..<(LeveActivityTiming.limit + 5) {
      LeveActivityTiming.record("rest work", Double(i), defaults: defaults,
                                now: start.addingTimeInterval(Double(i)))
    }
    let kept = LeveActivityTiming.take(defaults: defaults)
    precondition(kept.count == LeveActivityTiming.limit)
    precondition(kept.first?["ms"] as? Double == 5)
    precondition(kept.last?["ms"] as? Double == Double(LeveActivityTiming.limit + 4))
    precondition(kept.last?["at"] as? Double == (start.timeIntervalSince1970 + Double(LeveActivityTiming.limit + 4)) * 1000)
    precondition(kept.allSatisfy { $0["stage"] as? String == "rest work" })
    // Taken once: the next look finds only what came after.
    precondition(LeveActivityTiming.take(defaults: defaults).isEmpty)

    // Logged stages are kept in the order they finished once an intent flushes, before it returns.
    for (i, name) in ["button process age", "rest work", "button total"].enumerated() {
      LeveActivityTiming.stage(name, Double(i), defaults: defaults)
    }
    LeveActivityTiming.flush()
    let flushed = LeveActivityTiming.take(defaults: defaults).compactMap { $0["stage"] as? String }
    precondition(flushed == ["button process age", "rest work", "button total"])

    // Turning recording off also drops what was waiting.
    LeveActivityTiming.record("rest alert", 4, defaults: defaults, now: start)
    LeveActivityTiming.setRecording(false, defaults: defaults)
    precondition(LeveActivityTiming.take(defaults: defaults).isEmpty)
    LeveActivityTiming.record("rest alert", 4, defaults: defaults, now: start)
    precondition(LeveActivityTiming.take(defaults: defaults).isEmpty)
    defaults.removePersistentDomain(forName: suite)
  }

  // The presentations of one update share a layout run per environment, for a second at most.
  static func verifyLayoutCache() {
    let cache = LeveLayoutCache<[String: Any]>(capacity: 2)
    var runs = 0
    let make = { () -> [String: Any]? in
      runs += 1
      return ["banner": runs]
    }
    let light = LeveLayoutCache<[String: Any]>.key(
      name: "LeveWorkout", layout: "layout", props: "{\"set\":1}",
      environment: ["colorScheme": "light", "isStale": false]
    )
    let lightAgain = LeveLayoutCache<[String: Any]>.key(
      name: "LeveWorkout", layout: "layout", props: "{\"set\":1}",
      environment: ["isStale": false, "colorScheme": "light"]
    )
    let dark = LeveLayoutCache<[String: Any]>.key(
      name: "LeveWorkout", layout: "layout", props: "{\"set\":1}",
      environment: ["colorScheme": "dark", "isStale": false]
    )
    let stale = LeveLayoutCache<[String: Any]>.key(
      name: "LeveWorkout", layout: "layout", props: "{\"set\":1}",
      environment: ["colorScheme": "light", "isStale": true]
    )
    let nextSet = LeveLayoutCache<[String: Any]>.key(
      name: "LeveWorkout", layout: "layout", props: "{\"set\":2}",
      environment: ["colorScheme": "light", "isStale": false]
    )
    precondition(light == lightAgain && light != dark && light != stale && light != nextSet)

    let start = ContinuousClock.now
    precondition(cache.value(for: light, now: start, make: make)?["banner"] as? Int == 1)
    precondition(cache.value(for: lightAgain, now: start, make: make)?["banner"] as? Int == 1)
    precondition(cache.value(for: dark, now: start, make: make)?["banner"] as? Int == 2)
    precondition(cache.value(for: light, now: start, make: make)?["banner"] as? Int == 1)
    precondition(runs == 2)
    // Only the latest two are kept: the next set's run pushes out the oldest.
    precondition(cache.value(for: nextSet, now: start, make: make)?["banner"] as? Int == 3)
    precondition(cache.value(for: dark, now: start, make: make)?["banner"] as? Int == 2)
    precondition(cache.value(for: light, now: start, make: make)?["banner"] as? Int == 4)
    // The layout reads the clock, so a result lasts a second.
    precondition(cache.value(for: light, now: start + .milliseconds(999), make: make)?["banner"] as? Int == 4)
    precondition(cache.value(for: light, now: start + .seconds(1), make: make)?["banner"] as? Int == 5)
    // A failed run isn't kept.
    precondition(cache.value(for: stale, now: start + .seconds(1)) { nil } == nil)
    precondition(cache.value(for: stale, now: start + .seconds(1), make: make)?["banner"] as? Int == 6)
    precondition(runs == 6)
  }

  static func verifyLogDeadline() {
    let button = "leve1.process.1.90000.digest:log"
    var props: [String: Any] = [
      "canLog": true, "token": "leve1.process.1.100000.digest", "restEnd": 100_000.0
    ]
    precondition(canLogLeveActivity(target: button, props: props, now: 110_000))
    props["restEnd"] = 120_000.0
    precondition(!canLogLeveActivity(target: button, props: props, now: 110_000))
    props["restEnd"] = 0.0
    precondition(canLogLeveActivity(target: button, props: props, now: 110_000))
    precondition(!canLogLeveActivity(target: "leve1.process.2.0.digest:log", props: props, now: 110_000))
    props["canLog"] = false
    precondition(!canLogLeveActivity(target: button, props: props, now: 110_000))
    props["canLog"] = true

    // Log carries the adjustment −1 and +1 left, and only the one the activity shows now logs.
    let ticket = "leve1.process.1.0.digest"
    props["reps"] = 8
    props["repsDelta"] = 2
    precondition(canLogLeveActivity(target: "\(ticket):log+2", props: props, now: 110_000))
    for stale in ["log", "log+1", "log-2"] {
      precondition(!canLogLeveActivity(target: "\(ticket):\(stale)", props: props, now: 110_000))
    }
    props["repsDelta"] = -1
    precondition(canLogLeveActivity(target: "\(ticket):log-1", props: props, now: 110_000))
    props["repsDelta"] = 6
    for malformed in ["log+6", "log+", "log+06", "log6", "log 6", "log+6:log", "logs"] {
      precondition(!canLogLeveActivity(target: "\(ticket):\(malformed)", props: props, now: 110_000))
    }
    // A set without reps has no adjustment, whatever the props say.
    props["reps"] = NSNull()
    precondition(canLogLeveActivity(target: "\(ticket):log", props: props, now: 110_000))
    precondition(!canLogLeveActivity(target: "\(ticket):log+6", props: props, now: 110_000))
    // An activity from before −1 and +1 has neither field.
    props.removeValue(forKey: "reps")
    props.removeValue(forKey: "repsDelta")
    precondition(canLogLeveActivity(target: "\(ticket):log", props: props, now: 110_000))
    precondition(!canLogLeveActivity(target: "\(ticket):log-1", props: props, now: 110_000))
  }

  static func verifyLogReview() {
    let ticket = "leve1.process.1.0.digest"
    let target = "\(ticket):log+2"
    let shown: [String: Any] = [
      "canLog": true, "token": ticket, "restEnd": 0.0, "reps": 8, "repsDelta": 2
    ]
    for changed in [
      ["token": "leve1.process.2.0.next-set"],
      ["repsDelta": 3],
      ["restEnd": 120_000.0],
    ] as [[String: Any]] {
      var props = shown.merging(changed) { _, value in value }
      precondition(!markLeveLogForReview(target: target, props: &props, now: 100_000))
      precondition(props["logReviewTarget"] == nil)
    }

    var props = shown
    precondition(markLeveLogForReview(target: target, props: &props, now: 100_000))
    precondition(props["logReviewTarget"] as? String == target)
    // A timed-out save can still finish using the original ticket.
    precondition(canLogLeveActivity(target: target, props: props, now: 100_000))

    // Both orders of a rest-expiry publication and a late failure show Review for this set.
    let refreshed = shown.merging(["token": "leve1.process.2.0.digest"]) { _, value in value }
    var reviewAfterRefresh = refreshed
    precondition(markLeveLogForReview(target: target, props: &reviewAfterRefresh, now: 100_000))
    var reviewBeforeRefresh = refreshed
    precondition(markLeveLogForReview(target: props["logReviewTarget"] as? String,
                                      props: &reviewBeforeRefresh, now: 100_000))
    precondition(reviewAfterRefresh["logReviewTarget"] as? String == target)
    precondition(reviewBeforeRefresh["logReviewTarget"] as? String == target)
  }

  static func verifyRepsActions() {
    let ticket = "leve1.process.1.0.digest"
    let extra = "\(ticket):extra"
    let fewer = "\(ticket):fewer"
    var props: [String: Any] = [
      "canLog": true, "token": ticket, "restEnd": 0.0, "reps": 2, "title": "Push A"
    ]
    precondition(LeveRepsAction(target: fewer) == .fewer && LeveRepsAction(target: extra) == .extra)
    // Rest and reps targets never stand for each other, and neither is a Log.
    precondition(LeveRepsAction(target: "\(ticket):more") == nil)
    precondition(LeveRepsAction(target: "leveRest.rest-1:extra") == nil)
    precondition(LeveRestAction(target: fewer) == nil && LeveRestAction(target: extra) == nil)
    precondition(LeveRepsAction(target: "\(ticket):log+1") == nil)
    precondition(!canLogLeveActivity(target: extra, props: props, now: 100_000))

    let up = LeveRepsAction.extra.change(target: extra, props: props, now: 100_000)
    precondition(up == LeveRepsChange(digest: "digest", delta: 1))
    up?.apply(to: &props)
    precondition(props["repsDelta"] as? Int == 1 && props["title"] as? String == "Push A")
    // A native Skip rewrites the deadline segment. Any other change makes the tap stale.
    let skipped = LeveRepsAction.extra.change(
      target: "leve1.process.1.90000.digest:extra", props: props, now: 100_000)
    precondition(skipped?.delta == 2)
    for stale in ["leve1.process.2.0.digest:extra", "leve1.other.1.0.digest:extra", "leve1.process.1.0.other:extra"] {
      precondition(LeveRepsAction.extra.change(target: stale, props: props, now: 100_000) == nil)
    }
    precondition(LeveRepsAction.fewer.change(target: extra, props: props, now: 100_000) == nil)
    // Not while resting, nor for a set that Log can't record or that has no reps.
    var resting = props
    resting["restEnd"] = 120_000.0
    precondition(LeveRepsAction.extra.change(target: extra, props: resting, now: 100_000) == nil)
    var blocked = props
    blocked["canLog"] = false
    precondition(LeveRepsAction.extra.change(target: extra, props: blocked, now: 100_000) == nil)
    var timed = props
    timed["reps"] = NSNull()
    precondition(LeveRepsAction.extra.change(target: extra, props: timed, now: 100_000) == nil)

    // Down to one rep, and no further.
    for expected in [0, -1] {
      let down = LeveRepsAction.fewer.change(target: fewer, props: props, now: 100_000)
      precondition(down?.delta == expected)
      down?.apply(to: &props)
    }
    precondition(LeveRepsAction.fewer.change(target: fewer, props: props, now: 100_000) == nil)
    // At most five either way.
    props["reps"] = 20
    props["repsDelta"] = 5
    precondition(LeveRepsAction.extra.change(target: extra, props: props, now: 100_000) == nil)
    precondition(LeveRepsAction.fewer.change(target: fewer, props: props, now: 100_000)?.delta == 4)
    props["repsDelta"] = -5
    precondition(LeveRepsAction.fewer.change(target: fewer, props: props, now: 100_000) == nil)

    // After a rest ran out on the Lock Screen (no app to republish), the activity is stale and its
    // rest is over: −1 and +1 still apply, and the passed stale date is dropped with them.
    var ranOut = props
    ranOut["repsDelta"] = 0
    ranOut["restEnd"] = 90_000.0
    precondition(LeveRepsAction.extra.change(target: extra, props: ranOut, now: 100_000)?.delta == 1)
    let now = Date(timeIntervalSince1970: 100)
    precondition(leveRepsStaleDate(Date(timeIntervalSince1970: 90), now: now) == nil)
    precondition(leveRepsStaleDate(nil, now: now) == nil)
    let ahead = Date(timeIntervalSince1970: 120)
    precondition(leveRepsStaleDate(ahead, now: now) == ahead)
  }

  static func verifyRepsOverride() {
    repsDefaults.removePersistentDomain(forName: repsSuite)
    LeveRepsOverride(defaults: repsDefaults).store(LeveRepsChange(digest: "set-a", delta: 2))
    // The next process finds it, for that set only.
    let next = LeveRepsOverride(defaults: repsDefaults)
    precondition(next.delta(for: "set-a") == 2 && next.delta(for: "set-b") == nil)
    // Leve republishes the same set, from a new process, with no adjustment: it is kept. A new
    // set starts from none.
    let same: [String: Any] = ["token": "leve1.new-process.7.0.set-a", "reps": 8, "repsDelta": 0]
    precondition(next.change(for: same) == LeveRepsChange(digest: "set-a", delta: 2))
    var republished = same
    next.change(for: same)?.apply(to: &republished)
    precondition(republished["repsDelta"] as? Int == 2)
    precondition(next.change(for: ["token": "leve1.new-process.8.0.set-b", "reps": 8]) == nil)
    precondition(next.change(for: ["token": "leve1.new-process.7.0.set-a", "reps": NSNull()]) == nil)
    precondition(next.change(for: ["token": "leve1.new-process.7.0.-", "reps": 8]) == nil)
    // Clearing another set's adjustment leaves this one. Once Leve has typed it in, it is gone.
    next.clear(for: "set-b")
    precondition(next.delta(for: "set-a") == 2)
    next.clear(for: "set-a")
    precondition(next.delta(for: "set-a") == nil)
    precondition(LeveRepsOverride(defaults: repsDefaults).delta(for: "set-a") == nil)
    repsDefaults.removePersistentDomain(forName: repsSuite)
  }

  static func verifyRestActions() {
    let less = "leveRest.rest-1:less"
    let more = "leveRest.rest-1:more"
    let skip = "leveRest.rest-1:skip"
    var props: [String: Any] = [
      "token": "leve1.previous-ticket", "restKey": "rest-1",
      "restStart": 90_000.0, "restEnd": 150_000.0, "title": "Push A"
    ]
    let shortened = LeveRestAction(target: less)?.change(target: less, props: props, now: 100_000)
    precondition(shortened == LeveRestChange(key: "rest-1", start: 75_000, end: 135_000))
    precondition(shortened?.staleDate?.timeIntervalSince1970 == 135)
    shortened?.apply(to: &props)
    precondition(props["title"] as? String == "Push A")
    precondition(LeveRestAction.less.change(target: less, props: props, now: 101_000)?.end == 120_000)
    precondition(LeveRestAction.more.change(target: more, props: props, now: 101_000)?.end == 150_000)
    precondition(LeveRestAction.less.change(target: less, props: props, now: 125_000)?.end == 0)
    precondition(LeveRestAction.more.change(target: more, props: props, now: 135_000) == nil)
    // Ready, shown once a rest ran out with Leve suspended, is Skip: it still ends that rest.
    precondition(LeveRestAction.skip.change(target: skip, props: props, now: 140_000)
      == LeveRestChange(key: "rest-1", start: 0, end: 0))
    // Ending the rest, by Skip, Ready or a −15 past the end, starts Log's pause; a nudge doesn't.
    precondition(LeveRestAction.skip.change(target: skip, props: props, now: 140_000)?.endsRest == true)
    precondition(LeveRestAction.less.change(target: less, props: props, now: 125_000)?.endsRest == true)
    precondition(LeveRestAction.more.change(target: more, props: props, now: 101_000)?.endsRest == false)
    // −15 and +15 change nothing once the rest is over.
    precondition(LeveRestAction.less.change(target: less, props: props, now: 140_000) == nil)
    // A press that changed nothing is drawn again only while the rest runs: after it, drawing the
    // activity again would bring in Log without a tap on Ready.
    precondition(leveRedrawsUnchangedRest(props: props, now: 101_000))
    precondition(!leveRedrawsUnchangedRest(props: props, now: 134_500))
    precondition(!leveRedrawsUnchangedRest(props: props, now: 140_000))
    precondition(!leveRedrawsUnchangedRest(props: ["restEnd": 0.0], now: 140_000))
    // A Log tap this soon after Ready ended a rest is a second tap on Ready: it never logs.
    precondition(leveIsLogTarget("leve1.e.2.0.digest:log"))
    precondition(leveIsLogTarget("leve1.e.2.0.digest:log+2") && leveIsLogTarget("leve1.e.2.0.digest:log-1"))
    precondition(!leveIsLogTarget("leve1.e.2.0.digest:fewer") && !leveIsLogTarget("leveRest.rest-1:skip"))
    precondition(!leveLogTooSoonAfterReady(readyAt: nil, now: 140_000))
    precondition(leveLogTooSoonAfterReady(readyAt: 140_000, now: 140_000))
    precondition(leveLogTooSoonAfterReady(readyAt: 140_000, now: 141_499))
    precondition(!leveLogTooSoonAfterReady(readyAt: 140_000, now: 141_500))
    precondition(!leveLogTooSoonAfterReady(readyAt: 140_000, now: 139_000))
    let readyTap = LeveReadyTap()
    precondition(!readyTap.blocksLog(target: "leve1.e.2.0.digest:log", now: 140_000))
    readyTap.mark(now: 140_000)
    precondition(readyTap.blocksLog(target: "leve1.e.2.0.digest:log", now: 140_500))
    precondition(!readyTap.blocksLog(target: "leve1.e.2.0.digest:extra", now: 140_500))
    precondition(!readyTap.blocksLog(target: "leve1.e.2.0.digest:log", now: 142_000))
    precondition(LeveRestAction.skip.change(target: "leveRest.old:skip", props: props, now: 101_000) == nil)
    precondition(LeveRestAction(target: "leve1.previous-ticket:skip") == .skip)
    precondition(LeveRestAction(target: "leve1.previous-ticket:log") == nil)
    let skipped = LeveRestAction.skip.change(target: skip, props: props, now: 101_000)
    precondition(skipped == LeveRestChange(key: "rest-1", start: 0, end: 0))
    precondition(skipped?.staleDate == nil)
    skipped?.apply(to: &props)
    precondition(LeveRestAction.more.change(target: more, props: props, now: 102_000) == nil)
  }

}
