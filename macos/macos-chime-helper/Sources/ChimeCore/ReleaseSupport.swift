import Foundation
import Darwin

// Packaging support only. AppliedSnapshot validation and persistence remain the Phase3C implementation.
public enum SnapshotMigration {
    public static func copyVerified(source:URL,destination:URL)throws->String {
        let fm=FileManager.default
        for url in [source,destination,destination.deletingLastPathComponent()] {
            if (try? url.resourceValues(forKeys:[.isSymbolicLinkKey]).isSymbolicLink)==true{throw IntegrationFailure("MIGRATION_PATH","Symlink snapshot paths refused")}
        }
        guard source.standardizedFileURL != destination.standardizedFileURL else{throw IntegrationFailure("MIGRATION_PATH","Source and destination must differ")}
        if fm.fileExists(atPath:destination.path) {
            _ = try AppliedSnapshot.read(Data(contentsOf:destination))
            return "DESTINATION_RETAINED"
        }
        let bytes=try Data(contentsOf:source);_ = try AppliedSnapshot.read(bytes)
        let dir=destination.deletingLastPathComponent()
        try fm.createDirectory(at:dir,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        let temp=dir.appendingPathComponent(".migration-\(UUID().uuidString)");defer{try? fm.removeItem(at:temp)}
        try bytes.write(to:temp,options:.withoutOverwriting);try fm.setAttributes([.posixPermissions:0o600],ofItemAtPath:temp.path)
        let checked=try Data(contentsOf:temp);guard checked==bytes else{throw IntegrationFailure("MIGRATION_VERIFY","Copy verification failed")};_ = try AppliedSnapshot.read(checked)
        let handle=try FileHandle(forWritingTo:temp);try handle.synchronize();try handle.close()
        // link is a same-volume atomic commit that refuses a concurrently created destination.
        guard link(temp.path,destination.path)==0 else{throw IntegrationFailure("MIGRATION_COMMIT","Destination exists or atomic commit failed")}
        guard try Data(contentsOf:destination)==bytes else{throw IntegrationFailure("MIGRATION_VERIFY","Committed file verification failed")}
        return "COPIED_VERIFIED_COMMITTED"
    }
}

public final class BoundedReleaseLog {
    public let directory:URL
    public let maxBytes:Int
    public let archives:Int
    private let fm=FileManager.default
    private static let fields:Set<String>=["type","event","kind","state","at","actualAt","targetAt","resultAt","action","slotIds","target","reason","lifecycleState","runtimeState","outputCount","staleCount","mode","pid"]
    public init(directory:URL,maxBytes:Int=262144,archives:Int=3){self.directory=directory;self.maxBytes=maxBytes;self.archives=archives}
    public func append(_ raw:[String:Any])throws {
        // No unbounded text/nested payloads, tokens, canonical configs, keys, or private data.
        var row:[String:Any]=[:]
        for(k,v)in raw where Self.fields.contains(k) {
            if let s=v as? String{row[k]=String(s.prefix(128))}
            else if let n=v as? NSNumber{row[k]=n}
            else if k=="slotIds",let a=v as? [Int]{row[k]=Array(a.prefix(5))}
        }
        var bytes=try JSONSerialization.data(withJSONObject:row,options:[.sortedKeys]);bytes.append(10)
        guard bytes.count<=maxBytes,maxBytes>0,archives>=0 else{throw IntegrationFailure("LOG_LIMIT","Invalid log bounds")}
        guard (try? directory.resourceValues(forKeys:[.isSymbolicLinkKey]).isSymbolicLink) != true else{throw IntegrationFailure("LOG_PATH","Symlink log directory refused")}
        try fm.createDirectory(at:directory,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        let live=directory.appendingPathComponent("runtime.jsonl")
        for url in [live]+(archives>0 ? (1...archives).map{directory.appendingPathComponent("runtime.\($0).jsonl")}:[]) {
            guard (try? url.resourceValues(forKeys:[.isSymbolicLinkKey]).isSymbolicLink) != true else{throw IntegrationFailure("LOG_PATH","Symlink log files refused")}
        }
        let size=(try? fm.attributesOfItem(atPath:live.path)[.size]as? NSNumber)?.intValue ?? 0
        if size+bytes.count>maxBytes {
            if archives>0 {
                let last=directory.appendingPathComponent("runtime.\(archives).jsonl");if fm.fileExists(atPath:last.path){try fm.removeItem(at:last)}
                if archives>1{for i in stride(from:archives-1,through:1,by:-1){let old=directory.appendingPathComponent("runtime.\(i).jsonl");if fm.fileExists(atPath:old.path){try fm.moveItem(at:old,to:directory.appendingPathComponent("runtime.\(i+1).jsonl"))}}}
                if fm.fileExists(atPath:live.path){try fm.moveItem(at:live,to:directory.appendingPathComponent("runtime.1.jsonl"))}
            }else if fm.fileExists(atPath:live.path){try fm.removeItem(at:live)}
        }
        if !fm.fileExists(atPath:live.path){guard fm.createFile(atPath:live.path,contents:nil,attributes:[.posixPermissions:0o600])else{throw IntegrationFailure("LOG_IO","Cannot create bounded log")}}
        let h=try FileHandle(forWritingTo:live);defer{try? h.close()};try h.seekToEnd();try h.write(contentsOf:bytes)
    }
}
