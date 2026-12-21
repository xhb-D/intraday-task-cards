import Foundation
import Darwin
import AppKit
import ChimeCore

// Phase3C does not retry Notification identity or authorization. Existing optional preference stays true on disk.
private final class PackagingPendingNotification:ChimeNotificationDriver {
    func authorization(_ completion:@escaping(NotificationAuthorization)->Void){completion(.unavailable)}
    func send(id:String,title:String,body:String,completion:@escaping(ChannelResult)->Void){completion(ChannelResult("unavailable",message:"apple-signing-required"))}
    func requestPermission(_ completion:@escaping(ChannelResult)->Void){completion(ChannelResult("unavailable",message:"apple-signing-required"))}
}
private final class IntegrationHost {
    private var runtime:IntegrationRuntime!
    private var server:Server?
    private var timers:[Int:DispatchSourceTimer]=[:]
    private var nextTimer=1
    private var watchdog:DispatchSourceTimer?
    private var activity:NSObjectProtocol?
    private var lifecycleNotifications:NativeLifecycleNotifications?
    private var clockGuard=WallClockGuard()
    private func resetClockGuard(){clockGuard.reset(wall:Date().timeIntervalSince1970*1000,monotonic:ProcessInfo.processInfo.systemUptime*1000)}
    private func checkClock(){if clockGuard.sample(wall:Date().timeIntervalSince1970*1000,monotonic:ProcessInfo.processInfo.systemUptime*1000){runtime.clockChanged(reason:"wall-clock-delta")}}
    private var signals:[DispatchSourceSignal]=[]
    private lazy var output=NativeChimeOutput(sound:EngineChimeSound(),speech:SynthChimeSpeech(log:log),notification:PackagingPendingNotification())
    private var personalTLS:PersonalTLSMetadata?
    private var releaseLog:BoundedReleaseLog?
    private func log(_ row:[String:Any]){if let releaseLog{try? releaseLog.append(row);return};let data=try! JSONSerialization.data(withJSONObject:row,options:[.sortedKeys]);FileHandle.standardOutput.write(data);FileHandle.standardOutput.write(Data([10]))}
    private func arm(_ target:Double,_ callback:@escaping()->Void)->Int {
        let id=nextTimer;nextTimer+=1;let timer=DispatchSource.makeTimerSource(queue:.main)
        let sec=floor(target/1000),nano=Int((target-sec*1000)*1000000)
        timer.schedule(wallDeadline:DispatchWallTime(timespec:timespec(tv_sec:Int(sec),tv_nsec:nano)),leeway:.milliseconds(20))
        timer.setEventHandler{[weak self] in self?.timers.removeValue(forKey:id)?.cancel();self?.checkClock();callback();self?.reconcile()};timers[id]=timer;timer.resume();return id
    }
    private func cancel(_ id:Int){timers.removeValue(forKey:id)?.cancel()}
    private func reconcile(){
        if runtime.scheduler?.running==true && runtime.status["lifecycleState"] as? String == "ACTIVE" {
            if activity==nil{activity=ProcessInfo.processInfo.beginActivity(options:.userInitiatedAllowingIdleSystemSleep,reason:"Phase3D native execution")}
            if watchdog == nil {
                let source = DispatchSource.makeTimerSource(queue:.main)
                let interval = DispatchTimeInterval.seconds(runtime.requiresPage ? 1 : 10)
                source.schedule(deadline: .now() + interval, repeating: interval)
                source.setEventHandler { [weak self] in
                    self?.checkClock(); self?.runtime.watchdog(); self?.reconcile()
                }
                watchdog = source
                source.resume()
            }
        }else{watchdog?.cancel();watchdog=nil;if let held=activity{ProcessInfo.processInfo.endActivity(held);activity=nil}}
    }
    func run(arguments:[String])->Never {
        var launchManaged=arguments.count>1 && ["--packaged-candidate","--personal"].contains(arguments[1]) && arguments.contains("--launchd-managed")
        var port:UInt16=17839,devOrigin:String?,directory=FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/ChimeHelperPOC/phase3c")
        do {
            guard arguments.count>=2,["--integration-dev","--packaged-candidate","--personal"].contains(arguments[1]) else{throw IntegrationFailure("ARGUMENTS","--integration-dev must be the first option")}
            if arguments[1]=="--packaged-candidate" {
                var executableSize:UInt32=0;_ = _NSGetExecutablePath(nil,&executableSize)
                var executable=[CChar](repeating:0,count:Int(executableSize));guard _NSGetExecutablePath(&executable,&executableSize)==0 else{throw IntegrationFailure("BUNDLE","Executable path unavailable")}
                let app=URL(fileURLWithPath:String(cString:executable)).resolvingSymlinksInPath().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
                let config=app.appendingPathComponent("Contents/Resources/ReleaseCandidate.plist")
                let raw=try PropertyListSerialization.propertyList(from:Data(contentsOf:config),format:nil)as? [String:Any]
                guard raw?["candidateKind"]as? String == "staging-poc-tls" else{throw IntegrationFailure("SETUP_REQUIRED","Production TLS bootstrap requires Human Gate")}
                directory=app.deletingLastPathComponent().appendingPathComponent("phase4-staging-state")
                releaseLog=BoundedReleaseLog(directory:directory.appendingPathComponent("logs"))
                devOrigin="http://127.0.0.1:17841"
            }
            if arguments[1]=="--personal" { directory=FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/ChimeHelper") }
            var i=2;while i<arguments.count{if arguments[i]=="--launchd-managed"{launchManaged=true;i+=1;continue};guard i+1<arguments.count else{throw IntegrationFailure("ARGUMENTS","Option requires a value")};switch arguments[i]{case "--port":guard let n=UInt16(arguments[i+1]),n>=1024 else{throw IntegrationFailure("ARGUMENTS","Invalid port")};port=n;case "--personal-dir", "--snapshot-dir":guard arguments[i+1].hasPrefix("/") else{throw IntegrationFailure("ARGUMENTS","Absolute snapshot directory required")};directory=URL(fileURLWithPath:arguments[i+1]);case "--dev-origin":devOrigin=arguments[i+1];default:throw IntegrationFailure("ARGUMENTS","Unknown integration option")};i+=2}
            if arguments[1]=="--personal" {
                releaseLog=BoundedReleaseLog(directory:directory.appendingPathComponent("logs"))
                personalTLS=try loadPersonalTLS(directory:directory)
                // The personal installation can explicitly allow one loopback preview.
                let previewOrigin = directory.appendingPathComponent("config/preview-origin.txt")
                if devOrigin == nil, FileManager.default.fileExists(atPath:previewOrigin.path) {
                    let values = try previewOrigin.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey])
                    guard values.isRegularFile == true, values.isSymbolicLink != true else {
                        throw IntegrationFailure("PREVIEW_ORIGIN","Preview origin must be a regular file")
                    }
                    devOrigin = try String(contentsOf:previewOrigin,encoding:.utf8).trimmingCharacters(in:.whitespacesAndNewlines)
                }
            }
            setbuf(stdout,nil)
            runtime=IntegrationRuntime(store:AppliedSnapshotStore(files:DiskSnapshotFiles(directory:directory)),clock:{Date().timeIntervalSince1970*1000},arm:arm,cancel:cancel,
                                       output:{[weak self] event,prefs,allowed,done in self?.output.emit(event,preferences:self?.personalTLS == nil ? prefs:PersonalPolicy.outputPreferences(prefs),canOutput:allowed,completion:done)},stop:{[weak self] in self?.output.stop()},voices:{[weak self] in self?.output.voices() ?? []},launchManaged:launchManaged,requiresPage:personalTLS != nil,log:log)
            resetClockGuard()
            lifecycleNotifications=NativeLifecycleNotifications(sleep:{[weak self] in self?.runtime.willSleep();self?.reconcile()},wake:{[weak self] in self?.resetClockGuard();self?.runtime.didWake();self?.reconcile()},clock:{[weak self] reason in self?.resetClockGuard();self?.runtime.clockChanged(reason:reason);self?.reconcile()})
            let router=try IntegrationRouter(runtime:runtime,port:port,devOrigin:devOrigin)
            let identity=try POCIdentity.load(label:personalTLS?.leafLabel ?? POCIdentity.label)
            server=try Server(port:port,handler:{[weak self] request in let response=router.handle(request);self?.reconcile();guard let tls=self?.personalTLS,response.code==200 else{return response};var payload=response.payload;payload["installationKind"]="personal-local";payload["tls"]=tls.status(now:Date().timeIntervalSince1970*1000);if var caps=payload["capabilities"]as? [String:Any]{caps["notification"]=false;caps["notificationReason"]="personal-disabled";payload["capabilities"]=caps};var augmented=Response(response.code,payload);augmented.headers=response.headers;return augmented},identity:identity,bodyLimit:IntegrationRouter.bodyLimit);server?.start()
            log(runtime.status.merging(["type":"ready","mode":"phase3c-integration-dev","pid":getpid()]){_,new in new})
            for code in [SIGTERM,SIGINT]{signal(code,SIG_IGN);let source=DispatchSource.makeSignalSource(signal:code,queue:.main);source.setEventHandler{[weak self] in self?.runtime.pause();self?.reconcile();exit(0)};signals.append(source);source.resume()}
            RunLoop.main.run();exit(0)
        }catch{if arguments.count>1 && arguments[1]=="--personal" {try? releaseLog?.append(["type":"fatal","reason":String(describing:error)])};fputs("Integration startup failed (launchManaged=\(launchManaged); fatal-no-retry): \(error)\n",stderr);exit(launchManaged ? 0:1)}
    }
}
func runIntegrationHost(arguments:[String])->Never {IntegrationHost().run(arguments:arguments)}
