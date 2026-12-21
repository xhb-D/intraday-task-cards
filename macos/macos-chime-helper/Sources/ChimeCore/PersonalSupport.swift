import Foundation

// Personal packaging policy only; canonical configuration and frozen output engine are unchanged.
public enum PersonalPolicy {
    public static func outputPreferences(_ saved:OutputPreferences)->OutputPreferences {
        var effective=saved;effective.notifyEnabled=false;return effective
    }
    public static func tlsState(leafExpiry:Double,rootExpiry:Double,now:Double)->String {
        let window=30.0*86400000
        if rootExpiry<=now+window{return "TLS_ROOT_REPLACEMENT_REQUIRED"}
        if leafExpiry<=now+window{return "TLS_RENEWAL_REQUIRED"}
        return "TLS_VALID"
    }
}
public struct PersonalTLSMetadata:Codable {
    public let schema:Int
    public let rootLabel:String
    public let leafLabel:String
    public let rootFingerprint:String
    public let leafFingerprint:String
    public let rootNotAfter:Double
    public let leafNotAfter:Double
    public let leafDER:String
    public let generation:String
    public static func read(_ data:Data,now:Double)throws->Self {
        let m=try JSONDecoder().decode(Self.self,from:data)
        func hex(_ v:String)->Bool{v.count==64 && v.allSatisfy{"0123456789ABCDEF".contains($0)}}
        guard m.schema==1,m.rootLabel=="Chime Helper Personal Local CA",m.leafLabel.hasPrefix("Chime Helper Personal Loopback "),hex(m.rootFingerprint),hex(m.leafFingerprint),m.generation.count==32,m.generation.allSatisfy({"0123456789abcdef".contains($0)}),m.leafDER=="generations/\(m.generation)/leaf.der",m.rootNotAfter.isFinite,m.leafNotAfter.isFinite,m.rootNotAfter>now,m.leafNotAfter>now,m.leafNotAfter<m.rootNotAfter else{throw IntegrationFailure("PERSONAL_TLS_METADATA","Invalid or expired personal TLS metadata")}
        return m
    }
    public func status(now:Double)->[String:Any] { ["state":PersonalPolicy.tlsState(leafExpiry:leafNotAfter,rootExpiry:rootNotAfter,now:now),"leafLabel":leafLabel,"leafFingerprint":leafFingerprint,"rootFingerprint":rootFingerprint,"leafNotAfter":leafNotAfter,"rootNotAfter":rootNotAfter] }
}
