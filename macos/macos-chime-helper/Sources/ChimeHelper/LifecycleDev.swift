import Foundation
import AppKit
import ChimeCore
func runLifecycleDev()->Never {
    var now=1791295500000.0,running=true,sleepCount=0,wakeCount=0,rebases=0
    let lifecycle=NativeLifecycle(clock:{now},running:{running},pause:{running=false},resume:{running=true},rebase:{rebases+=1},stop:{})
    let bridge=NativeLifecycleNotifications(sleep:{sleepCount+=1;lifecycle.sleep()},wake:{wakeCount+=1;lifecycle.wake()},clock:{lifecycle.changedClock(reason:$0)})
    NSWorkspace.shared.notificationCenter.post(name:NSWorkspace.willSleepNotification,object:nil)
    precondition(!running && lifecycle.state=="SUSPENDED")
    now+=600000
    NSWorkspace.shared.notificationCenter.post(name:NSWorkspace.didWakeNotification,object:nil)
    precondition(running && sleepCount==1 && wakeCount==1)
    NotificationCenter.default.post(name:.NSSystemClockDidChange,object:nil)
    NotificationCenter.default.post(name:.NSSystemTimeZoneDidChange,object:nil)
    precondition(rebases==2)
    withExtendedLifetime(bridge){}
    print("PHASE3D_NATIVE_NOTIFICATION_HARNESS PASS sleep/wake/clock/timezone public event bridge; injected, not real sleep")
    exit(0)
}
