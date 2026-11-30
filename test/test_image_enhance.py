import base64
import io
import os
from concurrent.futures import ThreadPoolExecutor
import unittest
from unittest.mock import patch

from PIL import Image, ImageDraw
from api.image_enhance import handle
from lib.image_enhance import enhance_image, MAX_IMAGE_BYTES
from lib.pdf_orders import ImportErrorDetail


def sample(size=(75, 50), mode="RGB"):
    image = Image.new(mode, size, (20, 50, 180, 0) if mode == "RGBA" else (20, 50, 180))
    ImageDraw.Draw(image).rectangle((15, 12, 55, 40), fill=(220, 100, 30, 255) if mode == "RGBA" else (220, 100, 30))
    buffer = io.BytesIO(); image.save(buffer, format="PNG")
    return buffer.getvalue()


class ImageEnhanceTests(unittest.TestCase):
    def test_real_cpu_model_preserves_aspect_color_and_original_without_network(self):
        raw = sample(); before = bytes(raw)
        with patch("urllib.request.urlopen", side_effect=AssertionError("No external image API")):
            result = enhance_image(raw)
        output = Image.open(io.BytesIO(base64.b64decode(result["dataUrl"].split(",")[1])))
        self.assertEqual(output.size, (300, 200))
        self.assertEqual(result["method"], "fsrcnn-x4-v1")
        r, g, b = output.getpixel((140, 100))
        self.assertGreater(r, g); self.assertGreater(g, b)
        self.assertEqual(raw, before)

    def test_transparency_survives_and_shared_model_is_thread_safe(self):
        raw = sample(mode="RGBA")
        with ThreadPoolExecutor(max_workers=3) as pool:
            results = list(pool.map(enhance_image, [raw] * 3))
        self.assertTrue(all(result == results[0] for result in results))
        output = Image.open(io.BytesIO(base64.b64decode(results[0]["dataUrl"].split(",")[1])))
        self.assertEqual(output.mode, "RGBA")
        self.assertEqual(output.getpixel((0, 0))[3], 0)
        self.assertEqual(output.getpixel((140, 100))[3], 255)

    def test_large_and_tiny_images_keep_original_bytes_without_model_work(self):
        for size in [(900, 600), (300, 200), (1, 1)]:
            raw = sample(size)
            with patch("lib.image_enhance._upscale") as upscale:
                result = enhance_image(raw)
                upscale.assert_not_called()
            self.assertFalse(result["enhanced"])
            self.assertEqual(base64.b64decode(result["dataUrl"].split(",")[1]), raw)

    def test_invalid_oversized_and_unsupported_files_do_not_run_model(self):
        gif = io.BytesIO(); Image.new("RGB", (75, 50)).save(gif, format="GIF")
        for raw in [b"", b"not an image", b"x" * (MAX_IMAGE_BYTES + 1), gif.getvalue(), sample((3500, 3500))]:
            with patch("lib.image_enhance._upscale") as upscale:
                with self.assertRaises(ImportErrorDetail): enhance_image(raw)
                upscale.assert_not_called()

    def test_endpoint_requires_admin_and_never_needs_an_openai_key(self):
        with patch("api.image_enhance.enhance_image") as enhance:
            self.assertEqual(handle(sample(), {"content-type": "image/png"})[0], 403)
            enhance.assert_not_called()
        with patch("api.image_enhance.require_admin", return_value="admin"), patch.dict(os.environ, {"OPENAI_API_KEY": ""}):
            status, body = handle(sample(), {"content-type": "image/png"})
            self.assertEqual(status, 200); self.assertTrue(body["enhanced"])
            self.assertEqual(handle(sample(), {"content-type": "text/plain"})[0], 415)
            with patch("api.image_enhance.enhance_image", side_effect=RuntimeError("private details")):
                status, body = handle(sample(), {"content-type": "image/png"})
                self.assertEqual(status, 503); self.assertNotIn("private details", str(body))


if __name__ == "__main__":
    unittest.main()
