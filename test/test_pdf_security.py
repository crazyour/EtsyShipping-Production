import base64
import hashlib
import hmac
import json
import os
import time
import unittest
from unittest.mock import patch
from lib.pdf_security import require_admin
from lib.pdf_orders import ImportErrorDetail
from api.pdf_extract import handle


class SecurityTests(unittest.TestCase):
    def test_matches_node_session_and_rejects_bad_origin_or_expired_session(self):
        env = {"SITE_ADMIN_USERNAME": "admin", "SITE_ADMIN_PASSWORD": "test-password", "VERCEL": "1",
               "SITE_SESSION_SECRET": base64.b64encode(bytes([7])*32).decode(), "SITE_PUBLIC_ORIGIN": "https://test.example"}
        version = hmac.new(bytes([7])*32, b"admin\0test-password", hashlib.sha256).hexdigest()
        session = {"actor": "admin", "version": version, "expires": time.time()*1000+900000}
        headers = {"host": "test.example", "origin": "https://test.example", "x-admin-action": "1", "cookie": "etsy_site_admin=" + "a"*64}
        with patch.dict(os.environ, env), patch("lib.pdf_security.redis_command", side_effect=lambda _command: json.dumps(session)):
            self.assertEqual(require_admin(headers), "admin")
            for changes in [{"origin": "https://evil.example"}, {"cookie": ""}, {"x-admin-action": ""}, {"sec-fetch-site": "cross-site"}]:
                with self.assertRaises(ImportErrorDetail): require_admin({**headers, **changes})
            session["expires"] = 1
            with self.assertRaises(ImportErrorDetail): require_admin(headers)

    def test_unauthenticated_upload_never_parses_or_calls_model(self):
        with patch("api.pdf_extract.process_pdf") as process:
            status, _ = handle(b"%PDF-test", {"content-type": "application/pdf"})
            self.assertEqual(status, 403); process.assert_not_called()

    def test_missing_key_is_explicit_without_fake_results(self):
        with patch("api.pdf_extract.require_admin", return_value="admin"), patch.dict(os.environ, {"OPENAI_API_KEY": ""}), patch("api.pdf_extract.process_pdf") as process:
            status, data = handle(b"%PDF-test", {"content-type": "application/pdf"})
            self.assertEqual(status, 503); self.assertIn("OPENAI_API_KEY", data["error"]); process.assert_not_called()
