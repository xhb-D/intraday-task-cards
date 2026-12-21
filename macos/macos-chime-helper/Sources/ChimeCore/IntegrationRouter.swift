import Foundation

public final class IntegrationRouter {
    public static let bodyLimit=16384
    private let runtime:IntegrationRuntime
    private let port:UInt16
    private let origins:Set<String>
    private let token=UUID().uuidString+UUID().uuidString
    public init(runtime:IntegrationRuntime,port:UInt16,devOrigin:String?=nil)throws {
        self.runtime=runtime;self.port=port
        if let devOrigin {
            guard let u=URLComponents(string:devOrigin),u.scheme=="http",u.host=="127.0.0.1",let p=u.port,(1024...65535).contains(p),u.user==nil,u.password==nil,u.path.isEmpty,u.query==nil,u.fragment==nil,devOrigin=="http://127.0.0.1:\(p)" else{throw IntegrationFailure("INVALID_DEV_ORIGIN","Exact http://127.0.0.1:port dev origin required")}
            origins=[Router.origin,devOrigin]
        }else{origins=[Router.origin]}
    }
    public func handle(_ request:Request)->Response {
        let origin=request.headers["origin"],allowed=origin.map{origins.contains($0)} ?? false
        func reply(_ code:Int,_ payload:[String:Any])->Response{var response=Response(code,payload);if allowed{response.headers["Access-Control-Allow-Origin"]=origin!;response.headers["Vary"]="Origin"};return response}
        func fail(_ http:Int,_ code:String,_ message:String)->Response{reply(http,["ok":false,"error":code,"message":message,"protocolVersion":2])}
        guard ["127.0.0.1:\(port)","localhost:\(port)"].contains(request.headers["host"] ?? "") else{return fail(403,"HOST_DENIED","Host denied")}
        guard origin==nil || allowed else{return fail(403,"ORIGIN_DENIED","Origin denied")}
        var methods=["/health":"GET","/status":"GET","/voices":"GET","/config/apply":"POST","/start":"POST","/pause":"POST","/preview":"POST"]
        if runtime.requiresPage {
            for path in ["/page/start","/page/poll","/page/play","/page/stop"] { methods[path] = "POST" }
        }
        guard let method=methods[request.route] else{return fail(404,"UNKNOWN_ROUTE","Unknown route")}
        if request.method=="OPTIONS" {
            guard allowed,request.headers["access-control-request-method"]==method else{return fail(403,"PREFLIGHT_DENIED","Method/origin denied")}
            let headers=(request.headers["access-control-request-headers"] ?? "").lowercased().split(separator:",").map{$0.trimmingCharacters(in:.whitespaces)}
            guard headers.allSatisfy({["content-type","x-chime-token"].contains($0)}) else{return fail(403,"PREFLIGHT_DENIED","Headers denied")}
            var r=reply(204,[:]);r.headers["Access-Control-Allow-Methods"]=method;r.headers["Access-Control-Allow-Headers"]="Content-Type, X-Chime-Token";if request.headers["access-control-request-private-network"]=="true"{r.headers["Access-Control-Allow-Private-Network"]="true"};return r
        }
        guard request.method==method else{return fail(405,"METHOD_DENIED","Method denied")}
        guard request.body.count<=Self.bodyLimit else{return fail(413,"BODY_LIMIT","Body too large")}
        if method=="GET" {
            guard request.body.isEmpty else{return fail(400,"INVALID_BODY","GET body unsupported")}
            if request.route=="/health"{var h=runtime.health;if allowed{h["sessionToken"]=token};return reply(200,h)}
            return reply(200,request.route=="/voices" ? runtime.nativeVoices:runtime.status)
        }
        guard allowed,request.headers["x-chime-token"]==token else{return fail(403,"TOKEN_REQUIRED","Exact Origin/session token required")}
        guard request.headers["content-type"]?.split(separator:";",maxSplits:1).first?.trimmingCharacters(in:.whitespaces).lowercased()=="application/json" else{return fail(415,"MEDIA_TYPE","JSON required")}
        guard let body=try? JSONSerialization.jsonObject(with:request.body)as? [String:Any] else{return fail(400,"MALFORMED_JSON","JSON object required")}
        do {
            if request.route=="/config/apply" {try runtime.apply(body)}
            else if request.route.hasPrefix("/page/") {
                let keys: Set<String> = request.route == "/page/play" ? ["protocolVersion","page","events"] : ["protocolVersion","page"]
                guard Set(body.keys) == keys, AppliedSnapshot.number(body["protocolVersion"],max:2) == 2,
                      let raw = body["page"] as? String, let page = UUID(uuidString: raw)
                else { throw IntegrationFailure("INVALID_PAGE","Invalid page command") }
                switch request.route {
                case "/page/start": try runtime.startPage(page)
                case "/page/poll": return reply(200, runtime.health.merging(["events":try runtime.pollPage(page)]){_,new in new})
                case "/page/play":
                    guard let ids = body["events"] as? [String], ids.count <= 10 else { throw IntegrationFailure("INVALID_PAGE","Invalid events") }
                    let events = ids.compactMap(UUID.init(uuidString:))
                    guard events.count == ids.count else { throw IntegrationFailure("INVALID_PAGE","Invalid events") }
                    try runtime.playPage(page, events: events)
                case "/page/stop": runtime.stopPage(page)
                default: break
                }
                return reply(200, request.route == "/page/start" ? runtime.status : runtime.health)
            }
            else {
                guard Set(body.keys)==["protocolVersion"],AppliedSnapshot.number(body["protocolVersion"],max:2)==2 else{throw IntegrationFailure("VERSION_MISMATCH","Protocol2 command required")}
                switch request.route {case "/start":try runtime.start();case "/pause":runtime.pause();case "/preview":try runtime.preview();default:break}
            }
            return reply(200,runtime.status)
        }catch let failure as IntegrationFailure{return fail(failure.code=="CONFIG_REQUIRED" || failure.code=="VERSION_MISMATCH" ? 409:failure.code=="PERSISTENCE_ERROR" ? 503:400,failure.code,failure.message)}
        catch{return fail(400,"INVALID_CONFIG",String(describing:error))}
    }
}
