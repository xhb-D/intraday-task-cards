import Foundation

public struct NativeSlotPlan: Codable, Equatable {
    public let slotId: String
    public let boundaryAt: Double
    public let earlyAt: Double?
    public let earlySeconds: Int
    public let periodMinutes: Int
}

// Main-queue confined by the native wrapper. Business time is injected epoch milliseconds.
// Timers only attempt already-computed absolute targets; they are never period truth.
public final class NativeScheduler {
    public private(set) var config: ChimeSnapshot
    public private(set) var running = false
    public private(set) var plans: [NativeSlotPlan] = [] // JS Map insertion order, not a sorted dictionary.
    public private(set) var outputCount = 0
    public private(set) var staleCount = 0
    public private(set) var lastOutput: ScheduleEvent?
    private let clock: () -> Double
    private let arm: (Double, @escaping () -> Void) -> Int
    private let cancel: (Int) -> Void
    private let output: (ScheduleEvent) -> Void
    private let log: ([String:Any]) -> Void
    private var generation = 0
    private var timers: [(key: String, id: Int, event: ScheduleEvent)] = []
    public var pendingEvents: [ScheduleEvent] { timers.map { $0.event } }
    public init(config: ChimeSnapshot, clock: @escaping () -> Double, arm: @escaping (Double, @escaping () -> Void) -> Int,
                cancel: @escaping (Int) -> Void, output: @escaping (ScheduleEvent) -> Void, log: @escaping ([String:Any]) -> Void = { _ in }) {
        self.config=config; self.clock=clock; self.arm=arm; self.cancel=cancel; self.output=output; self.log=log
    }
    public func start() { running=true; scheduleAll() }
    public func pause() { running=false; clearTimers(); plans=[] }
    public func rebase() {
        guard running else { return }
        clearTimers(); plans=[]; scheduleAll()
    }
    public func apply(_ data: Data, changedSlotId: String? = nil) throws {
        let next = try ChimeSnapshot.decode(data)
        if let id = changedSlotId {
            guard ChimeSnapshot.slotIds.contains(id) else { throw POCError("Unknown changed slot ID") }
            // A targeted adapter must not silently ignore changes to other slots.
            guard zip(config.slots,next.slots).allSatisfy({ $0.slotId == id || $0 == $1 }) else { throw POCError("Targeted config changes more than one slot") }
        }
        config=next // Validation is atomic; an invalid input retains the last applied snapshot and timers.
        guard running else { return }
        if let id = changedSlotId, let slot = config.slots.first(where: { $0.slotId == id }) {
            if slot.enabled && !slot.paused { reschedule(slot) } else { plans.removeAll { $0.slotId == id } }
        }
        scheduleAll()
    }
    public func watchdog() {
        guard running else { return }
        let now=clock()
        for plan in plans where plan.boundaryAt <= now {
            if let slot=config.eligible.first(where: { $0.slotId == plan.slotId }) { reschedule(slot) }
        }
        recompute()
    }
    private func reschedule(_ slot: ChimeSlot) {
        let now=clock()
        do {
            let boundary=try NativeMath.nextBoundary(periodMinutes:slot.periodMinutes,nowMs:now)
            let early=try NativeMath.earlyTarget(boundaryMs:boundary,seconds:slot.earlySeconds,nowMs:now)
            let plan=NativeSlotPlan(slotId:slot.slotId,boundaryAt:boundary,earlyAt:early,earlySeconds:slot.earlySeconds,periodMinutes:slot.periodMinutes)
            if let i=plans.firstIndex(where:{$0.slotId==slot.slotId}) { plans[i]=plan } else { plans.append(plan) }
        } catch { pause(); log(["reason":"invalid-clock","message":String(describing:error)]) }
    }
    private func scheduleAll() {
        guard running else { return }
        let allowed=Set(config.eligible.map(\.slotId));plans.removeAll { !allowed.contains($0.slotId) }
        for slot in config.eligible {
            let prior=plans.first { $0.slotId==slot.slotId }
            let same=prior?.periodMinutes == slot.periodMinutes && prior?.earlySeconds == slot.earlySeconds
            if !same || prior == nil || prior!.boundaryAt <= clock() { reschedule(slot) }
            if !running { return }
        }
        recompute()
    }
    private func clearTimers() {
        generation += 1
        for timer in timers { cancel(timer.id) }
        timers=[]
    }
    private func slotEvents() -> [ScheduleEvent] {
        let eligible=Set(config.eligible.map(\.slotId));var result:[ScheduleEvent]=[]
        for plan in plans where eligible.contains(plan.slotId) {
            result.append(ScheduleEvent(kind:"main",targetAt:plan.boundaryAt,boundaryAt:plan.boundaryAt,slotId:plan.slotId))
            if let early=plan.earlyAt, early > clock() { result.append(ScheduleEvent(kind:"early",targetAt:early,boundaryAt:plan.boundaryAt,earlySeconds:plan.earlySeconds,slotId:plan.slotId)) }
        }
        return result
    }
    private func recompute() {
        clearTimers();guard running else { return }
        let ticket=generation
        for event in NativeMath.merge(slotEvents()) {
            let key="\(event.kind):\(event.targetSecond!)"
            let id=arm(event.targetAt) { [weak self] in
                guard let self, self.running, self.generation==ticket else { return }
                self.fire(key,event)
            }
            timers.append((key,id,event))
        }
    }
    private func fire(_ key: String, _ event: ScheduleEvent) {
        timers.removeAll { $0.key==key }
        guard running else { return }
        let actual=clock(),late=actual-event.targetAt
        if event.kind == "main" && late > 1500 {
            staleCount += 1
            log(["reason":"stale-main","slotIds":event.slotIds ?? [],"kind":event.kind,"targetAt":event.targetAt,"actualAt":actual,"lateMs":late])
            for id in event.slotIds ?? [] {if let slot=config.slots.first(where:{$0.slotId==id}){reschedule(slot)}}
            scheduleAll();return
        }
        if event.kind == "early" && actual >= event.boundaryAt! {
            staleCount += 1
            log(["reason":"early-at-or-after-main","slotIds":event.slotIds ?? [],"kind":event.kind,"targetAt":event.targetAt,"actualAt":actual,"lateMs":late])
            scheduleAll();return
        }
        let validIds=(event.slotIds ?? []).filter { id in
            guard config.eligible.contains(where:{$0.slotId==id}),let plan=plans.first(where:{$0.slotId==id}) else{return false}
            guard let target=event.kind == "main" ? plan.boundaryAt : plan.earlyAt else{return false}
            return floor(target/1000)==event.targetSecond
        }
        guard !validIds.isEmpty else { scheduleAll();return }
        var emitted=event;emitted.slotIds=validIds
        outputCount += 1;lastOutput=emitted
        log(["reason":"output","slotIds":validIds,"kind":event.kind,"targetAt":event.targetAt,"actualAt":actual,"lateMs":late])
        output(emitted)
        guard running else { return }
        if event.kind == "main" {
            for id in validIds {if let slot=config.slots.first(where:{$0.slotId==id}){reschedule(slot)}}
        }
        scheduleAll()
    }
}
