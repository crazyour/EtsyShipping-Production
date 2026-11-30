"""Vercel Python Function. The local Node server invokes the same handler via stdin."""
import base64
from http.server import BaseHTTPRequestHandler
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from lib.pdf_orders import ImportErrorDetail, MAX_PDF_BYTES, process_pdf
from lib.pdf_security import require_admin


def handle(raw, headers):
    try:
        require_admin(headers)
        if not os.environ.get("OPENAI_API_KEY", "").strip():
            raise ImportErrorDetail(503, "尚未配置 GPT API，请管理员设置 OPENAI_API_KEY 后重新部署。")
        content_type = next((v for k, v in headers.items() if k.lower() == "content-type"), "")
        if content_type.split(";")[0] != "application/pdf":
            raise ImportErrorDetail(415, "请上传 PDF 文件。")
        return 200, process_pdf(raw)
    except ImportErrorDetail as exc:
        return exc.status, {"error": str(exc)}
    except Exception:
        return 500, {"error": "PDF 处理失败，未保存订单。请稍后重试。"}


class handler(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_PDF_BYTES:
                status, body = 413, {"error": "请选择不超过 3 MB 的 PDF 文件。"}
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
        pass  # Document text, names and credentials must never go into request logs.


if __name__ == "__main__":
    try:
        request = json.loads(sys.stdin.buffer.read(4_300_000))
        status, data = handle(base64.b64decode(request["data"], validate=True), request["headers"])
    except Exception:
        status, data = 400, {"error": "上传请求无效。"}
    print(json.dumps({"status": status, "data": data}, ensure_ascii=False))
