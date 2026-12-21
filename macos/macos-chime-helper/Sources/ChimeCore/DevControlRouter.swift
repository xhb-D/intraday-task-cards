import Foundation
import CoreFoundation

// Phase3B acceptance shim for the existing isolated POC controls, never the default HTTPS router.
// A minute-exact test period updates only slot-1 through the existing native validator.
public final class DevControlRouter {
    private let port:UInt16
    private let token=UUID().uuidString+UUID().uuidString
    private let status:()->[String:Any]
    private let configure:(Int)throws->Void
    private let start:()throws->Void
    private let pause:()->Void
    public init(port:UInt16,status:@escaping()->[String:Any],configure:@escaping(Int)throws->Void,start:@escaping()throws->Void,pause:@escaping()->Void){self.port=port;self.status=status;self.configure=configure;self.start=start;self.pause=pause}
    public func handle(_ request:Request)->Response{
        let origin=request.headers["origin"],allowed=origin==Router.origin
        func reply(_ code:Int,_ payload:[String:Any])->Response{var r=Response(code,payload);if allowed{r.headers["Access-Control-Allow-Origin"]=Router.origin;r.headers["Vary"]="Origin"};return r}
        func fail(_ message:String)->Response{reply(403,["ok":false,"error":message])}
        guard ["127.0.0.1:\(port)","localhost:\(port)"].contains(request.headers["host"] ?? "") else{return fail("Host denied")}
        guard origin==nil || allowed else{return fail("Origin denied")}
        let methods=["/health":"GET","/status":"GET","/config":"POST","/start":"POST","/pause":"POST"]
        guard let method=methods[request.route] else{return reply(404,["ok":false,"error":"Unknown dev route"])}
        if request.method=="OPTIONS"{
            guard allowed,request.headers["access-control-request-method"]==method else{return fail("preflight denied")}
            let names=(request.headers["access-control-request-headers"] ?? "").lowercased().split(separator:",").map{$0.trimmingCharacters(in:.whitespaces)}
            guard names.allSatisfy({["content-type","x-chime-token"].contains($0)}) else{return fail("preflight headers denied")}
            var r=reply(204,[:]);r.headers["Access-Control-Allow-Methods"]=method;r.headers["Access-Control-Allow-Headers"]="Content-Type, X-Chime-Token";return r
        }
        guard request.method==method else{return reply(405,["ok":false,"error":"method denied"])}
        if method=="GET"{
            guard request.body.isEmpty else{return reply(400,["ok":false,"error":"GET body unsupported"])}
            var payload=status();payload["ok"]=true;if allowed && request.route=="/health"{payload["sessionToken"]=token};return reply(200,payload)
        }
        guard allowed,request.headers["x-chime-token"]==token else{return fail("Origin/token required")}
        let media=request.headers["content-type"]?.split(separator:";",maxSplits:1).first?.trimmingCharacters(in:.whitespaces).lowercased()
        guard media=="application/json" else{return reply(415,["ok":false,"error":"JSON required"])}
        guard let raw=try? JSONSerialization.jsonObject(with:request.body),let body=raw as? [String:Any] else{return reply(400,["ok":false,"error":"JSON object required"])}
        do{
            switch request.route{
            case "/config":
                guard body.count==1,let n=body["periodSeconds"]as? NSNumber,CFGetTypeID(n) != CFBooleanGetTypeID(),n.doubleValue.isFinite,n.doubleValue.rounded()==n.doubleValue,(60...86400).contains(n.doubleValue),n.intValue%60==0 else{throw POCError("Phase3B dev periodSeconds must be whole minutes 60...86400")}
                try configure(n.intValue)
            case "/start":guard body.isEmpty else{throw POCError("Empty body required")};try start()
            case "/pause":guard body.isEmpty else{throw POCError("Empty body required")};pause()
            default:throw POCError("Unknown dev action")
            }
            var payload=status();payload["ok"]=true;return reply(200,payload)
        }catch{return reply(400,["ok":false,"error":String(describing:error)])}
    }
}
