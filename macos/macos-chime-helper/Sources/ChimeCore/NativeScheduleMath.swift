import Foundation

public struct ScheduleEvent: Codable, Equatable {
    public var kind: String
    public var targetAt: Double
    public var boundaryAt: Double?
    public var earlySeconds: Int?
    public var slotId: String?
    public var slotIds: [String]?
    public var targetSecond: Double?
    public init(kind: String, targetAt: Double, boundaryAt: Double? = nil, earlySeconds: Int? = nil, slotId: String? = nil, slotIds: [String]? = nil, targetSecond: Double? = nil) {
        self.kind=kind; self.targetAt=targetAt; self.boundaryAt=boundaryAt; self.earlySeconds=earlySeconds
        self.slotId=slotId; self.slotIds=slotIds; self.targetSecond=targetSecond
    }
}
public enum NativeMath {
    public static let timezone = TimeZone(identifier: "Asia/Shanghai")!
    public static func nextBoundary(periodMinutes: Int, nowMs: Double) throws -> Double {
        guard (1...1440).contains(periodMinutes), nowMs.isFinite else { throw POCError("Invalid boundary input") }
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = timezone
        let now = Date(timeIntervalSince1970: nowMs/1000)
        let startDate = calendar.startOfDay(for: now)
        guard let nextDate = calendar.date(byAdding: .day, value: 1, to: startDate) else { throw POCError("Invalid calendar day") }
        let start = startDate.timeIntervalSince1970*1000, nextDay = nextDate.timeIntervalSince1970*1000
        if periodMinutes == 1440 { return nextDay }
        let period = Double(periodMinutes)*60000
        let candidate = start+(floor((nowMs-start)/period)+1)*period
        if candidate < nextDay { return candidate }
        return 1440 % periodMinutes == 0 ? nextDay : nextDay+period
    }
    public static func earlyTarget(boundaryMs: Double, seconds: Int, nowMs: Double) throws -> Double? {
        guard boundaryMs.isFinite, nowMs.isFinite, seconds >= 0 else { throw POCError("Invalid early input") }
        if seconds == 0 { return nil }
        let target = boundaryMs-Double(seconds)*1000
        return target > nowMs ? target : nil
    }
    public static func merge(_ events: [ScheduleEvent]) -> [ScheduleEvent] {
        var groups: [Double:[ScheduleEvent]] = [:]
        for event in events where event.targetAt.isFinite && ["main","early"].contains(event.kind) { groups[floor(event.targetAt/1000),default:[]].append(event) }
        return groups.keys.sorted().compactMap { second in
            let group = groups[second]!, hasMain = group.contains { $0.kind == "main" }
            let selected = hasMain ? group.filter { $0.kind == "main" } : group
            guard var first = selected.first else { return nil }
            first.slotIds=[]; first.targetSecond=second
            for event in selected {
                let ids = event.slotIds ?? event.slotId.map { [$0] } ?? []
                for id in ids where !first.slotIds!.contains(id) { first.slotIds!.append(id) }
            }
            return first // Production retains first selected event metadata, even for different early semantics.
        }
    }
}
