import XCTest
@testable import ChimeCore

private final class LifecycleFiles:SnapshotFiles {
    var data:Data?
    func read()throws->Data?{data}
    func replace(_ next:Data)throws{data=next}
    func remove()throws{data=nil}
}
private final class LifecycleHarness {
    var now=1791295500000.0
    var next=0;var timers:[Int:(Double,()->Void)]=[:];var cancelled:[()->Void]=[]
    var emitted=0;var stops=0;var outputPermissions:[()->Bool]=[]
    let files:LifecycleFiles
    lazy var runtime=IntegrationRuntime(store:AppliedSnapshotStore(files:files),clock:{[unowned self] in now},arm:{[unowned self] at,fn in next+=1;let id=next;timers[id]=(at,{[unowned self] in timers.removeValue(forKey:id);fn()});return id},cancel:{[unowned self] id in if let old=timers.removeValue(forKey:id){cancelled.append(old.1)}},output:{[unowned self] _,_,allowed,_ in outputPermissions.append(allowed);if allowed(){emitted+=1}},stop:{[unowned self] in stops+=1},voices:{[]},launchManaged:managed)
    let managed:Bool
    init(files:LifecycleFiles=LifecycleFiles(),managed:Bool=false){self.files=files;self.managed=managed}
    func configure(_ minutes:Int=5,_ early:Int=30)throws {
        let slots=ChimeSnapshot.slotIds.enumerated().map{["slotId":$0.element,"enabled":$0.offset==0,"paused":false,"preset":"custom","minutes":minutes,"earlySeconds":early] as [String:Any]}
        let c:[String:Any]=["schemaVersion":1,"legacyImport":["status":"defaults","sourceVersion":NSNull()],"slots":slots,"voiceEnabled":true,"selectedVoiceURI":"","notifyEnabled":true]
        try runtime.apply(["protocolVersion":2,"canonicalRevision":1,"configHash":try ChimeConfigHash.value(c),"chime":c])
    }
    func fireOld(){for f in cancelled{f()}}
    func assertFuture(_ test:XCTestCase){XCTAssertTrue(timers.values.allSatisfy{$0.0>now})}
}
final class LifecycleTests:XCTestCase {
    func testManualStartupLoadsSnapshotPausedNoTimers()throws{let a=LifecycleHarness();try a.configure();try a.runtime.start();let b=LifecycleHarness(files:a.files);XCTAssertEqual(b.runtime.status["runtimeState"]as? String,"PAUSED");XCTAssertTrue(b.timers.isEmpty);XCTAssertEqual(b.emitted,0)}
    func testManagedCrashAndLoginStartupAlwaysPaused()throws{let a=LifecycleHarness();try a.configure();try a.runtime.start();let b=LifecycleHarness(files:a.files,managed:true);XCTAssertEqual(b.runtime.status["startupReason"]as? String,"launchd-managed");XCTAssertEqual(b.runtime.status["launchManaged"]as? Bool,true);XCTAssertEqual(b.runtime.status["runtimeState"]as? String,"PAUSED");XCTAssertTrue(b.timers.isEmpty)}
    func testNoPersistedRunningOrLifecycleMetadata()throws{let h=LifecycleHarness();try h.configure();let before=h.files.data;try h.runtime.start();h.runtime.willSleep();h.now+=600000;h.runtime.didWake();XCTAssertEqual(h.files.data,before);let row=try JSONSerialization.jsonObject(with:h.files.data!)as! [String:Any];for key in ["runIntent","wasRunning","runtimeState","suspendedWasRunning","lifecycleEpoch"]{XCTAssertNil(row[key])}}
    func testSleepCancelsTimersAndStopsActiveOutputs()throws{let h=LifecycleHarness();try h.configure();try h.runtime.start();XCTAssertFalse(h.timers.isEmpty);h.runtime.willSleep();XCTAssertTrue(h.timers.isEmpty);XCTAssertFalse(h.runtime.scheduler!.running);XCTAssertEqual(h.stops,1);XCTAssertEqual(h.runtime.status["lifecycleState"]as? String,"SUSPENDED");XCTAssertEqual(h.runtime.status["runtimeState"]as? String,"RUNNING");h.fireOld();XCTAssertEqual(h.emitted,0)}
    func testWakeSkipsMissedAndOldQueuedCallbacks()throws{let h=LifecycleHarness();try h.configure();try h.runtime.start();h.runtime.willSleep();h.now+=660000;h.runtime.didWake();XCTAssertTrue(h.runtime.scheduler!.running);h.assertFuture(self);h.fireOld();XCTAssertEqual(h.emitted,0);let main=h.timers.values.max(by:{$0.0<$1.0})!;h.now=main.0;main.1();XCTAssertEqual(h.emitted,1)}
    func testEarlyAlreadyPastOnWakeSkipButKeepFutureMain()throws{let h=LifecycleHarness();try h.configure();try h.runtime.start();let boundary=h.runtime.scheduler!.plans[0].boundaryAt;h.runtime.willSleep();h.now=boundary-10000;h.runtime.didWake();XCTAssertEqual(h.runtime.scheduler!.plans[0].boundaryAt,boundary);XCTAssertNil(h.runtime.scheduler!.plans[0].earlyAt);XCTAssertEqual(h.timers.count,1)}
    func testCustomSevenWakeUsesMidnightAnchor()throws{let h=LifecycleHarness();try h.configure(7);try h.runtime.start();h.runtime.willSleep();h.now+=23*60000;h.runtime.didWake();XCTAssertEqual(h.runtime.scheduler!.plans[0].boundaryAt,try NativeMath.nextBoundary(periodMinutes:7,nowMs:h.now));h.assertFuture(self)}
    func testDaily1440WakeUsesNextShanghaiMidnight()throws{let h=LifecycleHarness();try h.configure(1440);try h.runtime.start();h.runtime.willSleep();h.now+=28*3600000;h.runtime.didWake();XCTAssertEqual(h.runtime.scheduler!.plans[0].boundaryAt,try NativeMath.nextBoundary(periodMinutes:1440,nowMs:h.now))}
    func testPausedSleepWakeDoesNotStart()throws{let h=LifecycleHarness();try h.configure();h.runtime.willSleep();h.now+=600000;h.runtime.didWake();XCTAssertFalse(h.runtime.scheduler!.running);XCTAssertTrue(h.timers.isEmpty);XCTAssertEqual(h.emitted,0)}
    func testNoSnapshotSleepWakeRemainsNonePaused(){let h=LifecycleHarness();h.runtime.willSleep();h.runtime.didWake();XCTAssertNil(h.runtime.scheduler);XCTAssertEqual(h.runtime.status["snapshotState"]as? String,"NONE");XCTAssertEqual(h.runtime.status["runtimeState"]as? String,"PAUSED")}
    func testExplicitPauseWhileSuspendedCancelsWakeResume()throws{let h=LifecycleHarness();try h.configure();try h.runtime.start();h.runtime.willSleep();h.runtime.pause();h.runtime.didWake();XCTAssertFalse(h.runtime.scheduler!.running);XCTAssertTrue(h.timers.isEmpty)}
    func testConfigChangedDuringSleepDeferredUntilWake()throws{let h=LifecycleHarness();try h.configure();try h.runtime.start();h.runtime.willSleep();try h.configure(7);XCTAssertTrue(h.timers.isEmpty);h.now+=600000;h.runtime.didWake();XCTAssertEqual(h.runtime.scheduler!.plans[0].periodMinutes,7);h.assertFuture(self)}
    func testStartAndPreviewRejectedDuringSleep()throws{let h=LifecycleHarness();try h.configure();h.runtime.willSleep();XCTAssertThrowsError(try h.runtime.start());XCTAssertThrowsError(try h.runtime.preview());XCTAssertTrue(h.timers.isEmpty);XCTAssertEqual(h.emitted,0)}
    func testRepeatedSleepWakeIdempotentNoExtraTimers()throws{let h=LifecycleHarness();try h.configure();try h.runtime.start();h.runtime.willSleep();h.runtime.willSleep();XCTAssertEqual(h.stops,1);h.now+=600000;h.runtime.didWake();let ids=Set(h.timers.keys);h.runtime.didWake();XCTAssertEqual(Set(h.timers.keys),ids)}
    func testInFlightPreviewPermissionInvalidAfterWake()throws{let h=LifecycleHarness();try h.configure();try h.runtime.preview();let allowed=h.outputPermissions.last!;XCTAssertTrue(allowed());h.runtime.willSleep();XCTAssertFalse(allowed());h.runtime.didWake();XCTAssertFalse(allowed())}
    func testForwardClockJumpNoCatchupOldCallbacks()throws{let h=LifecycleHarness();try h.configure();try h.runtime.start();h.now+=1200000;h.runtime.clockChanged();h.assertFuture(self);h.fireOld();XCTAssertEqual(h.emitted,0);XCTAssertEqual(h.runtime.scheduler!.plans[0].boundaryAt,try NativeMath.nextBoundary(periodMinutes:5,nowMs:h.now))}
    func testBackwardClockJumpRebasesNoReplay()throws{let h=LifecycleHarness();try h.configure();try h.runtime.start();h.now-=900000;h.runtime.clockChanged();h.assertFuture(self);h.fireOld();XCTAssertEqual(h.emitted,0);XCTAssertEqual(h.runtime.scheduler!.plans[0].boundaryAt,try NativeMath.nextBoundary(periodMinutes:5,nowMs:h.now))}
    func testTimezoneChangeMaintainsShanghaiSchedule()throws{let old=NSTimeZone.default;defer{NSTimeZone.default=old};let h=LifecycleHarness();try h.configure(7);try h.runtime.start();let boundary=h.runtime.scheduler!.plans[0].boundaryAt;for zone in ["America/Los_Angeles","Asia/Tokyo","Asia/Shanghai"]{NSTimeZone.default=TimeZone(identifier:zone)!;h.runtime.clockChanged(reason:"system-timezone-change");XCTAssertEqual(h.runtime.scheduler!.plans[0].boundaryAt,boundary)}}
    func testClockChangeWhileSuspendedDoesNotWakeOrArm()throws{let h=LifecycleHarness();try h.configure();try h.runtime.start();h.runtime.willSleep();h.now+=600000;h.runtime.clockChanged();XCTAssertTrue(h.timers.isEmpty);XCTAssertEqual(h.runtime.status["lifecycleState"]as? String,"SUSPENDED");h.runtime.didWake();XCTAssertTrue(h.runtime.scheduler!.running)}
    func testWallClockGuardForwardBackwardNormalAndReset(){var g=WallClockGuard();XCTAssertFalse(g.sample(wall:1000,monotonic:1000));XCTAssertFalse(g.sample(wall:11000,monotonic:11000));XCTAssertTrue(g.sample(wall:1211000,monotonic:21000));XCTAssertTrue(g.sample(wall:211000,monotonic:31000));g.reset(wall:9999999,monotonic:50000);XCTAssertFalse(g.sample(wall:10009999,monotonic:60000))}
    func testBackwardClockDoesNotReplayPreviouslyEmittedBoundary()throws{let h=LifecycleHarness();try h.configure(1,0);try h.runtime.start();let main=h.timers.values.first!;h.now=main.0;main.1();XCTAssertEqual(h.emitted,1);h.now-=30000;h.runtime.clockChanged();let repeated=h.timers.values.first!;XCTAssertEqual(repeated.0,main.0);h.now=repeated.0;repeated.1();XCTAssertEqual(h.emitted,1);let future=h.timers.values.first!;h.now=future.0;future.1();XCTAssertEqual(h.emitted,2)}

}
