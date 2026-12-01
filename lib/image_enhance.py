"""Small, bounded CPU image enlargement; no external image/model requests."""
import base64
import hashlib
import io
from pathlib import Path
from threading import Lock

from PIL import Image, ImageOps, UnidentifiedImageError
from lib.pdf_orders import ImportErrorDetail

MAX_IMAGE_BYTES = 3 * 1024 * 1024
MAX_PIXELS = 12_000_000
MIN_PRINT_LONG_EDGE = 600
MODEL_PATH = Path(__file__).resolve().parents[1] / "models/fsrcnn/FSRCNN_x4.pb"
MODEL_SHA256 = "5c68d18db561aed8ead4ffedf1b897ea615baaf60ebf6c35f8e641f8fa4a21bf"
_lock = Lock()
_model = None


def _upscale(rgb):
    import cv2
    import numpy as np

    global _model
    # A warm Vercel instance can serve concurrent requests; OpenCV Net is shared.
    with _lock:
        if _model is None:
            if hashlib.sha256(MODEL_PATH.read_bytes()).hexdigest() != MODEL_SHA256:
                raise ValueError("Invalid bundled image model")
            cv2.setNumThreads(1)
            model = cv2.dnn_superres.DnnSuperResImpl_create()
            model.readModel(str(MODEL_PATH))
            model.setModel("fsrcnn", 4)
            model.setPreferableBackend(cv2.dnn.DNN_BACKEND_OPENCV)
            model.setPreferableTarget(cv2.dnn.DNN_TARGET_CPU)
            _model = model
        bgr = cv2.cvtColor(np.asarray(rgb), cv2.COLOR_RGB2BGR)
        return Image.fromarray(cv2.cvtColor(_model.upsample(bgr), cv2.COLOR_BGR2RGB))


def enhance_image(raw):
    if not raw or len(raw) > MAX_IMAGE_BYTES:
        raise ImportErrorDetail(413, "商品图片不能超过 3 MB。")
    try:
        with Image.open(io.BytesIO(raw)) as source:
            if source.format not in ("JPEG", "PNG") or getattr(source, "n_frames", 1) != 1:
                raise ImportErrorDetail(415, "仅支持静态 JPEG / PNG 商品图片。")
            if source.width * source.height > MAX_PIXELS:
                raise ImportErrorDetail(413, "商品图片像素过大。")
            source.load()
            mime = "image/jpeg" if source.format == "JPEG" else "image/png"
            picture = ImageOps.exif_transpose(source)
            width, height = picture.size
            # Only small thumbnails need enhancement; bound CPU and output size.
            if min(width, height) < 16 or max(width, height) >= 300:
                return {"enhanced": False, "width": width, "height": height,
                        "dataUrl": f"data:{mime};base64," + base64.b64encode(raw).decode()}
            rgba = picture.convert("RGBA")
            background = Image.new("RGBA", picture.size, "white")
            rgb = Image.alpha_composite(background, rgba).convert("RGB")
            result = _upscale(rgb)
            scale = 4
            # A 75 px PDF thumbnail only becomes 300 px after one pass, which is
            # visibly soft when printed at 72 mm. For very small sources, run a
            # bounded second super-resolution pass and downsample to 8x. This
            # keeps the printable long edge at least 600 px without processing
            # already adequate images twice.
            if max(result.size) < MIN_PRINT_LONG_EDGE:
                result = _upscale(result)
                target = (width * 8, height * 8)
                if result.size != target:
                    result = result.resize(target, Image.Resampling.LANCZOS)
                scale = 8
            # Preserve transparency without passing hidden RGB colors into the net.
            if rgba.getextrema()[3][0] < 255:
                result.putalpha(rgba.getchannel("A").resize(result.size, Image.Resampling.LANCZOS))
            output = io.BytesIO()
            result.save(output, format="PNG")
            binary = output.getvalue()
            if len(binary) > MAX_IMAGE_BYTES:
                raise ImportErrorDetail(413, "增强后的图片过大，请使用原图。")
            return {"enhanced": True, "method": f"fsrcnn-x{scale}-v2", "width": result.width, "height": result.height,
                    "dataUrl": "data:image/png;base64," + base64.b64encode(binary).decode()}
    except ImportErrorDetail:
        raise
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise ImportErrorDetail(422, "商品图片无法读取，请使用原图。")
