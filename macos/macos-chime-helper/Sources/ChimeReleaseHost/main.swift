import Foundation
import ServiceManagement
import ChimeCore
import Darwin

let label="com.xhbd.chime-helper.agent"
let service=SMAppService.agent(plistName:label+".plist")
func state()->String{switch service.status{case .notRegistered:return "NOT_REGISTERED";case .enabled:return "ENABLED";case .requiresApproval:return "REQUIRES_APPROVAL";case .notFound:return "NOT_FOUND";@unknown default:return "UNKNOWN"}}
func report(_ fields:[String:Any]){let bytes=try! JSONSerialization.data(withJSONObject:fields,options:[.sortedKeys]);print(String(data:bytes,encoding:.utf8)!)}
func stagingRoot()throws->URL {
    guard Bundle.main.bundleIdentifier=="com.xhbd.ChimeHelper" else{throw IntegrationFailure("BUNDLE","Run from ChimeHelper.app")}
    let config=Bundle.main.url(forResource:"ReleaseCandidate",withExtension:"plist")!
    let raw=try PropertyListSerialization.propertyList(from:Data(contentsOf:config),format:nil)as! [String:Any]
    guard raw["candidateKind"]as? String == "staging-poc-tls" else{throw IntegrationFailure("SETUP_REQUIRED","Production TLS setup not implemented/authorized")}
    return Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("phase4-staging-state",isDirectory:true)
}
let arguments=CommandLine.arguments
let command=arguments.count>1 ? arguments[1]:"status"
do {
    _ = try stagingRoot()
    switch command {
    case "status":report(["serviceLabel":label,"serviceStatus":state(),"appVersion":"0.4.0-rc1","protocolVersion":2,"signingGate":"apple-identity-required","tls":"poc-staging-only"])
    case "register":try service.register();report(["operation":"register","serviceStatus":state()])
    case "unregister":if service.status != .notRegistered && service.status != .notFound{let done=DispatchSemaphore(value:0);var failure:Error?
        service.unregister { error in failure=error;done.signal() }
        guard done.wait(timeout:.now()+15) == .success else{throw IntegrationFailure("UNREGISTER_TIMEOUT","Service teardown not confirmed; do not replace/delete app")};if let failure{throw failure}};report(["operation":"unregister","serviceStatus":state()])
    case "approval-settings":SMAppService.openSystemSettingsLoginItems();report(["serviceStatus":state()])
    case "migrate-copy":
        guard arguments.count==3 else{throw IntegrationFailure("ARGUMENTS","migrate-copy requires an isolated source copy path")}
        let source=URL(fileURLWithPath:arguments[2]).standardizedFileURL.resolvingSymlinksInPath()
        // Real POC state is never automatically migrated by this staging host.
        guard !source.path.hasPrefix(NSHomeDirectory()+"/Library/Application Support/ChimeHelperPOC/") else{throw IntegrationFailure("STAGING_ONLY","Copy POC snapshot to staging before migration")}
        let result=try SnapshotMigration.copyVerified(source:source,destination:try stagingRoot().appendingPathComponent("applied-snapshot.json"));report(["migration":result])
    default:throw IntegrationFailure("ARGUMENTS","Commands: status/register/unregister/approval-settings/migrate-copy")
    }
}catch{let e=error as NSError;report(["operation":command,"serviceStatus":state(),"errorDomain":e.domain,"errorCode":e.code,"error":String(describing:error)]);exit(1)}
