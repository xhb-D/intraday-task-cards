import Foundation

public struct OutputPreferences: Equatable, Codable {
    public var voiceEnabled: Bool
    public var selectedVoiceURI: String
    public var notifyEnabled: Bool
    public init(voiceEnabled: Bool = false, selectedVoiceURI: String = "", notifyEnabled: Bool = false) {
        self.voiceEnabled=voiceEnabled;self.selectedVoiceURI=selectedVoiceURI;self.notifyEnabled=notifyEnabled
    }
    public static func decode(_ data: Data) throws -> OutputPreferences {
        _ = try ChimeSnapshot.decode(data) // Reuse unchanged strict Web-shaped validation.
        let raw=try JSONSerialization.jsonObject(with:data) as! [String:Any]
        return OutputPreferences(voiceEnabled:raw["voiceEnabled"] as! Bool,selectedVoiceURI:raw["selectedVoiceURI"] as! String,notifyEnabled:raw["notifyEnabled"] as! Bool)
    }
}
public struct Beep: Codable, Equatable {
    public let startAt: Double
    public let frequency: Double
    public let duration: Double
    public let attackAt: Double
    public let releaseAt: Double
    public let initialGain: Double
    public let peakGain: Double
    public let finalGain: Double
}
public struct SoundPlan: Codable, Equatable {
    public let beeps: [Beep]
    public init(kind: String) throws {
        let count: Int
        switch kind {case "early": count=1;case "preview": count=2;case "main":count=3;default:throw POCError("Unknown output kind")}
        beeps=(0..<count).map {i in Beep(startAt:0.03+Double(i)*0.3,frequency:i==count-1 && count>1 ? 880:660,duration:0.2,attackAt:0.015,releaseAt:0.18,initialGain:0.0001,peakGain:0.12,finalGain:0.0001)}
    }
    public var duration: Double {beeps.last!.startAt+beeps.last!.duration}
    public func gain(_ beep: Beep, elapsed: Double) -> Double {
        guard elapsed>=0 && elapsed<beep.duration else{return 0}
        if elapsed<beep.attackAt{return beep.initialGain*pow(beep.peakGain/beep.initialGain,elapsed/beep.attackAt)}
        if elapsed<beep.releaseAt{return beep.peakGain*pow(beep.finalGain/beep.peakGain,(elapsed-beep.attackAt)/(beep.releaseAt-beep.attackAt))}
        return beep.finalGain
    }
    public func samples(rate: Int = 44100) -> [Float] {
        precondition(rate>0)
        return (0..<Int(ceil(duration*Double(rate)))).map {frame in
            let t=Double(frame)/Double(rate)
            return Float(beeps.reduce(0.0) {sum,beep in let dt=t-beep.startAt;return sum+gain(beep,elapsed:dt)*sin(2*Double.pi*beep.frequency*dt)})
        }
    }
}
public struct NativeVoice: Codable, Equatable {
    public let identifier: String
    public let name: String
    public let language: String
    public init(identifier:String,name:String,language:String){self.identifier=identifier;self.name=name;self.language=language}
}
public struct VoiceResolution: Equatable {
    public let voice: NativeVoice?
    public let savedVoiceUnavailable: Bool
    public init(saved: String, voices: [NativeVoice]) {
        let explicit=voices.first {$0.identifier==saved}
        voice=explicit ?? voices.first {$0.language.lowercased()=="zh-cn"} ?? voices.first {$0.language.lowercased().hasPrefix("zh-")}
        savedVoiceUnavailable = !saved.isEmpty && explicit == nil
    }
}
public struct ChannelResult: Codable, Equatable {
    public var status: String
    public var message: String?
    public var voiceIdentifier: String?
    public var warning: String?
    public init(_ status:String,message:String?=nil,voiceIdentifier:String?=nil,warning:String?=nil){self.status=status;self.message=message;self.voiceIdentifier=voiceIdentifier;self.warning=warning}
}
public struct OutputResult: Codable, Equatable {
    public var sound: ChannelResult
    public var speech: ChannelResult
    public var notification: ChannelResult
}
public struct OutputContent: Codable, Equatable {
    public let speech: String
    public let title: String
    public let body: String
    public init(kind:String,boundaryMs:Double,earlySeconds:Int) throws {
        guard boundaryMs.isFinite else{throw POCError("Non-finite output boundary")}
        var calendar=Calendar(identifier:.gregorian);calendar.timeZone=TimeZone(identifier:"Asia/Shanghai")!
        let parts=calendar.dateComponents([.hour,.minute],from:Date(timeIntervalSince1970:boundaryMs/1000))
        let hhmm=String(format:"%02d:%02d",parts.hour!,parts.minute!)
        switch kind {
        case "main":
            speech = "现在 \(hhmm)"
            title = "报时"
            body = "现在时间 \(hhmm)"
        case "early":
            speech = "距离报时\(earlySeconds) 秒"
            title = "即将报时"
            body = "\(hhmm)，还有 \(earlySeconds) 秒"
        case "preview":speech="提示音试听。";title="";body=""
        default:throw POCError("Unknown output kind")
        }
    }
}
public protocol ChimeSoundDriver: AnyObject {
    func play(_ plan:SoundPlan,finished:@escaping()->Void) throws
    func stop()
}
public protocol ChimeSpeechDriver: AnyObject {
    func voices() -> [NativeVoice]
    func speak(_ text:String,voice:NativeVoice,rate:Float) throws
    func cancel()
}
public enum NotificationAuthorization: String, Codable {case notDetermined,denied,authorized,provisional,unavailable}
public protocol ChimeNotificationDriver: AnyObject {
    func authorization(_ completion:@escaping(NotificationAuthorization)->Void)
    func send(id:String,title:String,body:String,completion:@escaping(ChannelResult)->Void)
    func requestPermission(_ completion:@escaping(ChannelResult)->Void)
}
// Main-queue confined by native adapter. No schedule math, timers or slot filtering here.
public final class NativeChimeOutput {
    private let sound: ChimeSoundDriver
    private let speech: ChimeSpeechDriver
    private let notification: ChimeNotificationDriver
    private var generation=0
    public var speechRate: Float = 0.475 // Initial perceptual candidate; not Web API numerical equivalence.
    public init(sound:ChimeSoundDriver,speech:ChimeSpeechDriver,notification:ChimeNotificationDriver){self.sound=sound;self.speech=speech;self.notification=notification}
    public func stop(){generation+=1;sound.stop();speech.cancel()} // Delivered notifications are retained, as production stop().
    public func voices()->[NativeVoice]{speech.voices()}
    public func requestNotificationPermission(preferences:OutputPreferences,completion:@escaping(ChannelResult)->Void){
        guard preferences.notifyEnabled else{completion(ChannelResult("off"));return}
        notification.requestPermission(completion) // Explicit dev/user action only; emit never calls this.
    }
    public func emit(_ event:ScheduleEvent,preferences:OutputPreferences,canOutput:@escaping()->Bool,completion:@escaping(OutputResult)->Void){
        let ticket=generation
        let allowed={self.generation==ticket && canOutput()}
        var result=OutputResult(sound:ChannelResult("skipped"),speech:ChannelResult("off"),notification:ChannelResult("off"))
        let preview=event.kind=="preview"
        guard allowed() else {if preferences.voiceEnabled{result.speech=ChannelResult("skipped")};if preferences.notifyEnabled && !preview{result.notification=ChannelResult("skipped")};completion(result);return}
        let plan:SoundPlan, content:OutputContent
        do {plan=try SoundPlan(kind:event.kind);content=try OutputContent(kind:event.kind,boundaryMs:event.boundaryAt ?? event.targetAt,earlySeconds:event.earlySeconds ?? 0)}
        catch {result.sound=ChannelResult("error",message:String(describing:error));completion(result);return}
        var soundDone = !preview, channelsDone=false, delivered=false, launchingSound=true
        func finish(){
            guard soundDone && channelsDone && !delivered else{return};delivered=true
            if !allowed() && result.sound.status=="ok"{result.sound=ChannelResult("cancelled")}
            completion(result)
        }
        do {
            try sound.play(plan){soundDone=true;if !launchingSound{finish()}}
            result.sound=ChannelResult("ok")
        } catch {result.sound=ChannelResult("error",message:String(describing:error));soundDone=true}
        launchingSound=false
        if preferences.voiceEnabled {
            if !allowed(){result.speech=ChannelResult("skipped")}
            else {
                let resolution=VoiceResolution(saved:preferences.selectedVoiceURI,voices:speech.voices())
                if let voice=resolution.voice {
                    do {speech.cancel();try speech.speak(content.speech,voice:voice,rate:speechRate);result.speech=ChannelResult("ok",voiceIdentifier:voice.identifier,warning:resolution.savedVoiceUnavailable ? "saved voice unavailable on native helper":nil)}
                    catch {result.speech=ChannelResult("error",message:String(describing:error),voiceIdentifier:voice.identifier)}
                } else {result.speech=ChannelResult("unavailable",message:"No Chinese voice available; sound continues")}
            }
        }
        guard preferences.notifyEnabled && !preview else {channelsDone=true;finish();return}
        guard allowed() else {result.notification=ChannelResult("skipped");channelsDone=true;finish();return}
        notification.authorization {state in
            if !allowed(){result.notification=ChannelResult("skipped");channelsDone=true;finish();return}
            guard state == .authorized || state == .provisional else {
                result.notification=ChannelResult(state == .denied ? "denied":"unavailable",message:state.rawValue);channelsDone=true;finish();return
            }
            self.notification.send(id:UUID().uuidString,title:content.title,body:content.body){status in result.notification=status;channelsDone=true;finish()}
        }
    }
}
