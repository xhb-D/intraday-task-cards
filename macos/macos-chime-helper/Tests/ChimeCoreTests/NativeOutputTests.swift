import XCTest
@testable import ChimeCore

final class OutputSoundFake:ChimeSoundDriver {
    var plans:[SoundPlan]=[],finishes:[()->Void]=[],stops=0,fail=false,onPlay:(()->Void)?
    func play(_ plan:SoundPlan,finished:@escaping()->Void)throws{plans.append(plan);if fail{throw POCError("sound fault")};finishes.append(finished);onPlay?()}
    func stop(){stops+=1;let callbacks=finishes;finishes=[];callbacks.forEach{$0()}}
}
final class OutputSpeechFake:ChimeSpeechDriver {
    var available=[NativeVoice(identifier:"zh",name:"Chinese",language:"zh-CN")],texts:[String]=[],rates:[Float]=[],cancels=0,fail=false
    func voices()->[NativeVoice]{available}
    func speak(_ text:String,voice:NativeVoice,rate:Float)throws{if fail{throw POCError("speech fault")};texts.append(text);rates.append(rate)}
    func cancel(){cancels+=1}
}
final class OutputNotificationFake:ChimeNotificationDriver {
    var state:NotificationAuthorization = .authorized, sends:[(String,String)]=[],requests=0,fail=false,delay=false,pending:((NotificationAuthorization)->Void)?
    func authorization(_ completion:@escaping(NotificationAuthorization)->Void){if delay{pending=completion}else{completion(state)}}
    func send(id:String,title:String,body:String,completion:@escaping(ChannelResult)->Void){sends.append((title,body));completion(ChannelResult(fail ? "error":"ok"))}
    func requestPermission(_ completion:@escaping(ChannelResult)->Void){requests+=1;completion(ChannelResult("granted"))}
}
final class NativeOutputTests:XCTestCase {
    let boundary=1735727400000.0 // Beijing 18:30.
    func harness()->(NativeChimeOutput,OutputSoundFake,OutputSpeechFake,OutputNotificationFake){let a=OutputSoundFake(),b=OutputSpeechFake(),c=OutputNotificationFake();return(NativeChimeOutput(sound:a,speech:b,notification:c),a,b,c)}
    func event(_ kind:String="main")->ScheduleEvent{ScheduleEvent(kind:kind,targetAt:boundary,boundaryAt:boundary,earlySeconds:30,slotIds:["slot-1","slot-2","slot-3"])}
    func run(_ o:NativeChimeOutput,_ event:ScheduleEvent,_ prefs:OutputPreferences = OutputPreferences(voiceEnabled:true,notifyEnabled:true),allowed:@escaping()->Bool={true})->OutputResult?{var result:OutputResult?;o.emit(event,preferences:prefs,canOutput:allowed){result=$0};return result}
    func testProductionOutputOracle()throws {
        let url=Bundle.module.url(forResource:"phase3b-output",withExtension:"json",subdirectory:"Fixtures")!
        let fixture=try JSONSerialization.jsonObject(with:Data(contentsOf:url))as! [String:Any]
        for row in fixture["cases"]as! [[String:Any]] {
            let kind=row["kind"]as! String,expected=row["expected"]as! [String:Any]
            let plan=try SoundPlan(kind:kind)
            let actual=plan.beeps.map {b->[String:Any] in ["frequency":b.frequency,"startAt":b.startAt,"stopAt":b.startAt+b.duration,"type":"sine","gain":[[b.initialGain,b.startAt],[b.peakGain,b.startAt+b.attackAt],[b.finalGain,b.startAt+b.releaseAt]]]}
            XCTAssertTrue(Oracle.equal(actual,expected["beeps"]!),"\(kind) sound mismatch")
            let content=try OutputContent(kind:kind,boundaryMs:(row["boundaryMs"]as! NSNumber).doubleValue,earlySeconds:row["earlySeconds"]as! Int)
            XCTAssertEqual(content.speech,expected["speechText"]as? String)
            if kind != "preview" {XCTAssertEqual(content.title,expected["notificationTitle"]as? String);XCTAssertEqual(content.body,expected["notificationBody"]as? String)}
        }
        for row in fixture["pcm"]as! [[String:Any]] {
            let plan=try SoundPlan(kind:row["kind"]as! String),samples=plan.samples()
            XCTAssertEqual(samples.count,row["frames"]as? Int)
            for pair in row["samples"]as! [[NSNumber]] {XCTAssertEqual(Double(samples[pair[0].intValue]),pair[1].doubleValue,accuracy:0.000001)}
        }
    }
    func testOneTwoThreeAndOrder()throws{for(kind,count)in [("early",1),("preview",2),("main",3)]{let p=try SoundPlan(kind:kind);XCTAssertEqual(p.beeps.count,count);XCTAssertEqual(p.beeps.map(\.frequency),count==1 ? [660]:Array(repeating:660.0,count:count-1)+[880]);XCTAssertEqual(p.duration,0.03+Double(count-1)*0.3+0.2)}}
    func testPCMHasLeadingSilenceAndExponentialEnvelope()throws{let p=try SoundPlan(kind:"main"),b=p.beeps[0],a=p.samples();XCTAssertTrue(a.prefix(1323).allSatisfy{$0==0});XCTAssertEqual(p.gain(b,elapsed:0),0.0001,accuracy:1e-12);XCTAssertEqual(p.gain(b,elapsed:0.015),0.12,accuracy:1e-12);XCTAssertEqual(p.gain(b,elapsed:0.18),0.0001,accuracy:1e-12);XCTAssertTrue(a.allSatisfy{$0.isFinite && abs($0)<=0.120001})}
    func testMainMergedSlotsInvokeSoundExactlyOnce(){let(o,a,_,_)=harness();XCTAssertEqual(run(o,event())?.sound.status,"ok");XCTAssertEqual(a.plans.count,1);XCTAssertEqual(a.plans[0].beeps.count,3)}
    func testRepeatedCallsDoNotMultiplySlotsOrSuppressSound(){let(o,a,b,_)=harness();_ = run(o,event());_ = run(o,event());XCTAssertEqual(a.plans.count,2);XCTAssertEqual(b.cancels,2);XCTAssertEqual(b.texts.count,2)}
    func testStopCancelsSoundAndSpeech(){let(o,a,b,_)=harness();_ = run(o,event());o.stop();XCTAssertEqual(a.stops,1);XCTAssertEqual(b.cancels,2)}
    func testPreviewWaitsForSoundAndNeverNotifies(){let(o,a,b,c)=harness();var result:OutputResult?;o.emit(event("preview"),preferences:OutputPreferences(voiceEnabled:true,notifyEnabled:true),canOutput:{true}){result=$0};XCTAssertNil(result);XCTAssertEqual(b.texts,["提示音试听。"]);XCTAssertTrue(c.sends.isEmpty);a.finishes.forEach{$0()};XCTAssertEqual(result?.sound.status,"ok");XCTAssertEqual(result?.notification.status,"off")}
    func testCancelledPreviewSettlesWithoutNewChannels(){let(o,_,_,c)=harness();var result:OutputResult?;o.emit(event("preview"),preferences:OutputPreferences(),canOutput:{true}){result=$0};o.stop();XCTAssertEqual(result?.sound.status,"cancelled");XCTAssertTrue(c.sends.isEmpty)}
    func testVoiceOffDoesNotCancelOrSpeak(){let(o,_,b,_)=harness();let r=run(o,event(),OutputPreferences());XCTAssertEqual(r?.speech.status,"off");XCTAssertEqual(b.cancels,0)}
    func testVoiceResolutionExactThenZhCNThenZh(){let cn=NativeVoice(identifier:"cn",name:"CN",language:"zh-CN"),hk=NativeVoice(identifier:"hk",name:"HK",language:"zh-HK"),en=NativeVoice(identifier:"en",name:"EN",language:"en-US");XCTAssertEqual(VoiceResolution(saved:"en",voices:[hk,cn,en]).voice,en);XCTAssertEqual(VoiceResolution(saved:"browser-uri",voices:[hk,cn,en]).voice,cn);XCTAssertTrue(VoiceResolution(saved:"browser-uri",voices:[cn]).savedVoiceUnavailable);XCTAssertEqual(VoiceResolution(saved:"",voices:[en,hk]).voice,hk);XCTAssertNil(VoiceResolution(saved:"",voices:[en]).voice)}
    func testUnavailableChineseVoiceKeepsSound(){let(o,a,b,_)=harness();b.available=[];XCTAssertEqual(run(o,event())?.speech.status,"unavailable");XCTAssertEqual(a.plans.count,1)}
    func testTextsAreBeijingIndependentOfSystemTimezone() throws {
        XCTAssertEqual(try OutputContent(kind: "main", boundaryMs: boundary, earlySeconds: 0).speech, "现在 18:30")
        XCTAssertEqual(try OutputContent(kind: "early", boundaryMs: boundary, earlySeconds: 30).speech, "距离报时30 秒")
    }
    func testSpeechFailureDoesNotBlockSoundOrNotification(){let(o,a,b,c)=harness();b.fail=true;let r=run(o,event());XCTAssertEqual(r?.sound.status,"ok");XCTAssertEqual(r?.speech.status,"error");XCTAssertEqual(r?.notification.status,"ok");XCTAssertEqual(a.plans.count,1);XCTAssertEqual(c.sends.count,1)}
    func testNotificationOffDoesNotReadOrSend(){let(o,_,_,c)=harness();c.delay=true;XCTAssertEqual(run(o,event(),OutputPreferences())?.notification.status,"off");XCTAssertNil(c.pending);XCTAssertEqual(c.requests,0)}
    func testAuthorizationStatesNeverAutoRequest(){for state in [NotificationAuthorization.notDetermined,.denied,.unavailable,.authorized,.provisional]{let(o,_,_,c)=harness();c.state=state;let r=run(o,event());XCTAssertEqual(c.requests,0);XCTAssertEqual(c.sends.count,[.authorized,.provisional].contains(state) ? 1:0);XCTAssertEqual(r?.sound.status,"ok");XCTAssertEqual(r?.speech.status,"ok")}}
    func testNotificationContentAndFailureIndependent(){let(o,_,b,c)=harness();c.fail=true;let r=run(o,event("early"));XCTAssertEqual(r?.notification.status,"error");XCTAssertEqual(r?.sound.status,"ok");XCTAssertEqual(r?.speech.status,"ok");XCTAssertEqual(c.sends[0].0,"即将报时");XCTAssertEqual(c.sends[0].1,"18:30，还有 30 秒");XCTAssertEqual(b.texts.count,1)}
    func testBothOptionalChannelsFailSoundStillWorks(){let(o,a,b,c)=harness();b.fail=true;c.fail=true;let r=run(o,event());XCTAssertEqual(r?.sound.status,"ok");XCTAssertEqual(r?.speech.status,"error");XCTAssertEqual(r?.notification.status,"error");XCTAssertEqual(a.plans.count,1)}
    func testSoundFailureStillSpeechAndNotification(){let(o,a,_,_)=harness();a.fail=true;let r=run(o,event());XCTAssertEqual(r?.sound.status,"error");XCTAssertEqual(r?.speech.status,"ok");XCTAssertEqual(r?.notification.status,"ok")}
    func testInvalidatedEventStartsNoChannels(){let(o,a,b,c)=harness();let r=run(o,event(),allowed:{false});XCTAssertEqual(r?.sound.status,"skipped");XCTAssertTrue(a.plans.isEmpty);XCTAssertTrue(b.texts.isEmpty);XCTAssertTrue(c.sends.isEmpty)}
    func testPauseDuringAuthorizationPreventsLateNotification(){let(o,_,_,c)=harness();c.delay=true;var result:OutputResult?;o.emit(event(),preferences:OutputPreferences(voiceEnabled:true,notifyEnabled:true),canOutput:{true}){result=$0};o.stop();c.pending?(.authorized);XCTAssertEqual(result?.notification.status,"skipped");XCTAssertTrue(c.sends.isEmpty)}
    func testCanOutputRevokedBetweenChannels(){let(o,a,b,c)=harness();var allowed=true;a.onPlay={allowed=false};let r=run(o,event(),allowed:{allowed});XCTAssertEqual(r?.speech.status,"skipped");XCTAssertEqual(r?.notification.status,"skipped");XCTAssertTrue(b.texts.isEmpty);XCTAssertTrue(c.sends.isEmpty)}
    func testPermissionOnlyExplicitAndPreferenceRetained(){let(o,_,_,c)=harness();let prefs=OutputPreferences(voiceEnabled:true,selectedVoiceURI:"browser-uri",notifyEnabled:true);_ = run(o,event(),prefs);XCTAssertEqual(c.requests,0);o.requestNotificationPermission(preferences:prefs){XCTAssertEqual($0.status,"granted")};XCTAssertEqual(c.requests,1);XCTAssertTrue(prefs.notifyEnabled)}
    func testPreferencesStrictProjectionDoesNotChangeScheduler()throws{let data=try JSONSerialization.data(withJSONObject:Oracle.rows(try Oracle.load(),"validation").first{$0["valid"]as? Bool==true}!["config"]!);let snapshot=try ChimeSnapshot.decode(data),prefs=try OutputPreferences.decode(data);XCTAssertEqual(snapshot,try ChimeSnapshot.decode(data));XCTAssertTrue(prefs.voiceEnabled);XCTAssertThrowsError(try OutputPreferences.decode(Data("{}".utf8)))}
}
