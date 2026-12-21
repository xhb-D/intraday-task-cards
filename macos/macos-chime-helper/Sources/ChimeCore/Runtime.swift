import Foundation

// Phase 2 one-period transport, NOT the production five-slot schedule schema.
// Confined to the main queue in the executable; clock/timer/output injected for tests.
public final class Runtime {
    public private(set) var periodSeconds = 60
    public private(set) var running = false
    public private(set) var nextFireAt: Date?
    public private(set) var lastFireAt: Date?
    public private(set) var fireCount = 0
    public private(set) var skippedCount = 0
    public private(set) var audioError: String?
    private var generation = 0
    private let now: () -> Date
    private let arm: (Date, @escaping () -> Void) -> Void
    private let cancel: () -> Void
    private let sound: () throws -> Void
    private let log: (String) -> Void
    public init(now: @escaping () -> Date = Date.init, arm: @escaping (Date, @escaping () -> Void) -> Void, cancel: @escaping () -> Void, sound: @escaping () throws -> Void, log: @escaping (String) -> Void = { print($0) }) {
        self.now = now; self.arm = arm; self.cancel = cancel; self.sound = sound; self.log = log
    }
    public func configure(_ period: Int) throws {
        guard (15...86400).contains(period) else { throw POCError("periodSeconds must be an integer in 15...86400") }
        periodSeconds = period
        if running { resetTimer() }
    }
    public func start() { guard !running else { return }; running = true; resetTimer() }
    public func pause() { running = false; generation += 1; cancel(); nextFireAt = nil }
    private func resetTimer() {
        generation += 1; cancel()
        // Deliberately start-relative TEST period. Phase 3 needs Beijing natural boundaries.
        let target = now().addingTimeInterval(Double(periodSeconds))
        nextFireAt = target
        let ticket = generation
        arm(target) { [weak self] in
            guard let self, self.running, self.generation == ticket else { return }
            let actual = self.now()
            let delay = actual.timeIntervalSince(target)
            if delay >= 0 && delay <= 1.5 {
                self.fireCount += 1; self.lastFireAt = actual
                do { try self.sound(); self.audioError = nil } catch { self.audioError = String(describing: error) }
                self.log("FIRE count=\(self.fireCount) scheduled=\(target.ISO8601Format()) actual=\(actual.ISO8601Format()) lateMs=\(Int(delay * 1000)) audioError=\(self.audioError ?? "none")")
            } else {
                self.skippedCount += 1
                self.log("SKIP stale-or-early scheduled=\(target.ISO8601Format()) actual=\(actual.ISO8601Format())")
            }
            self.resetTimer() // Always one future node; never catch up missed events.
            self.log("NEXT \(self.nextFireAt!.ISO8601Format())")
        }
    }
    public var status: [String: Any] {
        ["ok": true, "helperVersion": "0.1.0-poc", "protocolVersion": 1,
         "runtimeState": running ? "RUNNING" : "PAUSED", "periodSeconds": periodSeconds,
         "nextFireAt": nextFireAt.map { $0.ISO8601Format() } as Any? ?? NSNull(),
         "lastFireAt": lastFireAt.map { $0.ISO8601Format() } as Any? ?? NSNull(),
         "fireCount": fireCount, "skippedCount": skippedCount, "audioError": audioError as Any? ?? NSNull()]
    }
}
public struct POCError: Error, CustomStringConvertible {
    public let description: String
    public init(_ message: String) { description = message }
}
