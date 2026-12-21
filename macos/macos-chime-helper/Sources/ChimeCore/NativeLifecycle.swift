import Foundation

// Main-queue lifecycle glue. Only same-process memory may remember a suspended RUNNING state.
// No lifecycle state is persisted; every newly constructed scheduler remains PAUSED.
public final class NativeLifecycle {
    public private(set) var state = "ACTIVE"
    public private(set) var epoch = 0
    public private(set) var suspendedWasRunning = false
    public private(set) var lastSleepAt: Double?
    public private(set) var lastWakeAt: Double?
    public private(set) var lastRebaseAt: Double?
    public private(set) var lastRebaseReason: String?
    public let launchManaged: Bool
    private let clock: () -> Double
    private let running: () -> Bool
    private let pause: () -> Void
    private let resume: () -> Void
    private let rebase: () -> Void
    private let stop: () -> Void
    private let log: ([String: Any]) -> Void
    public init(launchManaged: Bool = false, clock: @escaping () -> Double, running: @escaping () -> Bool,
                pause: @escaping () -> Void, resume: @escaping () -> Void, rebase: @escaping () -> Void,
                stop: @escaping () -> Void, log: @escaping ([String: Any]) -> Void = { _ in }) {
        self.launchManaged=launchManaged; self.clock=clock; self.running=running; self.pause=pause
        self.resume=resume; self.rebase=rebase; self.stop=stop; self.log=log
    }
    public var intendedRunning: Bool { state == "SUSPENDED" ? suspendedWasRunning : running() }
    public var diagnostics: [String: Any] {
        ["lifecycleState":state,"lifecycleEpoch":epoch,"launchManaged":launchManaged,
         "startupReason":launchManaged ? "launchd-managed" : "manual",
         "lastSleepAt":lastSleepAt as Any? ?? NSNull(),"lastWakeAt":lastWakeAt as Any? ?? NSNull(),
         "lastRebaseAt":lastRebaseAt as Any? ?? NSNull(),"lastRebaseReason":lastRebaseReason as Any? ?? NSNull()]
    }
    private func record(_ event: String) { log(diagnostics.merging(["type":"lifecycle","event":event,"at":clock(),"runtimeState":intendedRunning ? "RUNNING":"PAUSED"]){_,new in new}) }
    public func sleep() {
        guard state == "ACTIVE" else { return }
        suspendedWasRunning=running(); state="SUSPENDED"; epoch += 1; lastSleepAt=clock()
        pause(); stop(); record("will-sleep")
    }
    public func wake() {
        guard state == "SUSPENDED" else { return }
        let shouldResume=suspendedWasRunning; suspendedWasRunning=false; epoch += 1; state="ACTIVE"; lastWakeAt=clock()
        // pause discarded every old timer/generation; start computes fresh strictly-future boundaries.
        if shouldResume { resume(); lastRebaseAt=clock(); lastRebaseReason="wake" }
        record("did-wake")
    }
    public func cancelResume() { suspendedWasRunning=false; epoch += 1 }
    public func requireActive() throws {
        guard state == "ACTIVE" else { throw IntegrationFailure("LIFECYCLE_SUSPENDED","System sleep suspends START/preview") }
    }
    public func changedClock(reason: String) {
        epoch += 1; stop()
        if state == "ACTIVE", running() { rebase() }
        lastRebaseAt=clock(); lastRebaseReason=reason; record(reason)
    }
}

// Auxiliary watchdog, never schedule truth. Detect wall-clock discontinuity against a monotonic clock.
public struct WallClockGuard {
    private var wall: Double?
    private var monotonic: Double?
    public init() {}
    public mutating func reset(wall: Double, monotonic: Double) { self.wall=wall; self.monotonic=monotonic }
    public mutating func sample(wall: Double, monotonic: Double) -> Bool {
        defer { reset(wall:wall,monotonic:monotonic) }
        guard let priorWall=self.wall,let priorMono=self.monotonic else { return false }
        return abs((wall-priorWall)-(monotonic-priorMono)) > 1500
    }
}
