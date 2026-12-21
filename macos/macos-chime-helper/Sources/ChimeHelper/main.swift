import Foundation
import Network
import AVFoundation
import ChimeCore
import Darwin
import Security

// A native, in-memory 880 Hz WAV. No browser audio or audio subprocess.
final class Tone {
    private var player: AVAudioPlayer?
    func play() throws {
        let rate = 44100, count = rate / 4
        var pcm = Data()
        func append<T: FixedWidthInteger>(_ value: T, to data: inout Data) { var little = value.littleEndian; withUnsafeBytes(of: &little) { data.append(contentsOf: $0) } }
        for i in 0..<count {
            let fade = min(1.0, Double(min(i, count - i)) / 400)
            append(Int16(sin(2 * .pi * 880 * Double(i) / Double(rate)) * 5000 * fade), to: &pcm)
        }
        var wav = Data("RIFF".utf8); append(UInt32(36 + pcm.count), to: &wav)
        wav.append(Data("WAVEfmt ".utf8)); append(UInt32(16), to: &wav); append(UInt16(1), to: &wav); append(UInt16(1), to: &wav)
        append(UInt32(rate), to: &wav); append(UInt32(rate * 2), to: &wav); append(UInt16(2), to: &wav); append(UInt16(16), to: &wav)
        wav.append(Data("data".utf8)); append(UInt32(pcm.count), to: &wav); wav.append(pcm)
        player = try AVAudioPlayer(data: wav)
        guard player!.prepareToPlay(), player!.play() else { throw POCError("AVAudioPlayer could not start") }
    }
}
final class Server {
    private let listener: NWListener
    private let handleRequest: (Request) -> Response
    private let bodyLimit: Int
    private var clients: [ObjectIdentifier: NWConnection] = [:]
    convenience init(port: UInt16, router: Router, identity: SecIdentity) throws {
        try self.init(port: port, handler: router.handle, identity: identity)
    }
    init(port: UInt16, handler: @escaping (Request) -> Response, identity: SecIdentity, bodyLimit: Int = HTTPParser.bodyLimit) throws {
        self.bodyLimit = bodyLimit
        self.handleRequest = handler
        let parameters = try POCIdentity.parameters(identity: identity, port: port)
        listener = try NWListener(using: parameters)
    }
    func start() {
        listener.stateUpdateHandler = { state in
            if case .ready = state { print("LISTEN scheme=https tlsMin=1.2 bind=127.0.0.1 port=\(self.listener.port!.rawValue) pid=\(getpid())") }
            if case .failed(let error) = state { fputs("listener failed: \(error)\n", stderr); exit(1) }
        }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { return }
            guard self.clients.count < 32 else { connection.cancel(); return }
            let key = ObjectIdentifier(connection)
            self.clients[key] = connection
            connection.start(queue: .main)
            var finished = false
            func respond(_ response: Response) {
                guard !finished else { return }; finished = true
                connection.send(content: response.bytes, completion: .contentProcessed { _ in connection.cancel(); self.clients.removeValue(forKey: key) })
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
                if !finished { respond(Response(408, ["ok": false, "error": "request timeout"])) }
            }
            func receive(_ accumulated: Data) {
                connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { chunk, _, complete, error in
                    guard !finished else { return }
                    var bytes = accumulated; if let chunk { bytes.append(chunk) }
                    do {
                        if let request = try HTTPParser.parse(bytes, bodyLimit: self.bodyLimit) {
                            let result = self.handleRequest(request)
                            print("HTTP method=\(request.method) route=\(request.route) origin=\(request.headers["origin"] ?? "none") status=\(result.code)")
                            if request.method == "POST", request.route == "/page/poll", result.code == 200,
                               (result.payload["events"] as? [String])?.isEmpty == true {
                                // Back the polling loop with a network wait, so a hidden tab need not run a JS timer.
                                DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(750)) { respond(result) }
                            } else { respond(result) }
                        } else if complete || error != nil { respond(Response(400, ["ok": false, "error": "incomplete request"])) }
                        else { receive(bytes) }
                    } catch let failure as HTTPFailure { respond(Response(failure.code, ["ok": false, "error": failure.message])) }
                    catch { respond(Response(400, ["ok": false, "error": "invalid request"])) }
                }
            }
            receive(Data())
        }
        listener.start(queue: .main)
    }
}
let arguments = CommandLine.arguments
if arguments.count>1 && arguments[1]=="--personal-tool" {runPersonalTool(arguments:arguments)}
if arguments.contains("--lifecycle-smoke") { runLifecycleDev() }
if arguments.contains("--integration-dev") || arguments.contains("--packaged-candidate") || arguments.contains("--personal") { runIntegrationHost(arguments: arguments) }
if arguments.contains("--scheduler-dev") {
    guard arguments == [arguments[0], "--scheduler-dev"] || arguments == [arguments[0], "--scheduler-dev", "--https-dev"] else { fputs("Usage: chime-helper --scheduler-dev [--https-dev] (dev only)\n", stderr); exit(2) }
    runNativeSchedulerDev(https: arguments.contains("--https-dev"))
}
var port: UInt16 = 17839
var identityLabel = POCIdentity.label
var i = 1
while i < arguments.count {
    guard i + 1 < arguments.count else { fputs("Usage: chime-helper [--port 1024...65535] [--identity-label label]\n", stderr); exit(2) }
    switch arguments[i] {
    case "--port":
        guard let value = UInt16(arguments[i + 1]), value >= 1024 else { fputs("Invalid port\n", stderr); exit(2) }
        port = value
    case "--identity-label": identityLabel = arguments[i + 1]
    default: fputs("Unknown option\n", stderr); exit(2)
    }
    i += 2
}
let identity: SecIdentity
do { identity = try POCIdentity.load(label: identityLabel) }
catch { fputs("\(error)\n", stderr); exit(1) } // Fail closed before creating any listener; no HTTP fallback.
setbuf(stdout, nil)
var timer: DispatchSourceTimer?
var activity: NSObjectProtocol?
let tone = Tone()
let runtime = Runtime(arm: { target, callback in
    if activity == nil { activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Phase 2 native chime test") }
    let source = DispatchSource.makeTimerSource(queue: .main)
    source.schedule(wallDeadline: .now() + max(0, target.timeIntervalSinceNow), leeway: .milliseconds(20))
    source.setEventHandler(handler: callback); timer = source; source.resume()
}, cancel: {
    timer?.setEventHandler {}; timer?.cancel(); timer = nil
    if let current = activity { ProcessInfo.processInfo.endActivity(current); activity = nil }
}, sound: { try tone.play() })
let server = try Server(port: port, router: Router(runtime: runtime, port: port), identity: identity)
server.start()
print("Chime Helper 0.1.0-poc protocol=1 default=PAUSED single-period-test-only")
dispatchMain()
