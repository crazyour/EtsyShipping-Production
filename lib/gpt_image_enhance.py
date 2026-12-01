"""Faithful product-thumbnail restoration with the OpenAI Images edit API."""
import base64
import io
import json
import math
import os
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from PIL import Image, ImageOps, UnidentifiedImageError


DEFAULT_MODEL = "gpt-image-2.6-sunburst"
DEFAULT_QUALITY = "medium"
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
PROMPT = """Restore this low-resolution product thumbnail for faithful warehouse identification.
Preserve the exact products, object count, shapes, proportions, materials, colors, composition,
background, logos, labels, and any visible text. Remove blur, noise, pixelation, and compression
artifacts and improve natural sharpness and resolution. Do not add, remove, redesign, crop, or
invent anything. If a detail or text is unreadable, keep it indistinct instead of guessing it."""


def _output_size(width, height):
    ratio = width / height
    if not 1 / 3 <= ratio <= 3:
        return None
    # Give low-resolution PDF thumbnails a useful 1.5 MP floor while keeping
    # already-large originals near their source resolution (up to 1440p).
    target_pixels = max(1536 * 1024, min(width * height, 2560 * 1440))
    out_width = math.sqrt(target_pixels * ratio)
    out_height = target_pixels / out_width
    out_width = max(16, int(round(out_width / 16)) * 16)
    out_height = max(16, int(round(out_height / 16)) * 16)
    return f"{out_width}x{out_height}"


def enhance_image_with_gpt(raw, mime, actor=""):
    key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not key:
        raise RuntimeError("OpenAI image enhancement is not configured")
    model = os.environ.get("OPENAI_IMAGE_ENHANCE_MODEL", DEFAULT_MODEL).strip() or DEFAULT_MODEL
    quality = os.environ.get("OPENAI_IMAGE_ENHANCE_QUALITY", DEFAULT_QUALITY).strip().lower()
    if quality not in {"low", "medium", "high", "xhigh", "max"}:
        quality = DEFAULT_QUALITY
    try:
        with Image.open(io.BytesIO(raw)) as source:
            picture = ImageOps.exif_transpose(source)
            width, height = picture.size
    except (UnidentifiedImageError, OSError):
        raise RuntimeError("Invalid image")
    size = _output_size(width, height)
    if not size:
        raise RuntimeError("Unsupported image aspect ratio")
    payload = {
        "model": model,
        "images": [{"image_url": f"data:{mime};base64," + base64.b64encode(raw).decode()}],
        "prompt": PROMPT,
        "quality": quality,
        "size": size,
        "output_format": "png",
        "background": "auto",
        "n": 1,
    }
    if model.startswith("gpt-image-2.6"):
        # Restoration is a conservative edit. Low planning complexity reduces
        # the chance of inventing product details and has no separate fee.
        payload["complexity"] = "low"
    if actor:
        import hashlib
        payload["safety_identifier"] = hashlib.sha256(actor.encode()).hexdigest()
    request = Request("https://api.openai.com/v1/images/edits", data=json.dumps(payload).encode(),
                      headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"}, method="POST")
    try:
        with urlopen(request, timeout=115) as response:
            encoded = response.read(MAX_RESPONSE_BYTES + 1)
        if len(encoded) > MAX_RESPONSE_BYTES:
            raise RuntimeError("Image response too large")
        response = json.loads(encoded)
        binary = base64.b64decode(response["data"][0]["b64_json"], validate=True)
        if len(binary) > 3 * 1024 * 1024:
            raise RuntimeError("Enhanced image too large")
        with Image.open(io.BytesIO(binary)) as output:
            output.load()
            if output.format != "PNG" or output.width * output.height > 12_000_000:
                raise RuntimeError("Invalid enhanced image")
            source_ratio = width / height
            if abs(output.width / output.height - source_ratio) / source_ratio > 0.08:
                raise RuntimeError("Enhanced image aspect ratio changed")
            out_width, out_height = output.size
        usage = response.get("usage", {})
        return {
            "enhanced": True,
            "method": f"{model}-{quality}",
            "width": out_width,
            "height": out_height,
            "usage": {
                "inputTokens": usage.get("input_tokens", 0),
                "outputTokens": usage.get("output_tokens", 0),
                "totalTokens": usage.get("total_tokens", 0),
            },
            "dataUrl": "data:image/png;base64," + base64.b64encode(binary).decode(),
        }
    except (HTTPError, URLError, TimeoutError, OSError, ValueError, TypeError, KeyError, IndexError, json.JSONDecodeError) as exc:
        raise RuntimeError("OpenAI image enhancement failed") from exc
