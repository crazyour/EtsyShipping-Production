import base64
import io
import json
import os
import unittest
from unittest.mock import patch

from PIL import Image, ImageDraw

from api.image_enhance import handle, MAX_IMAGE_BYTES
from lib.gpt_image_enhance import enhance_image_with_gpt


def sample(size=(75, 50), mode="RGB"):
    color = (20, 50, 180, 0) if mode == "RGBA" else (20, 50, 180)
    accent = (220, 100, 30, 255) if mode == "RGBA" else (220, 100, 30)
    image = Image.new(mode, size, color)
    ImageDraw.Draw(image).rectangle((15, 12, 55, 40), fill=accent)
    buffer = io.BytesIO(); image.save(buffer, format="PNG")
    return buffer.getvalue()


class ImageEnhanceTests(unittest.TestCase):
    def test_gpt_edit_request_preserves_aspect_and_reports_usage(self):
        output = io.BytesIO(); Image.new("RGB", (1536, 1024), (40, 80, 120)).save(output, format="PNG")
        response = {"data": [{"b64_json": base64.b64encode(output.getvalue()).decode()}],
                    "usage": {"input_tokens": 12, "output_tokens": 34, "total_tokens": 46}}
        seen = []

        def open_request(request, timeout):
            seen.append((request, timeout))
            return io.BytesIO(json.dumps(response).encode())

        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-key", "OPENAI_IMAGE_ENHANCE_MODEL": "gpt-image-2.6-sunburst",
                                    "OPENAI_IMAGE_ENHANCE_QUALITY": "medium"}), \
             patch("lib.gpt_image_enhance.urlopen", open_request):
            result = enhance_image_with_gpt(sample(), "image/png", "admin")
        payload = json.loads(seen[0][0].data)
        self.assertEqual(seen[0][0].full_url, "https://api.openai.com/v1/images/edits")
        self.assertEqual(payload["model"], "gpt-image-2.6-sunburst")
        self.assertEqual(payload["quality"], "medium")
        self.assertEqual(payload["size"], "1536x1024")
        self.assertEqual(payload["complexity"], "low")
        self.assertTrue(payload["images"][0]["image_url"].startswith("data:image/png;base64,"))
        self.assertEqual((result["width"], result["height"]), (1536, 1024))
        self.assertEqual(result["usage"]["totalTokens"], 46)

    def test_endpoint_requires_admin_and_calls_ai_once(self):
        result = {"enhanced": True, "method": "gpt-image-test-medium", "width": 1248, "height": 832,
                  "dataUrl": "data:image/png;base64," + base64.b64encode(sample()).decode()}
        with patch("api.image_enhance.enhance_image_with_gpt") as enhance:
            self.assertEqual(handle(sample(), {"content-type": "image/png"})[0], 403)
            enhance.assert_not_called()
        with patch("api.image_enhance.require_admin", return_value="admin"), \
             patch("api.image_enhance.enhance_image_with_gpt", return_value=result) as enhance:
            self.assertEqual(handle(sample(), {"content-type": "image/png"}), (200, result))
            enhance.assert_called_once()

    def test_endpoint_rejects_invalid_types_sizes_and_hides_ai_errors(self):
        with patch("api.image_enhance.require_admin", return_value="admin"), \
             patch("api.image_enhance.enhance_image_with_gpt", side_effect=RuntimeError("private API error")):
            status, body = handle(sample(), {"content-type": "image/png"})
            self.assertEqual(status, 503); self.assertNotIn("private API error", str(body))
            self.assertEqual(handle(sample(), {"content-type": "text/plain"})[0], 415)
        self.assertGreater(MAX_IMAGE_BYTES, len(sample()))


if __name__ == "__main__":
    unittest.main()
