"""Verify the same HttpOnly administrator session used by the Node API."""
import base64
import hashlib
import hmac
import json
import os
import re
import time
from urllib.parse import urlparse
from urllib.request import Request, urlopen
from lib.pdf_orders import ImportErrorDetail


def redis_command(command):
    url = os.environ.get("UPSTASH_REDIS_REST_URL", "")
    token = os.environ.get("UPSTASH_REDIS_REST_TOKEN", "")
    parsed = urlparse(url)
    if (parsed.scheme != "https" or not (parsed.hostname or "").endswith(".upstash.io")
            or parsed.username or parsed.password or parsed.query or parsed.fragment
            or parsed.path not in ("", "/") or parsed.port or not token):
        raise ImportErrorDetail(503, "管理员会话存储尚未配置。")
    try:
        req = Request(url, data=json.dumps(command).encode(),
                      headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
        with urlopen(req, timeout=6) as response:
            data = json.load(response)
        if "error" in data or "result" not in data:
            raise ValueError()
        return data["result"]
    except Exception:
        raise ImportErrorDetail(503, "管理员会话存储暂不可用，请稍后重试。")


def require_admin(headers):
    headers = {str(k).lower(): str(v) for k, v in headers.items()}
    if headers.get("x-admin-action") != "1" or headers.get("sec-fetch-site") == "cross-site":
        raise ImportErrorDetail(403, "不允许跨站提取请求。")
    expected = os.environ.get("SITE_PUBLIC_ORIGIN") or (
        ("https" if os.environ.get("VERCEL") else "http") + "://" + headers.get("host", ""))
    if headers.get("origin") and headers["origin"] != expected:
        raise ImportErrorDetail(403, "请求来源不匹配。")
    cookies = [p.strip().split("=", 1)[1] for p in headers.get("cookie", "").split(";")
               if p.strip().startswith("etsy_site_admin=")]
    password = os.environ.get("SITE_ADMIN_PASSWORD", "")
    actor = os.environ.get("SITE_ADMIN_USERNAME", "admin")
    if len(cookies) != 1 or not re.fullmatch(r"[a-f0-9]{64}", cookies[0]) or not password:
        raise ImportErrorDetail(403, "请先使用站点管理员账号登录，再上传 PDF。")
    try:
        secret = os.environ.get("SITE_SESSION_SECRET") or os.environ.get("ETSY_CONFIG_ENCRYPTION_KEY", "")
        key = base64.b64decode(secret, validate=True)
        if len(key) != 32:
            raise ValueError()
    except ValueError:
        raise ImportErrorDetail(503, "管理员会话密钥配置无效。")
    session_id = hashlib.sha256(cookies[0].encode()).hexdigest()
    raw = redis_command(["GET", "etsyshipping:admin:session:" + session_id])
    try:
        session = json.loads(raw)
        version = hmac.new(key, (actor + "\0" + password).encode(), hashlib.sha256).hexdigest()
        valid = (session["expires"] > time.time()*1000 and session["actor"] == actor
                 and hmac.compare_digest(session["version"], version))
    except (ValueError, TypeError, KeyError):
        valid = False
    if not valid:
        raise ImportErrorDetail(403, "管理员会话已失效，请重新登录；所选 PDF 尚未提交处理。")
    return actor
