"""Serve only the dashboard's built static assets on the Mac loopback interface."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
import webbrowser

ROOT = Path(__file__).resolve().parents[1]
PORT_FILE = ROOT / ".preview-port"
ROUTES = {"/", "/index.html", "/dist/app.bundle.js", "/appearance-bootstrap.js"}
ROUTES.update("/" + path.name for path in ROOT.glob("*.css"))

class Assets(SimpleHTTPRequestHandler):
    def send_head(self):
        if urlsplit(self.path).path not in ROUTES:
            self.send_error(404)
            return None
        return super().send_head()

if __name__ == "__main__":
    from functools import partial
    import errno
    ports = [int(PORT_FILE.read_text())] if PORT_FILE.exists() else range(8765, 8786)
    for port in ports:
        try:
            server = ThreadingHTTPServer(("127.0.0.1", port), partial(Assets, directory=ROOT))
            break
        except OSError as error:
            if error.errno != errno.EADDRINUSE or PORT_FILE.exists():
                raise
    else:
        raise SystemExit("未找到空闲预览端口。")
    PORT_FILE.write_text(str(port))
    url = f"http://127.0.0.1:{port}/#/home"
    print(f"{url}\n停止服务请在此窗口按 Control-C。", flush=True)
    webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
