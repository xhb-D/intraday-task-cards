import Foundation
import Security
import CryptoKit
import Darwin
import ChimeCore

private func checked(_ s:OSStatus,_ operation:String)throws {
    guard s==errSecSuccess else{throw IntegrationFailure("KEYCHAIN", "\(operation) status=\(s)")}
}
private func loginKeychain()throws->SecKeychain {
    var keychain:SecKeychain?;try checked(SecKeychainOpen(NSHomeDirectory()+"/Library/Keychains/login.keychain-db",&keychain),"open login")
    guard let keychain else{throw IntegrationFailure("KEYCHAIN","No login Keychain")};return keychain
}
private func publicHash(_ certificate:SecCertificate)->String {
    SHA256.hash(data:SecCertificateCopyData(certificate)as Data).map{String(format:"%02X",$0)}.joined()
}
private func expiry(_ certificate:SecCertificate)throws->Double {
    guard let values=SecCertificateCopyValues(certificate,[kSecOIDX509V1ValidityNotAfter]as CFArray,nil)as? [String:Any],let row=values[kSecOIDX509V1ValidityNotAfter as String]as? [String:Any],let n=row[kSecPropertyKeyValue as String]as? NSNumber else{throw IntegrationFailure("TLS_EXPIRY","Certificate expiry unavailable")}
    return (n.doubleValue+Date.timeIntervalBetween1970AndReferenceDate)*1000
}
private func privatePath(_ url:URL,directory:Bool=false)throws {
    let a=try FileManager.default.attributesOfItem(atPath:url.path)
    guard a[.type]as? FileAttributeType != .typeSymbolicLink,(a[.ownerAccountID]as? NSNumber)?.intValue==Int(getuid()),let mode=a[.posixPermissions]as? NSNumber,mode.intValue & 0o077 == 0 else{throw IntegrationFailure("PERSONAL_PATH","Personal path must be private and owned; symlinks refused")}
}
func loadPersonalTLS(directory:URL)throws->PersonalTLSMetadata {
    try privatePath(directory,directory:true);let tls=directory.appendingPathComponent("tls");try privatePath(tls,directory:true)
    let active=tls.appendingPathComponent("active.json");try privatePath(active)
    let now=Date().timeIntervalSince1970*1000,m=try PersonalTLSMetadata.read(Data(contentsOf:active),now:now)
    let generation=tls.appendingPathComponent("generations/\(m.generation)");try privatePath(tls.appendingPathComponent("generations"),directory:true);try privatePath(generation,directory:true)
    let leafURL=tls.appendingPathComponent(m.leafDER),rootURL=tls.appendingPathComponent("root.der");try privatePath(leafURL);try privatePath(rootURL)
    guard let leaf=SecCertificateCreateWithData(nil,try Data(contentsOf:leafURL)as CFData),let root=SecCertificateCreateWithData(nil,try Data(contentsOf:rootURL)as CFData),publicHash(leaf)==m.leafFingerprint,publicHash(root)==m.rootFingerprint,abs(try expiry(leaf)-m.leafNotAfter)<1000,abs(try expiry(root)-m.rootNotAfter)<1000 else{throw IntegrationFailure("PERSONAL_TLS_METADATA","Certificate metadata mismatch")}
    let identity=try POCIdentity.load(label:m.leafLabel);var imported:SecCertificate?;try checked(SecIdentityCopyCertificate(identity,&imported),"identity certificate")
    guard let imported,publicHash(imported)==m.leafFingerprint else{throw IntegrationFailure("PERSONAL_IDENTITY","Installed identity fingerprint mismatch")}
    for host in ["127.0.0.1","localhost"] {
        var trust:SecTrust?;try checked(SecTrustCreateWithCertificates([leaf,root]as CFArray,SecPolicyCreateSSL(true,host as CFString),&trust),"SSL policy")
        guard let trust else{throw IntegrationFailure("PERSONAL_TRUST","Trust object unavailable")}
        var error:CFError?;guard SecTrustEvaluateWithError(trust,&error)else{throw IntegrationFailure("PERSONAL_TRUST","Normal SSL trust failed for \(host): \(String(describing:error))")}
    }
    return m
}
func runPersonalTool(arguments:[String])->Never {
    do {
        guard arguments.count>=4,getuid() != 0 else{throw IntegrationFailure("ARGUMENTS","Non-root explicit personal tool required")}
        switch arguments[2] {
        case "check":
            guard arguments.count==4 else{throw IntegrationFailure("ARGUMENTS","check directory")}
            let m=try loadPersonalTLS(directory:URL(fileURLWithPath:arguments[3]));let data=try JSONSerialization.data(withJSONObject:m.status(now:Date().timeIntervalSince1970*1000),options:[.sortedKeys]);FileHandle.standardOutput.write(data);print("")
        case "snapshot-copy":
            guard arguments.count==5 else{throw IntegrationFailure("ARGUMENTS","snapshot-copy source destination")}
            print(try SnapshotMigration.copyVerified(source:URL(fileURLWithPath:arguments[3]),destination:URL(fileURLWithPath:arguments[4])))
        case "snapshot-check":
            guard arguments.count==4 else{throw IntegrationFailure("ARGUMENTS","snapshot-check source")};_ = try AppliedSnapshot.read(Data(contentsOf:URL(fileURLWithPath:arguments[3])));print("VALID snapshot schema1 protocol2")
        case "delete-key":
            guard arguments.count==4,arguments[3].hasPrefix("Chime Helper Personal Loopback "),arguments[3].dropFirst("Chime Helper Personal Loopback ".count).count==32 else{throw IntegrationFailure("ARGUMENTS","Exact personal private-key label required")}
            let keychain=try loginKeychain();let q:[String:Any]=[kSecClass as String:kSecClassKey,kSecAttrKeyClass as String:kSecAttrKeyClassPrivate,kSecAttrLabel as String:arguments[3],kSecMatchSearchList as String:[keychain]]
            let status=SecItemDelete(q as CFDictionary);guard status==errSecSuccess || status==errSecItemNotFound else{throw IntegrationFailure("KEYCHAIN","Exact personal key removal failed")};print("Exact personal private key removed or already absent")
        case "import":
            guard arguments.count==5,arguments[4].hasPrefix("Chime Helper Personal Loopback ") else{throw IntegrationFailure("ARGUMENTS","import generation directory label")}
            let dir=URL(fileURLWithPath:arguments[3]),label=arguments[4];try privatePath(dir,directory:true)
            let keychain=try loginKeychain();var existing:CFTypeRef?
            let q:[String:Any]=[kSecClass as String:kSecClassCertificate,kSecAttrLabel as String:label,kSecMatchSearchList as String:[keychain]]
            guard SecItemCopyMatching(q as CFDictionary,&existing)==errSecItemNotFound else{throw IntegrationFailure("IDENTITY_EXISTS","Refusing duplicate identity label")}
            var trusted:SecTrustedApplication?;try checked(SecTrustedApplicationCreateFromPath(CommandLine.arguments[0],&trusted),"restricted binary access")
            var access:SecAccess?;try checked(SecAccessCreate(label as CFString,[trusted!]as CFArray,&access),"helper-only initial key ACL")
            let passwordURL=dir.appendingPathComponent("p12-password.txt"),p12URL=dir.appendingPathComponent("leaf.p12");try privatePath(passwordURL);try privatePath(p12URL)
            let password=try String(contentsOf:passwordURL,encoding:.utf8).trimmingCharacters(in:.newlines)
            let options:[String:Any]=[kSecImportExportPassphrase as String:password,kSecImportExportKeychain as String:keychain,kSecImportExportAccess as String:access!]
            var rows:CFArray?;try checked(SecPKCS12Import(try Data(contentsOf:p12URL)as CFData,options as CFDictionary,&rows),"import personal leaf")
            guard let imported=rows as? [[String:Any]],imported.count==1,let item=imported[0][kSecImportItemIdentity as String] else{throw IntegrationFailure("KEYCHAIN","Expected one leaf identity")}
            let identity=item as! SecIdentity;var key:SecKey?;try checked(SecIdentityCopyPrivateKey(identity,&key),"leaf private key")
            try checked(SecItemUpdate([kSecClass as String:kSecClassKey,kSecValueRef as String:key!]as CFDictionary,[kSecAttrLabel as String:label]as CFDictionary),"personal key label")
            print("Imported one personal leaf into login Keychain; helper-only initial ACL; no secret output")
        default:throw IntegrationFailure("ARGUMENTS","Unknown personal tool")
        }
        exit(0)
    }catch{fputs("Personal tool failed: \(error)\n",stderr);exit(1)}
}
