import Foundation
import AppKit

// Public macOS events observed on main queue, same queue as protocol and timer mutations.
final class NativeLifecycleNotifications {
    private var observers: [(NotificationCenter, NSObjectProtocol)] = []
    init(sleep: @escaping () -> Void, wake: @escaping () -> Void, clock: @escaping (String) -> Void) {
        let workspace=NSWorkspace.shared.notificationCenter
        observe(workspace,NSWorkspace.willSleepNotification){sleep()}
        observe(workspace,NSWorkspace.didWakeNotification){wake()}
        observe(.default,.NSSystemClockDidChange){clock("system-clock-change")}
        observe(.default,.NSSystemTimeZoneDidChange){clock("system-timezone-change")}
    }
    private func observe(_ center: NotificationCenter,_ name: Notification.Name,_ callback: @escaping () -> Void) {
        observers.append((center,center.addObserver(forName:name,object:nil,queue:.main){_ in callback()}))
    }
    deinit { for (center,token) in observers { center.removeObserver(token) } }
}
