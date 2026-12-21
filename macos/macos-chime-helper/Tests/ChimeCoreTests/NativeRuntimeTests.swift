import XCTest
@testable import ChimeCore

final class NativeFakeClock {
    var now:Double; var nextId=1
    var timers:[Int:(Double,()->Void)] = [:]
    var armed:[()->Void] = []
    init(_ now:Double){self.now=now}
    func arm(_ target:Double,_ callback:@escaping()->Void)->Int {let id=nextId;nextId+=1;timers[id]=(max(target,now),callback);armed.append(callback);return id}
    func cancel(_ id:Int){timers.removeValue(forKey:id)}
    func advance(_ now:Double) {
        self.now=now;var guardCount=0
        while let due=timers.filter({$0.value.0<=now}).sorted(by:{$0.value.0==$1.value.0 ? $0.key<$1.key : $0.value.0<$1.value.0}).first {
            guardCount+=1;XCTAssertLessThan(guardCount,100);if guardCount>=100{return}
            timers.removeValue(forKey:due.key);due.value.1()
        }
    }
    var targets:[Double]{timers.values.map{$0.0}.sorted()}
}
final class NativeRuntimeTests:XCTestCase {
    let B=1735660800000.0
    func testDirectProductionSchedulerLifecycleOracle()throws {
        let fixture=try Oracle.load();var comparisons=0,mismatches=0
        for trace in Oracle.rows(fixture,"runtime") {
            let clock=NativeFakeClock(Oracle.num(trace,"startAt")),config=try ChimeSnapshot.decode(JSONSerialization.data(withJSONObject:trace["config"]!))
            var announced:[[String:Any]]=[]
            let scheduler=NativeScheduler(config:config,clock:{clock.now},arm:clock.arm,cancel:clock.cancel,output:{event in
                announced.append(["kind":event.kind,"boundaryAt":event.boundaryAt!,"earlySeconds":event.earlySeconds ?? 0,"actualAt":clock.now])
            })
            for (i,step) in Oracle.rows(trace,"steps").enumerated() {
                if let time=step["nowMs"]as? NSNumber{clock.now=time.doubleValue}
                switch step["op"]as! String {
                case "start":scheduler.start()
                case "pause":scheduler.pause()
                case "update","replace":try scheduler.apply(JSONSerialization.data(withJSONObject:step["config"]!),changedSlotId:step["slotId"]as? String)
                case "rebase":scheduler.rebase()
                case "watchdog":scheduler.watchdog()
                case "advance":clock.advance(clock.now)
                case "snapshot":break
                default:XCTFail("unknown trace action")
                }
                let actual:[String:Any]=["running":scheduler.running,"scheduledSlots":scheduler.plans.count,"pendingTargets":clock.targets,"announcements":announced]
                comparisons+=1
                if !Oracle.equal(actual,step["expected"]!) {mismatches+=1;XCTFail("runtime \(trace["id"]!) step\(i) mismatch actual=\(actual) expected=\(step["expected"]!)")}
            }
            scheduler.pause();XCTAssertTrue(clock.timers.isEmpty)
        }
        print("PHASE3A runtime oracle comparisons=\(comparisons) mismatches=\(mismatches)")
        try Oracle.metrics(name:"runtime",comparisons:comparisons,mismatches:mismatches)
        XCTAssertEqual(mismatches,0)
    }
    func config(_ periods:[Int],early:Int=0)throws->Data {
        let slots=(1...5).map {i->[String:Any] in ["slotId":"slot-\(i)","enabled":i<=periods.count,"paused":false,"preset":"custom","minutes":i<=periods.count ? periods[i-1]:5,"earlySeconds":early]}
        return try JSONSerialization.data(withJSONObject:["schemaVersion":1,"slots":slots,"voiceEnabled":false,"selectedVoiceURI":"","notifyEnabled":false,"legacyImport":["status":"defaults","sourceVersion":NSNull()]])
    }
    func harness(_ data:Data,_ now:Double)throws->(NativeScheduler,NativeFakeClock) {
        let c=NativeFakeClock(now)
        let s=NativeScheduler(config:try ChimeSnapshot.decode(data),clock:{c.now},arm:c.arm,cancel:c.cancel,output:{_ in})
        return(s,c)
    }
    func testGlobalPausePreservesSlotFlagsAndRejectsOldCallbacks()throws {
        let(s,c)=try harness(config([5,7]),B+60000);s.start();let old=c.armed
        let flags=s.config.slots;s.pause();XCTAssertEqual(s.config.slots,flags);XCTAssertTrue(c.timers.isEmpty)
        old.forEach{$0()};XCTAssertEqual(s.outputCount,0)
        c.now=B+11*60000;s.start();XCTAssertTrue(c.targets.allSatisfy{$0>c.now});old.forEach{$0()};XCTAssertEqual(s.outputCount,0)
    }
    func testRejectedConfigRetainsLastValidSnapshotAndPendingTimers()throws {
        let(s,c)=try harness(config([5,7]),B+60000);s.start();let before=s.config,targets=c.targets
        XCTAssertThrowsError(try s.apply(Data("{}".utf8)));XCTAssertEqual(s.config,before);XCTAssertEqual(c.targets,targets)
        XCTAssertThrowsError(try s.apply(config([3,5]),changedSlotId:"slot-6"));XCTAssertEqual(s.config,before);XCTAssertEqual(c.targets,targets)
        XCTAssertThrowsError(try s.apply(config([3,5]),changedSlotId:"slot-1"));XCTAssertEqual(s.config,before);XCTAssertEqual(c.targets,targets)
    }
    func testSameSecondMainOutputsOnceWithFiveSlotIds()throws {
        let(s,c)=try harness(config([5,5,5,5,5]),B+60000);s.start();XCTAssertEqual(c.targets,[B+300000])
        c.advance(B+300000);XCTAssertEqual(s.outputCount,1);XCTAssertEqual(s.lastOutput?.slotIds,ChimeSnapshot.slotIds)
        XCTAssertEqual(s.plans.count,5);XCTAssertEqual(c.targets,[B+600000])
    }
    func testChangedSlotKeepsOtherRecordsAndCancelsStaleCallback()throws {
        let(s,c)=try harness(config([5,7]),B+60000);s.start();let first=s.plans.first!,old=c.armed
        c.now=B+2*60000;try s.apply(config([5,11]),changedSlotId:"slot-2")
        XCTAssertEqual(s.plans.first!,first);XCTAssertEqual(s.plans[1].boundaryAt,B+11*60000)
        old.forEach{$0()};XCTAssertEqual(s.outputCount,0)
    }
    func testRepeatedStartDoesNotDuplicateFutureEvents()throws {
        let(s,c)=try harness(config([3,5,7]),B+60000);s.start();let before=s.plans,targets=c.targets
        for _ in 0..<10{s.start()};XCTAssertEqual(s.plans,before);XCTAssertEqual(c.targets,targets)
    }
    func testRebaseForwardBackwardAndMultiDayStrictFutureWithoutCatchup()throws {
        let(s,c)=try harness(config([5,7,1440],early:30),B+(9*60+52)*60000);s.start()
        for now in [B+(10*60+2)*60000,B+(9*60+52)*60000,B+86400000+1,B+3*86400000-1] {
            c.now=now;s.rebase();XCTAssertTrue(c.targets.allSatisfy{$0>now});XCTAssertEqual(s.outputCount,0)
        }
    }
    func testLateTolerance1499And1500Accepted1501Dropped()throws {
        for late in [1499,1500,1501] {
            let(s,c)=try harness(config([5]),B+60000);s.start();c.advance(B+300000+Double(late))
            XCTAssertEqual(s.outputCount,late<=1500 ? 1:0);XCTAssertEqual(s.staleCount,late>1500 ? 1:0);XCTAssertEqual(c.targets,[B+600000])
        }
    }
    func testPerSlotPauseResumePreservesGlobalAndOtherPlans()throws {
        let data=try config([5,7]);let(s,c)=try harness(data,B+60000);s.start();let other=s.plans[0]
        var raw=try JSONSerialization.jsonObject(with:data)as! [String:Any],slots=raw["slots"]as! [[String:Any]]
        slots[1]["paused"]=true;raw["slots"]=slots;try s.apply(JSONSerialization.data(withJSONObject:raw),changedSlotId:"slot-2")
        XCTAssertTrue(s.running);XCTAssertEqual(s.plans,[other]);XCTAssertEqual(c.targets,[other.boundaryAt])
        c.now=B+9*60000;slots[1]["paused"]=false;raw["slots"]=slots;try s.apply(JSONSerialization.data(withJSONObject:raw),changedSlotId:"slot-2")
        XCTAssertTrue(s.running);XCTAssertEqual(s.plans[1].boundaryAt,B+14*60000);XCTAssertEqual(s.outputCount,0)
    }
}
