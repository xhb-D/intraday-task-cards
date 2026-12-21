import XCTest
@testable import ChimeCore

final class NativeMathTests: XCTestCase {
    let midnight = 1735660800000.0 // 2024-12-31T16:00:00Z
    func testProductionExamplesAndStrictFuture() throws {
        XCTAssertEqual(try NativeMath.nextBoundary(periodMinutes: 5, nowMs: midnight), midnight+300000)
        XCTAssertEqual(try NativeMath.nextBoundary(periodMinutes: 5, nowMs: midnight+300000), midnight+600000)
        XCTAssertEqual(try NativeMath.nextBoundary(periodMinutes: 3, nowMs: midnight+360000), midnight+540000)
        XCTAssertEqual(try NativeMath.nextBoundary(periodMinutes: 7, nowMs: midnight+86280000), midnight+86400000+420000)
        XCTAssertEqual(try NativeMath.nextBoundary(periodMinutes: 1440, nowMs: midnight+1234567), midnight+86400000)
    }
    func testEarlyStrictOmission() throws {
        XCTAssertEqual(try NativeMath.earlyTarget(boundaryMs: 100000, seconds: 30, nowMs: 69999), 70000)
        XCTAssertNil(try NativeMath.earlyTarget(boundaryMs: 100000, seconds: 30, nowMs: 70000))
        XCTAssertNil(try NativeMath.earlyTarget(boundaryMs: 100000, seconds: 0, nowMs: 0))
    }
    func testInvalidPureInputsFailClosed() {
        for p in [0,1441] { XCTAssertThrowsError(try NativeMath.nextBoundary(periodMinutes:p,nowMs:midnight)) }
        XCTAssertThrowsError(try NativeMath.nextBoundary(periodMinutes:5,nowMs:.nan))
        XCTAssertThrowsError(try NativeMath.earlyTarget(boundaryMs:100000,seconds:-1,nowMs:0))
    }
    func testProductionModelMathMergePlansAndValidationOracle() throws {
        let fixture = try Oracle.load()
        var comparisons=0,mismatches=0
        func compare(_ actual:Any,_ expected:Any,_ id:String) {
            comparisons += 1
            if !Oracle.equal(actual,expected) {mismatches += 1;XCTFail("oracle mismatch \(id): \(actual) vs \(expected)")}
        }
        for (i,c) in Oracle.rows(fixture,"math").enumerated() {
            let next=try NativeMath.nextBoundary(periodMinutes:Oracle.int(c,"periodMinutes"),nowMs:Oracle.num(c,"nowMs"))
            compare(next,c["nextBoundary"]!,"boundary[\(i)]")
            compare(try NativeMath.earlyTarget(boundaryMs:next,seconds:Oracle.int(c,"earlySeconds"),nowMs:Oracle.num(c,"nowMs")) as Any? ?? NSNull(),c["earlyTarget"]!,"early[\(i)]")
        }
        for (i,c) in Oracle.rows(fixture,"early").enumerated(){compare(try NativeMath.earlyTarget(boundaryMs:Oracle.num(c,"boundary"),seconds:Oracle.int(c,"seconds"),nowMs:Oracle.num(c,"now")) as Any? ?? NSNull(),c["expected"]!,"early equality[\(i)]")}
        for c in Oracle.rows(fixture,"merges") {
            let events=try JSONDecoder().decode([ScheduleEvent].self,from:JSONSerialization.data(withJSONObject:c["events"]!))
            compare(try Oracle.json(NativeMath.merge(events)),c["expected"]!,"merge \(c["id"]!)")
        }
        for c in Oracle.rows(fixture,"plans") {
            let config=try ChimeSnapshot.decode(JSONSerialization.data(withJSONObject:c["config"]!)), now=Oracle.num(c,"nowMs")
            compare(config.eligible.map(\.slotId),c["eligible"]!,"eligible \(c["id"]!)")
            var events:[ScheduleEvent]=[]
            for slot in config.eligible {
                let boundary=try NativeMath.nextBoundary(periodMinutes:slot.periodMinutes,nowMs:now)
                events.append(ScheduleEvent(kind:"main",targetAt:boundary,boundaryAt:boundary,slotId:slot.slotId))
                if let early=try NativeMath.earlyTarget(boundaryMs:boundary,seconds:slot.earlySeconds,nowMs:now) {events.append(ScheduleEvent(kind:"early",targetAt:early,boundaryAt:boundary,earlySeconds:slot.earlySeconds,slotId:slot.slotId))}
            }
            compare(try Oracle.json(events),c["events"]!,"events \(c["id"]!)")
            compare(try Oracle.json(NativeMath.merge(events)),c["merged"]!,"plan merge \(c["id"]!)")
        }
        for c in Oracle.rows(fixture,"validation") {
            let data=try JSONSerialization.data(withJSONObject:c["config"]!)
            let valid=(try? ChimeSnapshot.decode(data)) != nil
            compare(valid,c["valid"]!,"validation \(c["id"]!)")
            if valid { compare(try ChimeSnapshot.decode(data).slots.map(\.periodMinutes),c["periods"]!,"period projection \(c["id"]!)") }
        }
        print("PHASE3A pure oracle comparisons=\(comparisons) mismatches=\(mismatches)")
        try Oracle.metrics(name:"pure",comparisons:comparisons,mismatches:mismatches)
        XCTAssertEqual(mismatches,0)
    }
}
enum Oracle {
    static func load() throws -> [String:Any] {try JSONSerialization.jsonObject(with:Data(contentsOf:Bundle.module.url(forResource:"phase3a",withExtension:"json",subdirectory:"Fixtures")!)) as! [String:Any]}
    static func rows(_ d:[String:Any],_ k:String)->[[String:Any]]{d[k] as! [[String:Any]]}
    static func num(_ d:[String:Any],_ k:String)->Double{(d[k] as! NSNumber).doubleValue}
    static func int(_ d:[String:Any],_ k:String)->Int{(d[k] as! NSNumber).intValue}
    static func json<T:Encodable>(_ value:T)throws->Any{try JSONSerialization.jsonObject(with:JSONEncoder().encode(value))}
    static func equal(_ a:Any,_ b:Any)->Bool{NSDictionary(dictionary:["v":a]).isEqual(to:["v":b])}
    static func metrics(name:String,comparisons:Int,mismatches:Int)throws{
        if let dir=ProcessInfo.processInfo.environment["CHIME_P3_METRICS"] {
            try JSONSerialization.data(withJSONObject:["comparisons":comparisons,"mismatches":mismatches],options:[.sortedKeys]).write(to:URL(fileURLWithPath:dir).appendingPathComponent(name+".json"))
        }
    }
}
