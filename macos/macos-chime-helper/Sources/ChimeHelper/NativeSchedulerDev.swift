import Foundation
import Dispatch
import Darwin
import ChimeCore
import AppKit
import CoreFoundation

// Phase3B formal output attached to frozen Phase3A scheduler. Dev-only stdio/POC acceptance shim; no production IPC or storage.
final class NativeSchedulerDev {
    private var scheduler: NativeScheduler?
    private var nextTimerId = 1
    private var timers: [Int:DispatchSourceTimer] = [:]
    private var watchdog: DispatchSourceTimer?
    private var activity: NSObjectProtocol?
    private var buffer = Data()
    private var preferences=OutputPreferences()
    private var rawSnapshot:[String:Any]?
    private var devServer:Server?
    private lazy var notificationDriver=CenterChimeNotification(log:emit)
    private lazy var formalOutput=NativeChimeOutput(sound:EngineChimeSound(),speech:SynthChimeSpeech(log:emit),notification:notificationDriver)
    private func emit(_ record: [String:Any]) {
        let data=try! JSONSerialization.data(withJSONObject:record,options:[.sortedKeys])
        FileHandle.standardOutput.write(data);FileHandle.standardOutput.write(Data([10]))
    }
    private func json<T:Encodable>(_ value:T)->Any { try! JSONSerialization.jsonObject(with:JSONEncoder().encode(value)) }
    private func arm(_ target: Double, _ callback: @escaping () -> Void) -> Int {
        let id=nextTimerId;nextTimerId+=1
        let source=DispatchSource.makeTimerSource(queue:.main)
        let sec=floor(target/1000), nanos=Int((target-sec*1000)*1000000)
        source.schedule(wallDeadline:DispatchWallTime(timespec:timespec(tv_sec:Int(sec),tv_nsec:nanos)),leeway:.milliseconds(20))
        source.setEventHandler { [weak self] in
            self?.timers.removeValue(forKey:id)?.cancel();callback();self?.reconcileActivity()
        }
        timers[id]=source;source.resume();return id
    }
    private func cancel(_ id: Int) { timers.removeValue(forKey:id)?.cancel() }
    private func reconcileActivity() {
        if scheduler?.running == true {
            if activity == nil {activity=ProcessInfo.processInfo.beginActivity(options:.userInitiatedAllowingIdleSystemSleep,reason:"Phase3A native scheduler smoke")}
            if watchdog == nil {
                let source=DispatchSource.makeTimerSource(queue:.main)
                source.schedule(deadline:.now()+10,repeating:10)
                source.setEventHandler { [weak self] in self?.scheduler?.watchdog();self?.reconcileActivity() }
                watchdog=source;source.resume()
            }
        } else {
            watchdog?.cancel();watchdog=nil
            if let held=activity {ProcessInfo.processInfo.endActivity(held);activity=nil}
        }
    }
    private func status() -> [String:Any] {
        ["schema":"phase3a-dev-stdio-v1","runtimeState":scheduler?.running == true ? "RUNNING":"PAUSED",
         "applied":scheduler != nil,"slots":scheduler.map{json($0.config.slots)} ?? [],
         "plans":scheduler.map{json($0.plans)} ?? [],"pendingEvents":scheduler.map{json($0.pendingEvents)} ?? [],
         "outputCount":scheduler?.outputCount ?? 0,"staleCount":scheduler?.staleCount ?? 0,
         "nowMs":Date().timeIntervalSince1970*1000,"outputPreferences":json(preferences),"speechRate":formalOutput.speechRate,
         "notificationIdentity":Bundle.main.bundleIdentifier ?? "unbundled-cli",
         "helperVersion":"0.1.0-poc","protocolVersion":1,"devOutputProtocol":"phase3b-only",
         "periodSeconds":(scheduler?.config.slots.first?.periodMinutes ?? 1)*60]
    }
    private func command(_ line: Data) {
        var id="",action=""
        do {
            guard let command=try JSONSerialization.jsonObject(with:line) as? [String:Any],let a=command["action"]as? String,let requestId=command["id"]as? String else {throw POCError("Dev action/id required")}
            id=requestId;action=a
            let allowed:Set<String>
            switch a {case "apply":allowed=["action","id","config","slotId"];case "output":allowed=["action","id","kind","boundaryMs","earlySeconds"];case "rate":allowed=["action","id","rate"];default:allowed=["action","id"]}
            guard Set(command.keys).isSubset(of:allowed) else {throw POCError("Unknown dev command field")}
            switch a {
            case "apply":
                guard let raw=command["config"] else {throw POCError("Config snapshot required")}
                if command["slotId"] != nil && !(command["slotId"] is String) {throw POCError("slotId must be a string")}
                let data=try JSONSerialization.data(withJSONObject:raw)
                try applySnapshot(data,slotId:command["slotId"]as? String)
            case "start":guard let current=scheduler else{throw POCError("No valid config applied")};current.start()
            case "pause":scheduler?.pause();formalOutput.stop()
            case "rebase":scheduler?.rebase()
            case "status":break
            case "voices":emit(["type":"voices","voices":json(formalOutput.voices().filter{$0.language.lowercased().hasPrefix("zh-")})])
            case "permission":
                formalOutput.requestNotificationPermission(preferences:preferences){[weak self] result in self?.emit(["type":"notification-permission","result":self?.json(result) ?? [:]])}
            case "authorization":notificationDriver.authorization{[weak self] state in self?.emit(["type":"notification-authorization","state":state.rawValue])}
            case "preview":
                let now=Date().timeIntervalSince1970*1000
                performOutput(ScheduleEvent(kind:"preview",targetAt:now,boundaryAt:now),source:"preview",allowed:{true})
            case "output":
                guard let kind=command["kind"]as? String,["early","main"].contains(kind),let target=command["boundaryMs"]as? NSNumber,
                      target.doubleValue.isFinite,CFGetTypeID(target) != CFBooleanGetTypeID(),let early=command["earlySeconds"]as? Int,(0...600).contains(early) else{throw POCError("Dev output requires kind/boundaryMs/earlySeconds")}
                performOutput(ScheduleEvent(kind:kind,targetAt:target.doubleValue,boundaryAt:target.doubleValue,earlySeconds:early),source:"manual-test",allowed:{true})
            case "rate":
                guard let rate=command["rate"]as? NSNumber,rate.doubleValue.isFinite,(0.4...0.6).contains(rate.doubleValue) else{throw POCError("Dev speech rate 0.4...0.6 required")}
                formalOutput.speechRate=rate.floatValue
            default:throw POCError("Unknown dev action")
            }
            reconcileActivity();emit(status().merging(["type":"reply","id":id,"action":action,"ok":true]){_,new in new})
        } catch {
            emit(status().merging(["type":"reply","id":id,"action":action,"ok":false,"error":String(describing:error)]){_,new in new})
        }
    }
    private func applySnapshot(_ data:Data,slotId:String?=nil)throws {
        if let id=slotId, !ChimeSnapshot.slotIds.contains(id){throw POCError("Unknown changed slot ID")}
        let nextPreferences=try OutputPreferences.decode(data),config=try ChimeSnapshot.decode(data)
        if let current=scheduler {
            // Output-only preference edits do not even invoke scheduler.apply/recompute.
            if current.config != config {try current.apply(data,changedSlotId:slotId)}
        } else {
            guard slotId==nil else{throw POCError("First apply must be full snapshot")}
            scheduler=NativeScheduler(config:config,clock:{Date().timeIntervalSince1970*1000},arm:arm,cancel:cancel,output:{[weak self] event in
                guard let self else{return};self.performOutput(event,source:"scheduler",allowed:{[weak self] in
                    guard let current=self?.scheduler,current.running else{return false}
                    return current.config.eligible.contains{event.slotIds?.contains($0.slotId)==true}
                })
            },log:{[weak self] event in self?.emit(event.merging(["type":"scheduler"]){_,new in new})})
        }
        preferences=nextPreferences;rawSnapshot=try JSONSerialization.jsonObject(with:data)as? [String:Any]
    }
    private func performOutput(_ event:ScheduleEvent,source:String,allowed:@escaping()->Bool){
        let eventId=UUID().uuidString,actualAt=Date().timeIntervalSince1970*1000
        formalOutput.emit(event,preferences:preferences,canOutput:allowed){[weak self] result in
            guard let self else{return}
            self.emit(["type":"output","eventId":eventId,"source":source,"kind":event.kind,"targetAt":event.targetAt,"slotIds":event.slotIds ?? [],"result":self.json(result),"actualAt":actualAt,"resultAt":Date().timeIntervalSince1970*1000])
            if source=="scheduler" {self.emit(["type":"native-sound","ok":result.sound.status=="ok","slotIds":event.slotIds ?? []])}
        }
    }
    private func startHTTPS()throws{
        let port:UInt16=17839,identity=try POCIdentity.load(label:POCIdentity.label)
        let router=DevControlRouter(port:port,status:status,configure:{[weak self] seconds in
            guard let self,var raw=self.rawSnapshot,var slots=raw["slots"]as? [[String:Any]] else{throw POCError("Apply dev snapshot via stdio before POC CONFIG")}
            slots[0]["preset"]="custom";slots[0]["minutes"]=seconds/60;raw["slots"]=slots
            try self.applySnapshot(JSONSerialization.data(withJSONObject:raw),slotId:"slot-1");self.reconcileActivity()
        },start:{[weak self] in
            guard let self,let current=self.scheduler else{throw POCError("No dev snapshot applied")};current.start();self.reconcileActivity()
        },pause:{[weak self] in self?.scheduler?.pause();self?.formalOutput.stop();self?.reconcileActivity()})
        devServer=try Server(port:port,handler:router.handle,identity:identity);devServer?.start()
    }
    func run(https:Bool) -> Never {
        setbuf(stdout,nil)
        if https {do{try startHTTPS()}catch{emit(["type":"error","message":String(describing:error)]);exit(1)}}
        emit(status().merging(["type":"ready"]){_,new in new})
        FileHandle.standardInput.readabilityHandler = { [weak self] handle in
            let data=handle.availableData
            DispatchQueue.main.async {
                guard let self else{return}
                if data.isEmpty {self.scheduler?.pause();self.formalOutput.stop();self.reconcileActivity();exit(0)}
                self.buffer.append(data)
                if self.buffer.count > 1048576 {self.emit(["type":"error","message":"Dev line too large"]);self.scheduler?.pause();exit(1)}
                while let index=self.buffer.firstIndex(of:10) {
                    let line=self.buffer.prefix(upTo:index);self.buffer.removeSubrange(...index)
                    if !line.isEmpty {self.command(Data(line))}
                }
            }
        }
        if Bundle.main.bundleIdentifier == "com.xhbd.ChimeHelper.Phase3B.Dev" {
            NSApplication.shared.setActivationPolicy(.accessory);NSApplication.shared.run()
        } else {RunLoop.main.run()}
        exit(0)
    }
}
func runNativeSchedulerDev(https:Bool=false) -> Never { NativeSchedulerDev().run(https:https) }
