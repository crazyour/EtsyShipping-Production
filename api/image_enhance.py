"""Authenticated one-time GPT image restoration for PDF product images."""
import base64
from http.server import BaseHTTPRequestHandler
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from lib.gpt_image_enhance import enhance_image_with_gpt
from lib.pdf_orders import ImportErrorDetail
from lib.pdf_security import require_admin

MAX_IMAGE_BYTES = 3 * 1024 * 1024


def handle(raw, headers):
    try:
        actor = require_admin(headers)
        content_type = next((v for k, v in headers.items() if k.lower() == "content-type"), "")
        mime = content_type.split(";")[0].strip()
        if mime not in ("image/jpeg", "image/png"):
            raise ImportErrorDetail(415, "仅支持 JPEG / PNG 商品图片。")
        return 200, enhance_image_with_gpt(raw, mime, actor)
    except ImportErrorDetail as exc:
        return exc.status, {"error": str(exc)}
    except Exception:
        return 503, {"error": "图片增强暂不可用，请使用原图。"}


class handler(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_IMAGE_BYTES:
                status, body = 413, {"error": "商品图片不能超过 3 MB。"}
            else:
                status, body = handle(self.rfile.read(size), dict(self.headers))
        except (ValueError, OSError):
            status, body = 400, {"error": "上传请求无效。"}
        encoded = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def log_message(self, *_args):
        pass


if __name__ == "__main__":
    try:
        request = json.loads(sys.stdin.buffer.read(4_300_000))
        status, data = handle(base64.b64decode(request["data"], validate=True), request["headers"])
    except Exception:
        status, data = 400, {"error": "上传请求无效。"}
    print(json.dumps({"status": status, "data": data}, ensure_ascii=False))
