import Foundation
import CoreFoundation

// A validated in-memory Web chime section snapshot. No storage or output preferences implementation.
public struct ChimeSlot: Equatable, Codable {
    public let slotId: String
    public var enabled: Bool
    public var paused: Bool
    public var preset: String
    public var minutes: Int
    public var earlySeconds: Int
    public var periodMinutes: Int { preset == "custom" ? minutes : Int(preset)! }
}
public struct ChimeSnapshot: Equatable {
    public let slots: [ChimeSlot]
    public static let slotIds = (1...5).map { "slot-\($0)" }
    public static let presets = ["3", "5", "15", "30", "60", "240", "custom"]
    public var eligible: [ChimeSlot] { slots.filter { $0.enabled && !$0.paused } }
    public static func decode(_ data: Data) throws -> ChimeSnapshot {
        let raw = try JSONSerialization.jsonObject(with: data)
        let root = try object(raw, keys: ["schemaVersion","slots","voiceEnabled","selectedVoiceURI","notifyEnabled","legacyImport"])
        guard try integer(root["schemaVersion"]!, 1...1) == 1,
              let values = root["slots"] as? [Any], values.count == 5 else { throw POCError("Chime config must contain exactly five slots") }
        var slots: [ChimeSlot] = []
        for (i, rawSlot) in values.enumerated() {
            let s = try object(rawSlot, keys: ["slotId","enabled","paused","preset","minutes","earlySeconds"])
            guard let id = s["slotId"] as? String, id == slotIds[i], let preset = s["preset"] as? String, presets.contains(preset) else { throw POCError("Invalid slot ID/order/preset") }
            let enabled = try boolean(s["enabled"]!), paused = try boolean(s["paused"]!)
            let minutes = try integer(s["minutes"]!, 1...1440)
            let period = preset == "custom" ? minutes : Int(preset)!
            let early = try integer(s["earlySeconds"]!, 0...min(600,period*60-1))
            slots.append(ChimeSlot(slotId: id, enabled: enabled, paused: paused, preset: preset, minutes: minutes, earlySeconds: early))
        }
        _ = try boolean(root["voiceEnabled"]!); _ = try boolean(root["notifyEnabled"]!)
        guard root["selectedVoiceURI"] is String else { throw POCError("Invalid selectedVoiceURI") }
        let legacy = try object(root["legacyImport"]!, keys: ["status","sourceVersion"])
        guard let status = legacy["status"] as? String, ["defaults","legacy-v1","unified-v1-import-default","recovery-default"].contains(status) else { throw POCError("Invalid legacy status") }
        if status == "legacy-v1" { _ = try integer(legacy["sourceVersion"]!,1...1) }
        else { guard legacy["sourceVersion"] is NSNull else { throw POCError("Invalid legacy sourceVersion") } }
        return ChimeSnapshot(slots: slots)
    }
    private static func object(_ raw: Any, keys: Set<String>) throws -> [String:Any] {
        guard let object = raw as? [String:Any], Set(object.keys) == keys else { throw POCError("Unknown or missing chime fields") }
        return object
    }
    private static func boolean(_ raw: Any) throws -> Bool {
        guard let n = raw as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { throw POCError("Chime boolean required") }
        return n.boolValue
    }
    private static func integer(_ raw: Any, _ range: ClosedRange<Int>) throws -> Int {
        guard let n = raw as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite,
              n.doubleValue.rounded(.towardZero) == n.doubleValue,
              n.doubleValue >= Double(range.lowerBound), n.doubleValue <= Double(range.upperBound) else { throw POCError("Chime integer outside allowed range") }
        return n.intValue
    }
}
