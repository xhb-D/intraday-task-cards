import Foundation

// Explicit protocol2 integration runtime. Configuration is applied copy only; no editor, merge or browser run-intent.
public final class IntegrationRuntime {
    public let store:AppliedSnapshotStore
    public private(set) var scheduler:NativeScheduler?
    public private(set) var preferences=OutputPreferences()
    public private(set) var lastOutput:[String:Any]?
    private let clock:()->Double
    private let arm:(Double,@escaping()->Void)->Int
    private let cancel:(Int)->Void
    private let output:(ScheduleEvent,OutputPreferences,@escaping()->Bool,@escaping(OutputResult)->Void)->Void
    private let stop:()->Void
    private let voices:()->[NativeVoice]
    private let log:([String:Any])->Void
    // In-memory high-water marks only: a backwards clock must not replay an already emitted slot/kind target.
    private var outputHighWater:[String:Double]=[:]
    private let launchManaged:Bool
    public let requiresPage: Bool
    private let uptime: () -> TimeInterval
    private var controlPage: UUID?
    private var pageDeadline: TimeInterval = 0
    private var pageEvents: [UUID: ScheduleEvent] = [:]
    private lazy var lifecycle = NativeLifecycle(launchManaged:launchManaged,clock:clock,
        running:{[weak self] in self?.scheduler?.running == true},pause:{[weak self] in self?.scheduler?.pause()},
        resume:{[weak self] in self?.scheduler?.start()},rebase:{[weak self] in self?.scheduler?.rebase()},
        stop:{[weak self] in self?.stop()},log:log)
    public static let capabilities:[String:Any]=["scheduler":"natural-five-slot-v1","sound":true,"speech":true,"notification":false,"notificationReason":"apple-signing-required","appliedSnapshot":true]
    public init(store:AppliedSnapshotStore,clock:@escaping()->Double,arm:@escaping(Double,@escaping()->Void)->Int,cancel:@escaping(Int)->Void,
                output:@escaping(ScheduleEvent,OutputPreferences,@escaping()->Bool,@escaping(OutputResult)->Void)->Void,stop:@escaping()->Void,voices:@escaping()->[NativeVoice],launchManaged:Bool=false,
                requiresPage:Bool=false,uptime:@escaping()->TimeInterval={ProcessInfo.processInfo.systemUptime},log:@escaping([String:Any])->Void={_ in}){
        self.launchManaged=launchManaged;self.store=store;self.clock=clock;self.arm=arm;self.cancel=cancel;self.output=output;self.stop=stop;self.voices=voices;self.log=log
        self.requiresPage = requiresPage; self.uptime = uptime
        if let snapshot=store.snapshot {try! install(snapshot)} // Store has validated full model; new scheduler is always PAUSED.
    }
    private func encoded<T:Encodable>(_ v:T)->Any {try! JSONSerialization.jsonObject(with:JSONEncoder().encode(v))}
    public var health:[String:Any] {
        var capabilities = Self.capabilities
        if requiresPage { capabilities["pageBoundPlayback"] = true }
        return ["ok":true,"helperVersion":requiresPage ? "0.5.1-page-bound" : "0.3.0-phase3c-dev","protocolVersion":2,"capabilities":capabilities]
    }
    public var status:[String:Any] {
        var result = health
        result["runtimeState"] = lifecycle.intendedRunning ? "RUNNING" : "PAUSED"
        result.merge(lifecycle.diagnostics){_,new in new}
        result["snapshotState"] = store.state
        result["appliedRevision"] = store.snapshot.map { $0.canonicalRevision as Any } ?? NSNull()
        result["appliedConfigHash"] = store.snapshot.map { $0.configHash as Any } ?? NSNull()
        result["appliedAt"] = store.snapshot.map { $0.appliedAt as Any } ?? NSNull()
        result["nextEvents"] = scheduler.map { encoded($0.pendingEvents) } ?? []
        result["plans"] = scheduler.map { encoded($0.plans) } ?? []
        result["eligibleSlots"] = scheduler.map { encoded($0.config.eligible) } ?? []
        result["outputCount"] = scheduler?.outputCount ?? 0
        result["staleCount"] = scheduler?.staleCount ?? 0
        result["lastOutput"] = lastOutput as Any? ?? NSNull()
        result["persistenceError"] = store.lastError as Any? ?? NSNull()
        return result
    }
    private func install(_ snapshot:AppliedSnapshot)throws {
        let data=snapshot.configData,config=try ChimeSnapshot.decode(data)
        if let current=scheduler {
            if current.config != config {
                let changed=zip(current.config.slots,config.slots).filter{$0 != $1}.map{$1.slotId}
                try current.apply(data,changedSlotId:changed.count==1 ? changed[0]:nil)
            }
        }else{
            scheduler=NativeScheduler(config:config,clock:clock,arm:arm,cancel:cancel,output:{[weak self] event in
                guard let self else{return}
                if self.requiresPage {
                    guard self.pageIsLive else { return }
                    self.discardExpiredEvents()
                    self.pageEvents[UUID()] = event
                } else { self.emitScheduled(event) }
            },log:{[weak self] row in self?.log(row.merging(["type":"scheduler"]){_,new in new})})
        }
        preferences=try OutputPreferences.decode(data)
    }
    public func apply(_ raw:[String:Any])throws {
        // Validate before persistence. install cannot reject a valid full snapshot/target diff.
        let next=try store.apply(raw,at:clock());try install(next)
    }
    private func startScheduler() throws {
        try lifecycle.requireActive()
        guard store.state == "VALID", let scheduler else { throw IntegrationFailure("CONFIG_REQUIRED","Apply a valid canonical snapshot before START") }
        if !scheduler.running { scheduler.start() }
    }
    public func start() throws {
        guard !requiresPage else { throw IntegrationFailure("PAGE_REQUIRED", "请使用支持关页即停的新版看板开始报时。") }
        try startScheduler()
    }
    private var pageIsLive: Bool { controlPage != nil && uptime() < pageDeadline }
    public func startPage(_ id: UUID) throws {
        if !pageIsLive, controlPage != nil { pause() }
        guard controlPage == nil || controlPage == id else { throw IntegrationFailure("PAGE_BUSY", "另一张看板正在控制后台报时。") }
        try startScheduler()
        controlPage = id
        pageDeadline = uptime() + 4
    }
    private func authorizePage(_ id: UUID) throws {
        if !pageIsLive, controlPage != nil { pause() }
        guard controlPage == id, pageIsLive else { throw IntegrationFailure("PAGE_REQUIRED", "看板连接已结束，请重新点击开始报时。") }
        pageDeadline = uptime() + 4
    }
    private func discardExpiredEvents() {
        let now = clock()
        pageEvents = pageEvents.filter { now >= $0.value.targetAt && now - $0.value.targetAt <= 3000 }
    }
    public func pollPage(_ id: UUID) throws -> [String] {
        try authorizePage(id)
        discardExpiredEvents()
        return pageEvents.keys.map(\.uuidString)
    }
    public func playPage(_ id: UUID, events: [UUID]) throws {
        try authorizePage(id)
        discardExpiredEvents()
        let acknowledged = events.compactMap { pageEvents.removeValue(forKey: $0) }.sorted { $0.targetAt < $1.targetAt }
        for event in acknowledged { emitScheduled(event) }
    }
    public func stopPage(_ id: UUID) { if controlPage == id { pause() } }
    public func pause(){
        controlPage = nil; pageEvents.removeAll()
        lifecycle.cancelResume(); scheduler?.pause(); stop()
    }
    public func willSleep(){if requiresPage && controlPage != nil { pause() }; lifecycle.sleep()}
    public func didWake(){lifecycle.wake()}
    public func clockChanged(reason:String="clock-change"){pageEvents.removeAll();lifecycle.changedClock(reason:reason)}
    public func watchdog(){
        if requiresPage && controlPage != nil && !pageIsLive { pause() }
        if lifecycle.state == "ACTIVE"{scheduler?.watchdog()}
    }
    public func preview()throws {try lifecycle.requireActive();guard store.state=="VALID" else{throw IntegrationFailure("CONFIG_REQUIRED","Apply a valid snapshot before preview")};let now=clock();emit(ScheduleEvent(kind:"preview",targetAt:now,boundaryAt:now),allowed:{true})}
    public var nativeVoices:[String:Any] {health.merging(["voices":encoded(voices().filter{$0.language.lowercased().hasPrefix("zh-")})]){_,new in new}}
    private func emitScheduled(_ event: ScheduleEvent) {
        emit(event, allowed: { [weak self] in
            guard let self, let current = self.scheduler, current.running,
                  !self.requiresPage || self.pageIsLive else { return false }
            return current.config.eligible.contains { event.slotIds?.contains($0.slotId) == true }
        })
    }
    private func emit(_ incoming:ScheduleEvent,allowed:@escaping()->Bool){
        var event=incoming
        if event.kind != "preview" {
            let ids=(event.slotIds ?? []).filter { id in event.targetAt > (outputHighWater["\(id):\(event.kind)"] ?? -Double.infinity) }
            guard !ids.isEmpty else {log(["type":"lifecycle","event":"replay-suppressed","kind":event.kind,"targetAt":event.targetAt]);return}
            event.slotIds=ids
            for id in ids {outputHighWater["\(id):\(event.kind)"]=event.targetAt}
        }
        let id=UUID().uuidString,actual=clock(),ticket=lifecycle.epoch
        output(event,preferences,{[weak self] in guard let self else{return false};return self.lifecycle.state == "ACTIVE" && self.lifecycle.epoch == ticket && allowed()}){[weak self] result in guard let self else{return};let row:[String:Any]=["type":"output","eventId":id,"kind":event.kind,"targetAt":event.targetAt,"slotIds":event.slotIds ?? [],"actualAt":actual,"resultAt":self.clock(),"result":self.encoded(result)];self.lastOutput=row;self.log(row)}
    }
}
