import Foundation
import CoreFoundation

public struct Request {
    public let method: String
    public let route: String
    public let headers: [String: String]
    public let body: Data
    public init(_ method: String, _ route: String, _ headers: [String: String], _ body: Data = Data()) {
        self.method = method; self.route = route; self.headers = headers; self.body = body
    }
}
public struct HTTPFailure: Error { public let code: Int; public let message: String }
public enum HTTPParser {
    public static let bodyLimit = 1024
    public static let headerLimit = 8192
    // One request per connection; no chunking, pipelining or ambiguous framing.
    public static func parse(_ bytes: Data, bodyLimit: Int = Self.bodyLimit) throws -> Request? {
        guard let delimiter = bytes.range(of: Data("\r\n\r\n".utf8)) else {
            if bytes.count > headerLimit { throw HTTPFailure(code: 431, message: "headers too large") }; return nil
        }
        guard delimiter.lowerBound <= headerLimit else { throw HTTPFailure(code: 431, message: "headers too large") }
        guard let text = String(data: bytes[..<delimiter.lowerBound], encoding: .utf8) else { throw HTTPFailure(code: 400, message: "invalid headers") }
        let lines = text.components(separatedBy: "\r\n")
        let first = lines[0].split(separator: " ")
        guard first.count == 3, first[2] == "HTTP/1.1", first[1].hasPrefix("/") else { throw HTTPFailure(code: 400, message: "invalid request line") }
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":"), colon != line.startIndex else { throw HTTPFailure(code: 400, message: "invalid header") }
            let key = String(line[..<colon]).lowercased()
            guard key.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }), headers[key] == nil else { throw HTTPFailure(code: 400, message: "duplicate/invalid header") }
            headers[key] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        }
        guard headers["transfer-encoding"] == nil else { throw HTTPFailure(code: 400, message: "transfer encoding unsupported") }
        let rawLength = headers["content-length"] ?? "0"
        guard !rawLength.isEmpty, rawLength.allSatisfy({ $0 >= "0" && $0 <= "9" }), let length = Int(rawLength) else { throw HTTPFailure(code: 400, message: "invalid length") }
        guard length <= bodyLimit else { throw HTTPFailure(code: 413, message: "body too large") }
        let expected = delimiter.upperBound + length
        guard bytes.count >= expected else { return nil }
        guard bytes.count == expected else { throw HTTPFailure(code: 400, message: "pipelining/trailing bytes unsupported") }
        return Request(String(first[0]), String(first[1]), headers, bytes.subdata(in: delimiter.upperBound..<expected))
    }
}
public struct Response {
    public let code: Int
    public var headers: [String: String] = [:]
    public let payload: [String: Any]
    public init(_ code: Int, _ payload: [String: Any]) { self.code = code; self.payload = payload }
    public var bytes: Data {
        let body = (try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])) ?? Data("{}".utf8)
        var all = headers
        all["Content-Type"] = "application/json"; all["Content-Length"] = String(code == 204 ? 0 : body.count)
        all["Connection"] = "close"; all["Cache-Control"] = "no-store"
        let reasons = [200:"OK", 204:"No Content", 400:"Bad Request", 403:"Forbidden", 404:"Not Found", 405:"Method Not Allowed", 408:"Request Timeout", 413:"Payload Too Large", 415:"Unsupported Media Type", 431:"Request Header Fields Too Large", 503:"Service Unavailable"]
        var result = Data("HTTP/1.1 \(code) \(reasons[code] ?? "Error")\r\n".utf8)
        for (key, value) in all.sorted(by: { $0.key < $1.key }) { result.append(Data("\(key): \(value)\r\n".utf8)) }
        result.append(Data("\r\n".utf8)); if code != 204 { result.append(body) }; return result
    }
}
public final class Router {
    public static let origin = "https://xhb-d.github.io"
    private let runtime: Runtime
    private let port: UInt16
    private let token = UUID().uuidString + UUID().uuidString // ephemeral per process/router
    public init(runtime: Runtime, port: UInt16) { self.runtime = runtime; self.port = port }
    public func handle(_ request: Request) -> Response {
        let allowed = request.headers["origin"] == Self.origin
        func reply(_ code: Int, _ payload: [String: Any]) -> Response {
            var result = Response(code, payload)
            if allowed { result.headers["Access-Control-Allow-Origin"] = Self.origin; result.headers["Vary"] = "Origin" }
            return result
        }
        func fail(_ code: Int, _ message: String) -> Response { reply(code, ["ok": false, "error": message]) }
        guard ["127.0.0.1:\(port)", "localhost:\(port)"].contains(request.headers["host"] ?? "") else { return fail(403, "Host denied") }
        // No Origin allowed ONLY for read-only command-line diagnostics.
        if request.headers["origin"] != nil && !allowed { return fail(403, "Origin denied") }
        let methods = ["/health":"GET", "/status":"GET", "/config":"POST", "/start":"POST", "/pause":"POST"]
        guard let method = methods[request.route] else { return fail(404, "unknown route") }
        if request.method == "OPTIONS" {
            guard allowed, request.headers["access-control-request-method"] == method else { return fail(403, "preflight denied") }
            let names = (request.headers["access-control-request-headers"] ?? "").lowercased().split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
            guard names.allSatisfy({ ["content-type", "x-chime-token"].contains($0) }) else { return fail(403, "preflight headers denied") }
            var result = reply(204, [:])
            result.headers["Access-Control-Allow-Methods"] = method
            result.headers["Access-Control-Allow-Headers"] = "Content-Type, X-Chime-Token"
            // Support a browser PNA preflight only after the exact Origin check.
            if request.headers["access-control-request-private-network"] == "true" { result.headers["Access-Control-Allow-Private-Network"] = "true" }
            return result
        }
        guard request.method == method else { var result = fail(405, "method denied"); result.headers["Allow"] = method + ", OPTIONS"; return result }
        if method == "GET" {
            guard request.body.isEmpty else { return fail(400, "GET body unsupported") }
            var data = runtime.status
            if allowed && request.route == "/health" { data["sessionToken"] = token }
            return reply(200, data)
        }
        guard allowed, request.headers["x-chime-token"] == token else { return fail(403, "Origin/token required") }
        guard request.body.count <= HTTPParser.bodyLimit else { return fail(413, "body too large") }
        let media = request.headers["content-type"]?.split(separator: ";", maxSplits: 1).first?.trimmingCharacters(in: .whitespaces).lowercased()
        guard media == "application/json" else { return fail(415, "application/json required") }
        guard let json = try? JSONSerialization.jsonObject(with: request.body), let object = json as? [String: Any] else { return fail(400, "malformed JSON object") }
        if request.route == "/config" {
            guard object.count == 1, let number = object["periodSeconds"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue.isFinite, number.doubleValue.rounded() == number.doubleValue, (15...86400).contains(number.doubleValue) else { return fail(400, "periodSeconds must be an integer in 15...86400") }
            do { try runtime.configure(number.intValue) } catch { return fail(400, String(describing: error)) }
        } else {
            guard object.isEmpty else { return fail(400, "expected empty JSON object") }
            if request.route == "/start" { runtime.start() } else { runtime.pause() }
        }
        return reply(200, runtime.status)
    }
}
