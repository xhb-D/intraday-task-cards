import Foundation
import AVFoundation
import UserNotifications
import ChimeCore

final class EngineChimeSound:ChimeSoundDriver {
    private let engine=AVAudioEngine()
    private let format=AVAudioFormat(standardFormatWithSampleRate:44100,channels:1)!
    private var active:[UUID:(AVAudioPlayerNode,()->Void)]=[:]
    func play(_ plan:SoundPlan,finished:@escaping()->Void)throws {
        let samples=plan.samples()
        guard let buffer=AVAudioPCMBuffer(pcmFormat:format,frameCapacity:AVAudioFrameCount(samples.count)),let channel=buffer.floatChannelData?[0] else{throw POCError("PCM buffer allocation failed")}
        buffer.frameLength=AVAudioFrameCount(samples.count)
        samples.withUnsafeBufferPointer{channel.update(from:$0.baseAddress!,count:samples.count)}
        let node=AVAudioPlayerNode(),id=UUID();engine.attach(node);engine.connect(node,to:engine.mainMixerNode,format:format)
        do {if !engine.isRunning {try engine.start()}}
        catch {engine.detach(node);throw error}
        active[id]=(node,finished)
        node.scheduleBuffer(buffer,completionCallbackType:.dataPlayedBack){[weak self] _ in
            DispatchQueue.main.async {
                guard let self,let item=self.active.removeValue(forKey:id) else{return}
                item.0.stop();self.engine.detach(item.0);if self.active.isEmpty{self.engine.pause()};item.1()
            }
        }
        node.play()
    }
    func stop(){
        let players=active;active=[:]
        for (_,item) in players{item.0.stop();engine.detach(item.0)}
        engine.pause()
        for (_,item) in players{item.1()}
    }
}
// All synth access is main-queue confined; SDK delegate is Sendable, framework object is not.
final class SynthChimeSpeech:NSObject,ChimeSpeechDriver,AVSpeechSynthesizerDelegate,@unchecked Sendable {
    private let synth=AVSpeechSynthesizer()
    private let log:([String:Any])->Void
    init(log:@escaping([String:Any])->Void){self.log=log;super.init();synth.delegate=self}
    func voices()->[NativeVoice]{AVSpeechSynthesisVoice.speechVoices().map{NativeVoice(identifier:$0.identifier,name:$0.name,language:$0.language)}}
    func speak(_ text:String,voice:NativeVoice,rate:Float)throws {
        guard let resolved=AVSpeechSynthesisVoice(identifier:voice.identifier) else{throw POCError("Native voice disappeared")}
        let utterance=AVSpeechUtterance(string:text);utterance.voice=resolved;utterance.rate=rate
        synth.speak(utterance)
    }
    func cancel(){synth.stopSpeaking(at:.immediate)}
    func speechSynthesizer(_ synthesizer:AVSpeechSynthesizer,didStart utterance:AVSpeechUtterance){DispatchQueue.main.async{self.log(["type":"speech-lifecycle","status":"started","text":utterance.speechString,"rate":utterance.rate])}}
    func speechSynthesizer(_ synthesizer:AVSpeechSynthesizer,didFinish utterance:AVSpeechUtterance){DispatchQueue.main.async{self.log(["type":"speech-lifecycle","status":"finished","text":utterance.speechString])}}
    func speechSynthesizer(_ synthesizer:AVSpeechSynthesizer,didCancel utterance:AVSpeechUtterance){DispatchQueue.main.async{self.log(["type":"speech-lifecycle","status":"cancelled","text":utterance.speechString])}}
}
final class CenterChimeNotification:NSObject,ChimeNotificationDriver,UNUserNotificationCenterDelegate {
    private let center:UNUserNotificationCenter?
    private var requestInFlight=false
    private var requestWaiters:[(ChannelResult)->Void]=[]
    private let log:([String:Any])->Void
    init(log:@escaping([String:Any])->Void){
        self.log=log
        // UN current() throws an uncaught ObjC exception for an unbundled CLI. Tested separately.
        center=Bundle.main.bundleIdentifier == "com.xhbd.ChimeHelper.Phase3B.Dev" ? UNUserNotificationCenter.current():nil
        super.init();center?.delegate=self
    }
    func authorization(_ completion:@escaping(NotificationAuthorization)->Void){
        guard let center else{completion(.unavailable);return}
        center.getNotificationSettings{settings in DispatchQueue.main.async {
            let state:NotificationAuthorization
            switch settings.authorizationStatus {case .notDetermined:state = .notDetermined;case .denied:state = .denied;case .authorized:state = .authorized;case .provisional:state = .provisional;default:state = .unavailable}
            completion(state)
        }}
    }
    func send(id:String,title:String,body:String,completion:@escaping(ChannelResult)->Void){
        guard let center else{completion(ChannelResult("unavailable",message:"CLI has no dev notification app identity"));return}
        let content=UNMutableNotificationContent();content.title=title;content.body=body;content.sound=nil
        center.add(UNNotificationRequest(identifier:id,content:content,trigger:nil)){error in DispatchQueue.main.async {
            completion(error.map{ChannelResult("error",message:$0.localizedDescription)} ?? ChannelResult("ok"))
        }}
    }
    func requestPermission(_ completion:@escaping(ChannelResult)->Void){
        guard let center else{completion(ChannelResult("unavailable",message:"CLI has no dev notification app identity"));return}
        requestWaiters.append(completion);guard !requestInFlight else{return};requestInFlight=true
        func finish(_ result:ChannelResult){let callbacks=self.requestWaiters;self.requestWaiters=[];self.requestInFlight=false;callbacks.forEach{$0(result)}}
        authorization{state in
            switch state {
            case .authorized,.provisional:finish(ChannelResult("granted"))
            case .denied:finish(ChannelResult("denied"))
            case .unavailable:finish(ChannelResult("unavailable"))
            case .notDetermined:
                center.requestAuthorization(options:[.alert]){granted,error in DispatchQueue.main.async {
                    finish(error.map{ChannelResult("error",message:$0.localizedDescription)} ?? ChannelResult(granted ? "granted":"denied"))
                }}
            }
        }
    }
    func userNotificationCenter(_ center:UNUserNotificationCenter,willPresent notification:UNNotification,withCompletionHandler completionHandler:@escaping(UNNotificationPresentationOptions)->Void){
        DispatchQueue.main.async{self.log(["type":"notification-presented","title":notification.request.content.title,"body":notification.request.content.body]);completionHandler([.banner,.list])}
    }
}
