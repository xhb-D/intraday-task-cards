#!/usr/bin/env python3
"""Explicit personal setup/control only. The LaunchAgent runs the native binary directly."""
import argparse,datetime,hashlib,json,os,pathlib,plistlib,secrets,shutil,subprocess,sys,tempfile,time,uuid
LABEL="com.xhbd.chime-helper.agent"
ROOT_LABEL="Chime Helper Personal Local CA"
LEAF_BASE="Chime Helper Personal Loopback "
MARKER="personal-chime-install-v1"
HOME=pathlib.Path.home()
BASE=HOME/"Library/Application Support/ChimeHelper"
KEYCHAIN=HOME/"Library/Keychains/login.keychain-db"
PLIST=HOME/"Library/LaunchAgents"/(LABEL+".plist")
REPO=pathlib.Path(__file__).resolve().parents[1]
ORIGIN="https://xhb-d.github.io"
class NeedsAuthorization(Exception): pass

def command(args,**kwargs):
    return subprocess.run([str(a) for a in args],check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,**kwargs)
def output(args): return command(args,text=True).stdout.strip()
def sha(path): return hashlib.sha256(pathlib.Path(path).read_bytes()).hexdigest()
def atomic(path,data,mode=0o600):
    path=pathlib.Path(path); safe(path.parent,directory=True)
    if path.is_symlink(): raise ValueError("Symlink commit refused")
    fd,temp=tempfile.mkstemp(prefix=".commit-",dir=path.parent)
    try:
        os.fchmod(fd,mode)
        with os.fdopen(fd,"wb") as f:f.write(data);f.flush();os.fsync(f.fileno())
        os.replace(temp,path)
        fd=os.open(path.parent,os.O_RDONLY);os.fsync(fd);os.close(fd)
    finally:
        if os.path.exists(temp):os.unlink(temp)
def jsonwrite(path,data):atomic(path,(json.dumps(data,indent=2)+"\n").encode())
def safe(path,directory=False):
    p=pathlib.Path(path)
    if p.is_symlink():raise ValueError("Symlink refused: "+str(p))
    stat=p.stat()
    if stat.st_uid!=os.getuid() or stat.st_mode & 0o077:raise ValueError("Private user-owned path required: "+str(p))
    if directory and not p.is_dir():raise ValueError("Directory required")
def prepare(base):
    base=pathlib.Path(base)
    if base.exists():
        safe(base,True)
        if (base/".personal-chime").read_text()!=MARKER:raise ValueError("Unmarked installation refused")
    else:
        if base.is_symlink():raise ValueError("Symlink root refused")
        base.mkdir(mode=0o700,parents=True);atomic(base/".personal-chime",MARKER.encode())
    for part in ["bin","config","tls","logs","rollback"]:
        p=base/part;p.mkdir(mode=0o700,exist_ok=True);safe(p,True)
    p=base/"tls/generations";p.mkdir(mode=0o700,exist_ok=True);safe(p,True)
def require(base=None):
    if base is None:base=BASE
    safe(base,True)
    if (base/".personal-chime").read_text()!=MARKER:raise ValueError("Unmarked installation refused")
def service_loaded():return subprocess.run(["/bin/launchctl","print",f"gui/{os.getuid()}/{LABEL}"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0
def ctl(action):return command(["/bin/launchctl",action,*([f"gui/{os.getuid()}",PLIST] if action=="bootstrap" else [f"gui/{os.getuid()}/{LABEL}"])])
def curl(route,body=None,token=None):
    args=["/usr/bin/curl","--noproxy","*","--silent","--show-error","--max-time","3","--fail","-H","Origin: "+ORIGIN]
    if body is not None:args += ["-H","Content-Type: application/json","-H","X-Chime-Token: "+token,"--data-binary",json.dumps(body)]
    return json.loads(output(args+["https://127.0.0.1:17839"+route]))
def paused():
    s=curl("/status")
    if s.get("runtimeState")!="PAUSED":raise ValueError("Helper must be PAUSED; use stop first")
    return s
def stop():
    token=curl("/health").get("sessionToken")
    if not token:raise ValueError("Session token missing")
    s=curl("/pause",{"protocolVersion":2},token)
    if s.get("runtimeState")!="PAUSED":raise ValueError("PAUSE not acknowledged")
def bootout():
    if service_loaded():ctl("bootout")
    for _ in range(60):
        if not service_loaded():break
        time.sleep(.1)
    else:raise ValueError("Service still loaded")
    # Do not replace a binary while any process still listens on its port.
    if subprocess.run(["/usr/sbin/lsof","-nP","-iTCP:17839","-sTCP:LISTEN"],stdout=subprocess.DEVNULL).returncode==0:raise ValueError("Loopback port still occupied")
def verify_plist():
    if PLIST.is_symlink():raise ValueError("Symlink plist refused")
    raw=plistlib.loads(PLIST.read_bytes())
    if raw.get("Label")!=LABEL or not raw.get("ProgramArguments") or raw.get("ProgramArguments",[])[0]!=str(BASE/"bin/chime-helper") or "Program" in raw or "BundleProgram" in raw:raise ValueError("Unrelated plist refused")
    return raw
def write_plist(staging=False):
    if PLIST.exists():verify_plist()
    else:PLIST.parent.mkdir(exist_ok=True)
    args=[str(BASE/"bin/chime-helper"),"--personal","--launchd-managed"]
    if staging:args += ["--dev-origin","http://127.0.0.1:17841"]
    p={"Label":LABEL,"ProgramArguments":args,"RunAtLoad":True,"KeepAlive":{"SuccessfulExit":False},"ThrottleInterval":30,"ExitTimeOut":10,"LimitLoadToSessionType":"Aqua","ProcessType":"Interactive","StandardOutPath":"/dev/null","StandardErrorPath":"/dev/null"}
    # Runtime goes to native bounded logs only; no unbounded launchd console files.
    # LaunchAgent directory is Apple's shared user path, not our private subtree.
    if PLIST.is_symlink():raise ValueError("Symlink plist refused")
    fd,temp=tempfile.mkstemp(prefix=".chime-",dir=PLIST.parent)
    try:
        os.fchmod(fd,0o600)
        with os.fdopen(fd,"wb")as f:plistlib.dump(p,f);f.flush();os.fsync(f.fileno())
        os.replace(temp,PLIST)
    finally:
        if os.path.exists(temp):os.unlink(temp)
def require_page_bound(runtime):
    if runtime.get("capabilities",{}).get("pageBoundPlayback") is not True:
        raise ValueError("This Mac has an older helper. Pause it and run install-on-this-mac.sh --update.")

def ready():
    time.sleep(.4)
    try:
        s=paused()
        if s.get("protocolVersion")!=2 or s.get("installationKind")!="personal-local" or s.get("snapshotState")!="VALID" or s.get("outputCount")!=0 or s.get("nextEvents")!=[]:raise ValueError("Installed startup policy invalid")
        return s
    except subprocess.CalledProcessError:
        raise NeedsAuthorization("HTTPS not ready. If macOS shows Personal Loopback private-key access, choose Always Allow in the system window, then run install --resume. No retries or ACL bypass performed; service remains PAUSED.")
def cert_info(path):
    text=output(["/usr/bin/openssl","x509","-in",path,"-noout","-subject","-issuer","-serial","-dates","-fingerprint","-sha256"])
    fields={}
    for line in text.splitlines():
        if "=" in line:
            key,val=line.split("=",1);fields[key.strip()]=val.strip()
    def ms(value):return datetime.datetime.strptime(value,"%b %d %H:%M:%S %Y %Z").replace(tzinfo=datetime.timezone.utc).timestamp()*1000
    return {"fingerprint":fields["SHA256 Fingerprint"].replace(":",""),"notAfter":ms(fields["notAfter"]),"notBefore":ms(fields["notBefore"]),"publicText":text}
def openssl(*args):command(["/usr/bin/openssl",*args])
def prepare_root(base=BASE):
    tls=base/"tls";root=tls/"root.crt"
    if root.exists():
        safe(root);safe(tls/"root-key.pem");return cert_info(root)
    if any((tls/n).exists() for n in ["root-key.pem","root.der"]):raise ValueError("Incomplete root creation retained; explicit recovery required")
    conf=tls/"root.cnf";atomic(conf,("[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ca\n[dn]\nCN="+ROOT_LABEL+"\n[ca]\nbasicConstraints=critical,CA:true,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n").encode())
    openssl("req","-new","-x509","-newkey","rsa:2048","-nodes","-days","1825","-sha256","-config",conf,"-keyout",tls/"root-key.pem","-out",root)
    openssl("x509","-in",root,"-outform","DER","-out",tls/"root.der")
    for p in [root,tls/"root.der",tls/"root-key.pem"]:os.chmod(p,0o600)
    return cert_info(root)
def leaf_generation(base=BASE):
    tls=base/"tls";root=cert_info(tls/"root.crt");now=time.time()*1000
    if root["notAfter"]<=now+366*86400000:raise ValueError("TLS_ROOT_REPLACEMENT_REQUIRED: root cannot cover another 365-day leaf; never auto trust a new root")
    generation=uuid.uuid4().hex;d=tls/"generations"/generation;d.mkdir(mode=0o700);label=LEAF_BASE+generation
    atomic(d/"leaf.cnf",("[req]\nprompt=no\ndistinguished_name=dn\n[dn]\nCN="+label+"\n").encode())
    atomic(d/"leaf.ext",b"basicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1,DNS:localhost\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n")
    openssl("req","-new","-newkey","rsa:2048","-nodes","-sha256","-config",d/"leaf.cnf","-keyout",d/"leaf-key.pem","-out",d/"leaf.csr")
    openssl("x509","-req","-in",d/"leaf.csr","-CA",tls/"root.crt","-CAkey",tls/"root-key.pem","-set_serial","0x"+secrets.token_hex(16),"-days","365","-sha256","-extfile",d/"leaf.ext","-out",d/"leaf.crt")
    openssl("verify","-CAfile",tls/"root.crt",d/"leaf.crt")
    detail=output(["/usr/bin/openssl","x509","-in",d/"leaf.crt","-text","-noout"])
    if "IP Address:127.0.0.1" not in detail or "DNS:localhost" not in detail:raise ValueError("SAN validation failed")
    atomic(d/"p12-password.txt",(secrets.token_urlsafe(32)+"\n").encode())
    openssl("pkcs12","-export","-inkey",d/"leaf-key.pem","-in",d/"leaf.crt","-name",label,"-passout","file:"+str(d/"p12-password.txt"),"-out",d/"leaf.p12")
    openssl("x509","-in",d/"leaf.crt","-outform","DER","-out",d/"leaf.der")
    for p in d.iterdir():os.chmod(p,0o600)
    leaf=cert_info(d/"leaf.crt")
    metadata={"schema":1,"rootLabel":ROOT_LABEL,"leafLabel":label,"rootFingerprint":root["fingerprint"],"leafFingerprint":leaf["fingerprint"],"rootNotAfter":root["notAfter"],"leafNotAfter":leaf["notAfter"],"leafDER":"generations/"+generation+"/leaf.der","generation":generation}
    jsonwrite(d/"public-metadata.json",metadata)
    return metadata
def setup_tls():
    tls=BASE/"tls";prepare_root()
    if (tls/"active.json").exists():
        output([BASE/"bin/chime-helper","--personal-tool","check",BASE]);return
    # user SSL trust only; no -d/admin, no allowed-error or key partition manipulation.
    command(["/usr/bin/security","add-trusted-cert","-r","trustRoot","-p","ssl","-k",KEYCHAIN,tls/"root.crt"])
    if (tls/"active.json").exists():
        output([BASE/"bin/chime-helper","--personal-tool","check",BASE]);return
    pending=tls/"pending.json"
    m=json.loads(pending.read_text()) if pending.exists() else leaf_generation()
    if not pending.exists():jsonwrite(pending,m)
    cert=output(["/usr/bin/security","find-certificate","-a","-c",m["leafLabel"],"-Z",KEYCHAIN]) if subprocess.run(["/usr/bin/security","find-certificate","-c",m["leafLabel"],KEYCHAIN],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0 else ""
    if not cert:output([BASE/"bin/chime-helper","--personal-tool","import",tls/"generations"/m["generation"],m["leafLabel"]])
    jsonwrite(tls/"active.json",m);output([BASE/"bin/chime-helper","--personal-tool","check",BASE]);pending.unlink()
def build_binary():
    build=["/usr/bin/swift","build","--build-system","native","-c","release","--package-path",REPO/"macos-chime-helper"]
    command(build+["--product","chime-helper"])
    bindir=output(build+["--show-bin-path"])
    source=pathlib.Path(bindir)/"chime-helper"
    return source

def candidate_binary(args):
    source=pathlib.Path(args.binary) if args.binary else build_binary()
    if source.is_symlink() or not source.is_file() or not os.access(source,os.X_OK) or source.stat().st_uid!=os.getuid() or source.stat().st_mode & 0o022:
        raise ValueError("Candidate must be a user-owned and executable regular file")
    return source

def copy_binary(source,base=BASE):
    safe(base/"bin",True);dest=base/"bin/chime-helper"
    if dest.is_symlink():raise ValueError("Binary symlink refused")
    if dest.exists() and sha(dest)==sha(source):return
    atomic(dest,pathlib.Path(source).read_bytes(),0o700)
    if sha(dest)!=sha(source):raise ValueError("Binary copy hash mismatch")
def installed_commands():
    controller=BASE/"bin/personal-chime-control.py"
    if pathlib.Path(__file__).resolve()!=controller.resolve():atomic(controller,pathlib.Path(__file__).read_bytes(),0o700)
    for action,name in [("install","install-personal-chime-helper.sh"),("status","status-personal-chime-helper.sh"),("stop","stop-personal-chime-helper.sh"),("update","update-personal-chime-helper.sh"),("renew","renew-personal-chime-tls.sh"),("uninstall","uninstall-personal-chime-helper.sh")]:
        text='#!/bin/bash\nset -euo pipefail\nexec /usr/bin/python3 "$(cd "$(dirname "$0")" && pwd)/personal-chime-control.py" '+action+' "$@"\n'
        atomic(BASE/"bin"/name,text.encode(),0o700)
def manifest():
    m=json.loads((BASE/"tls/active.json").read_text());old={}
    if (BASE/"install-manifest.json").exists():old=json.loads((BASE/"install-manifest.json").read_text())
    version = curl("/status")["helperVersion"] if service_loaded() else old.get("helperVersion","0.3.0-phase3c-dev")
    page_bound_suffix = "-page-bound"
    personal_version = "0.4.1-personal"
    if version.endswith(page_bound_suffix):
        personal_version = version.removesuffix(page_bound_suffix) + "-personal"
    row={"kind":MARKER,"helperVersion":version,"personalVersion":personal_version,"protocolVersion":2,"binarySHA256":sha(BASE/"bin/chime-helper"),"installedPath":str(BASE/"bin/chime-helper"),"launchagentLabel":LABEL,"tlsLeafFingerprint":m["leafFingerprint"],"tlsLeafLabel":m["leafLabel"],"tlsLeafExpiry":m["leafNotAfter"],"tlsRootFingerprint":m["rootFingerprint"],"installDate":old.get("installDate",datetime.datetime.now(datetime.timezone.utc).isoformat()),"snapshotSchema":1,"nativeNotification":"intentionally-disabled"}
    jsonwrite(BASE/"install-manifest.json",row)

def install(args):
    if service_loaded():
        require();verify_plist()
        try:
            runtime=ready() if args.resume else curl("/status")
        except subprocess.CalledProcessError:
            raise NeedsAuthorization("Confirm the chime-helper key access prompt and run install-on-this-mac.sh --resume.")
        require_page_bound(runtime)
        installed_commands();manifest();print("PERSONAL_INSTALL PASS already installed")
        return
    if PLIST.exists():verify_plist()
    if subprocess.run(["/bin/launchctl","print",f"gui/{os.getuid()}/com.xhbd.chime-helper.phase3d.dev"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0:raise ValueError("POC/dev service conflict")
    if subprocess.run(["/usr/sbin/lsof","-nP","-iTCP:17839","-sTCP:LISTEN"],stdout=subprocess.DEVNULL).returncode==0:raise ValueError("Loopback port occupied")
    prepare(BASE)
    if not args.resume:copy_binary(candidate_binary(args),BASE)
    elif not (BASE/"bin/chime-helper").exists():raise ValueError("Resume requires installed candidate binary")
    setup_tls()
    snapshot=BASE/"applied-snapshot.json"
    if snapshot.exists():output([BASE/"bin/chime-helper","--personal-tool","snapshot-check",snapshot])
    else:
        if not args.snapshot:raise ValueError("First install requires --snapshot <validated source>; copy only")
        output([BASE/"bin/chime-helper","--personal-tool","snapshot-copy",args.snapshot,snapshot])
    write_plist(args.staging);ctl("bootstrap");require_page_bound(ready());installed_commands();manifest();print("PERSONAL_INSTALL PASS trusted TLS protocol2 PAUSED stable binary; no automatic START")

def status(args):
    require();m=json.loads((BASE/"tls/active.json").read_text())
    state="TLS_ROOT_REPLACEMENT_REQUIRED" if m["rootNotAfter"]<=time.time()*1000+30*86400000 else "TLS_RENEWAL_REQUIRED" if m["leafNotAfter"]<=time.time()*1000+30*86400000 else "TLS_VALID"
    public={"installedPath":str(BASE/"bin/chime-helper"),"launchagentLabel":LABEL,"loaded":service_loaded(),"binarySHA256":sha(BASE/"bin/chime-helper") if (BASE/"bin/chime-helper").exists() else None,"tls":{**m,"state":state}}
    if public["loaded"]:
        s=curl("/status");public["runtime"]={k:s.get(k) for k in ["helperVersion","protocolVersion","capabilities","runtimeState","snapshotState","appliedConfigHash","outputCount","lifecycleState","nextEvents","tls"]}
    print(json.dumps(public,indent=2))
def stopped_replace(source,base=BASE):
    require(base);dest=base/"bin/chime-helper";backup=base/"rollback"/("chime-helper-"+sha(dest))
    if not backup.exists():atomic(backup,dest.read_bytes(),0o700)
    copy_binary(source,base);return backup

def update(args):
    require();verify_plist()
    source=candidate_binary(args)
    preview_origin=BASE/"config/preview-origin.txt"
    if preview_origin.exists() or preview_origin.is_symlink():safe(preview_origin)
    previous_origin=preview_origin.read_bytes() if preview_origin.exists() else None
    if service_loaded():paused();bootout()
    backup=stopped_replace(source)
    try:
        if args.staging:atomic(preview_origin,b"http://127.0.0.1:17841\n")
        ctl("bootstrap");require_page_bound(ready())
        installed_commands();manifest()
    except NeedsAuthorization:
        jsonwrite(BASE/"config/update-pending.json",{"oldBinary":str(backup),"oldSHA256":sha(backup),"newSHA256":sha(BASE/"bin/chime-helper")});raise
    except Exception:
        bootout();copy_binary(backup)
        if previous_origin is None:preview_origin.unlink(missing_ok=True)
        else:atomic(preview_origin,previous_origin)
        ctl("bootstrap");raise
    print("PERSONAL_UPDATE PASS new process PAUSED; rollback binary retained")
def resume_update(args):
    require();p=BASE/"config/update-pending.json"
    if p.exists():
        pending=json.loads(p.read_text())
        if sha(BASE/"bin/chime-helper")!=pending["newSHA256"]:raise ValueError("Pending update hash mismatch; do not confirm another binary")
    require_page_bound(ready());installed_commands();manifest()
    if p.exists():p.unlink()
    print("PERSONAL_UPDATE RESUMED PASS PAUSED")

def renewal(args):
    require();tls=BASE/"tls";old=json.loads((tls/"active.json").read_text())
    if args.resume:
        pending=json.loads((tls/"renewal-pending.json").read_text())
        if old!=pending["candidate"]:raise ValueError("Pending renewal active metadata mismatch")
        output([BASE/"bin/chime-helper","--personal-tool","check",BASE]);ready();manifest();(tls/"renewal-pending.json").unlink();print("PERSONAL_TLS_RENEWAL PASS trusted active identity; old identity retained");return
    if not args.force and old["leafNotAfter"]>time.time()*1000+30*86400000:print("TLS_VALID: renewal not due; use --force only for explicit test");return
    if (tls/"renewal-pending.json").exists():raise ValueError("Pending renewal exists: use --resume or renew-rollback")
    if service_loaded():paused()
    m=leaf_generation()
    output([BASE/"bin/chime-helper","--personal-tool","import",tls/"generations"/m["generation"],m["leafLabel"]])
    # Metadata switch is atomic; old cert/key remains for bounded rollback.
    oldbytes=(tls/"active.json").read_bytes();jsonwrite(tls/"renewal-pending.json",{"previous":old,"candidate":m})
    if service_loaded():paused();bootout()
    try:
        jsonwrite(tls/"active.json",m);output([BASE/"bin/chime-helper","--personal-tool","check",BASE]);ctl("bootstrap");ready();manifest();(tls/"renewal-pending.json").unlink()
    except NeedsAuthorization:raise
    except Exception:
        if service_loaded():bootout()
        atomic(tls/"active.json",oldbytes);ctl("bootstrap");raise
    print("PERSONAL_TLS_RENEWAL PASS new identity trusted, new process PAUSED; old identity retained")
def renewal_rollback(args):
    require();tls=BASE/"tls";p=json.loads((tls/"renewal-pending.json").read_text())
    if service_loaded():stop();bootout()
    jsonwrite(tls/"active.json",p["previous"]);output([BASE/"bin/chime-helper","--personal-tool","check",BASE]);ctl("bootstrap");ready();manifest();(tls/"renewal-pending.json").unlink();print("PERSONAL_TLS_RENEWAL_ROLLBACK PASS previous identity retained")

def remove_local(base,keep_config):
    require(base)
    for part in ["bin","logs","rollback"]:
        p=base/part
        if p.exists():safe(p,True);shutil.rmtree(p)
    p=base/"install-manifest.json"
    if p.exists():p.unlink()
    if not keep_config:
        for part in ["config","tls"]:
            p=base/part
            if p.exists():safe(p,True);shutil.rmtree(p)
        for name in ["applied-snapshot.json",".personal-chime"]:
            p=base/name
            if p.is_symlink():raise ValueError("Symlink state cleanup refused")
            if p.exists():p.unlink()
        # Refuse unknown files, never delete unrelated content.
        base.rmdir()
def uninstall(args):
    require()
    if args.full_cleanup and set(p.name for p in BASE.iterdir())-{"bin","config","tls","logs","rollback","applied-snapshot.json","install-manifest.json",".personal-chime"}:raise ValueError("Unknown root files: full cleanup refused before Keychain/file deletion")
    if service_loaded():
        verify_plist()
        if not args.offline_stop:stop()
        bootout()
    if PLIST.exists():verify_plist();PLIST.unlink()
    if args.full_cleanup:
        tls=BASE/"tls"
        for generation in (tls/"generations").iterdir():
            cert=generation/"leaf.crt"
            if cert.exists():
                info=cert_info(cert);m=json.loads((generation/"public-metadata.json").read_text())
                if m["generation"]!=generation.name or m["leafFingerprint"]!=info["fingerprint"] or (LEAF_BASE+generation.name) not in info["publicText"]:raise ValueError("Unrelated certificate cleanup refused")
                result=subprocess.run(["/usr/bin/security","delete-identity","-Z",info["fingerprint"],str(KEYCHAIN)],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
                if result.returncode not in (0,44):raise ValueError("Exact leaf removal failed; files retained")
                output([BASE/"bin/chime-helper","--personal-tool","delete-key",m["leafLabel"]])
        root=cert_info(tls/"root.crt")
        if ROOT_LABEL not in root["publicText"]:raise ValueError("Unrelated root cleanup refused")
        command(["/usr/bin/security","delete-certificate","-t","-Z",root["fingerprint"],KEYCHAIN])
    remove_local(BASE,not args.full_cleanup);print("PERSONAL_UNINSTALL PASS; "+("configuration/TLS retained" if not args.full_cleanup else "exact personal configuration/TLS removed"))
def finalize(args):
    require();verify_plist();paused();bootout();write_plist(False);ctl("bootstrap");ready();installed_commands();manifest();print("PERSONAL_FINALIZE PASS only production Origin remains; PAUSED")
def main():
    if os.getuid()==0:raise ValueError("Personal user scope only; root refused")
    os.umask(0o077)
    global REPO
    ap=argparse.ArgumentParser();ap.add_argument("action",choices=["install","status","stop","uninstall","update","resume-update","renew","renew-rollback","finalize"]);ap.add_argument("--source");ap.add_argument("--binary");ap.add_argument("--offline-stop",action="store_true");ap.add_argument("--snapshot");ap.add_argument("--staging",action="store_true");ap.add_argument("--resume",action="store_true");ap.add_argument("--force",action="store_true");ap.add_argument("--full-cleanup",action="store_true");args=ap.parse_args()
    if args.source:
        REPO=pathlib.Path(args.source).resolve()
        if not (REPO/"macos-chime-helper/Package.swift").is_file():raise ValueError("Authorized source checkout required")
    actions={"install":install,"status":status,"stop":lambda a:stop(),"uninstall":uninstall,"update":update,"resume-update":resume_update,"renew":renewal,"renew-rollback":renewal_rollback,"finalize":finalize}
    actions[args.action](args)
if __name__=="__main__":
    try:main()
    except NeedsAuthorization as e:print("AUTHORIZATION_REQUIRED: "+str(e),file=sys.stderr);sys.exit(75)
    except subprocess.CalledProcessError as e:print("PERSONAL_COMMAND_FAILED: "+str(e.cmd[0])+" exit="+str(e.returncode)+" (no secret args/output printed)",file=sys.stderr);sys.exit(1)
    except Exception as e:print("PERSONAL_FAILED: "+str(e),file=sys.stderr);sys.exit(1)
