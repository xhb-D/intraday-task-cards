import XCTest
@testable import ChimeCore

final class Fixture {
    var time = Date(timeIntervalSince1970: 1000)
    var pending: (() -> Void)?
    var arms = 0
    var sounds = 0
    lazy var runtime = Runtime(now: { self.time }, arm: { _, callback in self.arms += 1; self.pending = callback }, cancel: { self.pending = nil }, sound: { self.sounds += 1 }, log: { _ in })
    lazy var router = Router(runtime: runtime, port: 17839)
    var headers: [String: String] { ["host":"127.0.0.1:17839", "origin":Router.origin] }
    func call(_ method: String, _ route: String, _ json: String = "{}", extra: [String: String] = [:]) -> Response {
        var h = headers
        if method == "POST" { h["content-type"] = "application/json"; h["x-chime-token"] = router.handle(Request("GET", "/health", headers)).payload["sessionToken"] as? String }
        h.merge(extra) { _, new in new }
        return router.handle(Request(method, route, h, method == "POST" ? Data(json.utf8) : Data()))
    }
}
final class RuntimeTests: XCTestCase {
    func testHealthAndPausedDefault() { let f = Fixture(); let r = f.call("GET", "/health"); XCTAssertEqual(r.code, 200); XCTAssertEqual(r.payload["protocolVersion"] as? Int, 1); XCTAssertEqual(r.payload["runtimeState"] as? String, "PAUSED") }
    func testConfigValidation() { let f = Fixture(); for body in ["{}", "[]", "null", "{\"periodSeconds\":true}", "{\"periodSeconds\":\"60\"}", "{\"periodSeconds\":14}", "{\"periodSeconds\":86401}", "{\"periodSeconds\":15.5}", "{\"periodSeconds\":60,\"slots\":[]}"] { XCTAssertEqual(f.call("POST", "/config", body).code, 400, body) }; XCTAssertEqual(f.runtime.periodSeconds, 60); XCTAssertEqual(f.call("POST", "/config", "{\"periodSeconds\":15}").code, 200) }
    func testRepeatedStartDoesNotDuplicateScheduler() { let f = Fixture(); XCTAssertEqual(f.call("POST", "/start").code, 200); let first = f.runtime.nextFireAt; f.time.addTimeInterval(2); f.runtime.start(); XCTAssertEqual(f.arms, 1); XCTAssertEqual(f.runtime.nextFireAt, first) }
    func testNativeCallbackAndNextFutureNode() { let f = Fixture(); f.runtime.start(); f.time.addTimeInterval(60); f.pending?(); XCTAssertEqual(f.sounds, 1); XCTAssertEqual(f.runtime.fireCount, 1); XCTAssertEqual(f.runtime.nextFireAt, f.time.addingTimeInterval(60)) }
    func testPauseCancelsAndRejectsQueuedCallback() { let f = Fixture(); f.runtime.start(); let stale = f.pending; XCTAssertEqual(f.call("POST", "/pause").code, 200); XCTAssertNil(f.pending); XCTAssertNil(f.runtime.nextFireAt); f.time.addTimeInterval(60); stale?(); XCTAssertEqual(f.sounds, 0) }
    func testPauseRestartRejectsOldGeneration() { let f = Fixture(); f.runtime.start(); let old = f.pending; f.runtime.pause(); f.runtime.start(); f.time.addTimeInterval(60); old?(); XCTAssertEqual(f.sounds, 0); f.pending?(); XCTAssertEqual(f.sounds, 1) }
    func testLateCallbackSkipsWithoutCatchup() { let f = Fixture(); f.runtime.start(); f.time.addTimeInterval(3600); f.pending?(); XCTAssertEqual(f.sounds, 0); XCTAssertEqual(f.runtime.skippedCount, 1); XCTAssertEqual(f.runtime.nextFireAt, f.time.addingTimeInterval(60)) }
    func testConfigureRunningInvalidatesPreviousTimer() { let f = Fixture(); f.runtime.start(); let old = f.pending; XCTAssertEqual(f.call("POST", "/config", "{\"periodSeconds\":30}").code, 200); f.time.addTimeInterval(60); old?(); XCTAssertEqual(f.sounds, 0) }
    func testAudioFailureVisible() {
        var now = Date(timeIntervalSince1970: 1000)
        var callback: (() -> Void)?
        let r = Runtime(now: { now }, arm: { _, cb in callback = cb }, cancel: {}, sound: { throw POCError("device failed") }, log: { _ in })
        r.start(); now.addTimeInterval(60); callback?()
        XCTAssertEqual(r.audioError, "device failed"); XCTAssertEqual(r.fireCount, 1)
    }
}
final class HTTPTests: XCTestCase {
    func testAllowedOriginAndEphemeralToken() { let f = Fixture(); let r = f.call("GET", "/health"); XCTAssertEqual(r.headers["Access-Control-Allow-Origin"], Router.origin); XCTAssertNotNil(r.payload["sessionToken"]); let other = Fixture(); XCTAssertNotEqual(r.payload["sessionToken"] as? String, other.call("GET", "/health").payload["sessionToken"] as? String) }
    func testDisallowedOriginIncludingPath() { let f = Fixture(); for origin in ["https://evil.example", "null", Router.origin + "/intraday-task-cards/"] { XCTAssertEqual(f.call("POST", "/start", extra: ["origin":origin]).code, 403) }; XCTAssertFalse(f.runtime.running) }
    func testNoOriginReadOnlyAndTokenRequired() { let f = Fixture(); let h = ["host":"127.0.0.1:17839"]; let r = f.router.handle(Request("GET", "/health", h)); XCTAssertEqual(r.code, 200); XCTAssertNil(r.payload["sessionToken"]); XCTAssertEqual(f.router.handle(Request("POST", "/start", h, Data("{}".utf8))).code, 403); XCTAssertEqual(f.call("POST", "/start", extra: ["x-chime-token":"wrong"]).code, 403) }
    func testOptionsAndPrivateNetwork() { let f = Fixture(); let r = f.call("OPTIONS", "/start", extra: ["access-control-request-method":"POST", "access-control-request-headers":"Content-Type, X-Chime-Token", "access-control-request-private-network":"true"]); XCTAssertEqual(r.code, 204); XCTAssertEqual(r.headers["Access-Control-Allow-Private-Network"], "true"); XCTAssertFalse(f.runtime.running); XCTAssertEqual(f.call("OPTIONS", "/start", extra: ["access-control-request-method":"DELETE"]).code, 403); XCTAssertEqual(f.call("OPTIONS", "/start", extra: ["access-control-request-method":"POST", "access-control-request-headers":"evil"]).code, 403) }
    func testMalformedJSONAndContentType() { let f = Fixture(); XCTAssertEqual(f.call("POST", "/start", "{").code, 400); XCTAssertEqual(f.call("POST", "/start", "{}", extra: ["content-type":"text/plain"]).code, 415); XCTAssertEqual(f.call("POST", "/start", "{\"extra\":1}").code, 400) }
    func testUnknownRouteMethodAndHost() { let f = Fixture(); XCTAssertEqual(f.call("GET", "/missing").code, 404); XCTAssertEqual(f.call("DELETE", "/status").code, 405); XCTAssertEqual(f.call("GET", "/status", extra: ["host":"evil.example:17839"]).code, 403); XCTAssertEqual(f.call("GET", "/status", extra: ["host":"localhost:17839"]).code, 200) }
    func testParserFragmentationAndBounds() throws {
        let raw = Data("POST /config HTTP/1.1\r\nHost: localhost:17839\r\nContent-Length: 2\r\n\r\n{}".utf8)
        XCTAssertNil(try HTTPParser.parse(raw.dropLast())); XCTAssertEqual(try HTTPParser.parse(raw)?.body, Data("{}".utf8))
        for text in ["POST /start HTTP/1.1\r\nContent-Length: 1025\r\n\r\n", "GET /status HTTP/1.1\r\nContent-Length: -1\r\n\r\n", "GET /health HTTP/1.1\r\nHost: a\r\nHost: b\r\n\r\n", "POST /start HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n", "GET /health HTTP/1.1\r\n\r\nextra"] { XCTAssertThrowsError(try HTTPParser.parse(Data(text.utf8))) }
        XCTAssertThrowsError(try HTTPParser.parse(Data(repeating: 65, count: 8193)))
    }
}
