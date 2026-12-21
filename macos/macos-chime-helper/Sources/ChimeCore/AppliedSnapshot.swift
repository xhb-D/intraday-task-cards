import Foundation
import CryptoKit
import CoreFoundation
import Darwin

public struct IntegrationFailure: Error { public let code:String;public let message:String;public init(_ code:String,_ message:String){self.code=code;self.message=message} }
public enum ChimeConfigHash {
    public static func bytes(_ config:Any)throws->Data {
        let data=try JSONSerialization.data(withJSONObject:config,options:[.sortedKeys,.withoutEscapingSlashes])
        _ = try ChimeSnapshot.decode(data)
        return data
    }
    public static func value(_ config:Any)throws->String {SHA256.hash(data:try bytes(config)).map{String(format:"%02x",$0)}.joined()}
}
public struct AppliedSnapshot {
    public let canonicalRevision:Int64
    public let configHash:String
    public let chime:[String:Any]
    public let appliedAt:Double
    public var configData:Data {try! ChimeConfigHash.bytes(chime)}
    public var payload:[String:Any] {["schemaVersion":1,"protocolVersion":2,"canonicalRevision":canonicalRevision,"configHash":configHash,"chime":chime,"appliedAt":appliedAt]}
    public static func incoming(_ raw:[String:Any],at:Double)throws->AppliedSnapshot {
        guard Set(raw.keys)==["protocolVersion","canonicalRevision","configHash","chime"] else{throw IntegrationFailure("INVALID_CONFIG","Unknown or missing envelope fields")}
        guard number(raw["protocolVersion"],max:2)==2 else{throw IntegrationFailure("VERSION_MISMATCH","Protocol2 required")}
        guard let revision=number(raw["canonicalRevision"],max:9007199254740991),let hash=raw["configHash"]as? String,let chime=raw["chime"]as? [String:Any] else{throw IntegrationFailure("INVALID_CONFIG","Revision/hash/chime required")}
        guard hash == (try ChimeConfigHash.value(chime)) else{throw IntegrationFailure("HASH_MISMATCH","Chime SHA256 differs")}
        return AppliedSnapshot(canonicalRevision:revision,configHash:hash,chime:chime,appliedAt:at)
    }
    public static func read(_ data:Data)throws->AppliedSnapshot {
        guard let raw=try JSONSerialization.jsonObject(with:data)as? [String:Any],Set(raw.keys)==["schemaVersion","protocolVersion","canonicalRevision","configHash","chime","appliedAt"],number(raw["schemaVersion"],max:1)==1,
              let at=raw["appliedAt"]as? NSNumber,CFGetTypeID(at) != CFBooleanGetTypeID(),at.doubleValue.isFinite,at.doubleValue>=0 else{throw IntegrationFailure("CORRUPT","Invalid stored snapshot")}
        var incoming=raw;incoming.removeValue(forKey:"schemaVersion");incoming.removeValue(forKey:"appliedAt")
        return try Self.incoming(incoming,at:at.doubleValue)
    }
    public static func number(_ raw:Any?,max:Int64)->Int64? {
        guard let n=raw as? NSNumber,CFGetTypeID(n) != CFBooleanGetTypeID(),n.doubleValue.isFinite,n.doubleValue>=0,n.doubleValue<=Double(max),n.doubleValue.rounded()==n.doubleValue else{return nil};return n.int64Value
    }
}
public protocol SnapshotFiles:AnyObject {
    func read()throws->Data?
    func replace(_ data:Data)throws
    func remove()throws
}
public final class DiskSnapshotFiles:SnapshotFiles {
    public let file:URL
    public init(directory:URL){file=directory.appendingPathComponent("applied-snapshot.json")}
    public func read()throws->Data? {
        guard FileManager.default.fileExists(atPath:file.path) else{return nil}
        return try Data(contentsOf:file)
    }
    public func replace(_ data:Data)throws {
        let fm=FileManager.default,dir=file.deletingLastPathComponent()
        try fm.createDirectory(at:dir,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        let temp=dir.appendingPathComponent(".snapshot-\(UUID().uuidString).tmp");defer{try? fm.removeItem(at:temp)}
        try data.write(to:temp,options:.withoutOverwriting);try fm.setAttributes([.posixPermissions:0o600],ofItemAtPath:temp.path)
        guard try Data(contentsOf:temp)==data else{throw IntegrationFailure("PERSISTENCE_ERROR","Temporary snapshot verification failed")}
        let handle=try FileHandle(forWritingTo:temp);try handle.synchronize();try handle.close()
        guard rename(temp.path,file.path)==0 else{throw POSIXError(POSIXErrorCode(rawValue:errno) ?? .EIO)}
    }
    public func remove()throws {if FileManager.default.fileExists(atPath:file.path){try FileManager.default.removeItem(at:file)}}
}
public final class AppliedSnapshotStore {
    private let files:SnapshotFiles
    public private(set) var snapshot:AppliedSnapshot?
    public private(set) var state="NONE"
    public private(set) var lastError:String?
    public init(files:SnapshotFiles){self.files=files;do{if let data=try files.read(){snapshot=try AppliedSnapshot.read(data);state="VALID"}}catch{state="CORRUPT";lastError=String(describing:error)}}
    public func apply(_ raw:[String:Any],at:Double)throws->AppliedSnapshot {
        let next=try AppliedSnapshot.incoming(raw,at:at),data=try JSONSerialization.data(withJSONObject:next.payload,options:[.sortedKeys,.withoutEscapingSlashes])
        let prior:Data?
        do {prior=try files.read()}catch{lastError="Cannot read prior snapshot";throw IntegrationFailure("PERSISTENCE_ERROR",lastError!)}
        do {
            try files.replace(data)
            guard let actual=try files.read(),actual==data else{throw IntegrationFailure("PERSISTENCE_ERROR","Snapshot read-back mismatch")}
            let checked=try AppliedSnapshot.read(actual)
            guard checked.configHash==next.configHash,checked.canonicalRevision==next.canonicalRevision else{throw IntegrationFailure("PERSISTENCE_ERROR","Snapshot read-back validation failed")}
        }catch {
            // Runtime remains old. Restore the prior raw file, including a prior CORRUPT file, before reporting failure.
            do {if let prior{try files.replace(prior)}else{try files.remove()};guard try files.read()==prior else{throw IntegrationFailure("PERSISTENCE_ERROR","Rollback read-back mismatch")}}
            catch {lastError="Snapshot persistence failed and rollback could not be verified";throw IntegrationFailure("PERSISTENCE_ERROR",lastError!)}
            lastError="Snapshot persistence/read-back failed; prior file retained";throw IntegrationFailure("PERSISTENCE_ERROR",lastError!)
        }
        snapshot=next;state="VALID";lastError=nil;return next
    }
}
