import base64
import copy
import io
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from pypdf import PdfReader, PdfWriter
from PIL import Image
from lib.pdf_orders import read_pdf, check_orders, process_pdf, call_openai, validate_shape, ImportErrorDetail, MAX_PDF_BYTES
from pdf_fixture import order, pdf_bytes


class PDFTests(unittest.TestCase):
    def test_text_and_only_drawn_images(self):
        document = read_pdf(pdf_bytes())
        self.assertEqual(len(document["pages"]), 2)
        self.assertIn("9990001234", document["pages"][0]["text"])
        self.assertEqual([i["id"] for i in document["images"]], ["p1-img1", "p1-img2"])
        self.assertEqual(document["pages"][1]["images"], [])  # Shared resources aren't second-page images.
        self.assertTrue(document["pages"][0]["blocks"])
        self.assertEqual(check_orders([order()], document), [])

    def test_original_product_images_keep_resolution_and_bytes(self):
        for jpeg in [False, True]:
            with self.subTest(jpeg=jpeg):
                raw = pdf_bytes(image_size=(900, 600), jpeg_images=jpeg)
                document = read_pdf(raw)
                self.assertEqual(document["warnings"], [])
                originals = PdfReader(io.BytesIO(raw)).pages[0].images
                for extracted, original in zip(document["images"], originals):
                    mime, encoded = extracted["dataUrl"].split(",", 1)
                    self.assertEqual(mime, "data:image/jpeg;base64" if jpeg else "data:image/png;base64")
                    binary = base64.b64decode(encoded)
                    self.assertEqual(binary, original.data, "export must not recompress the embedded image")
                    self.assertEqual(Image.open(io.BytesIO(binary)).size, (900, 600))

    def test_bad_encrypted_scanned_and_oversized_files(self):
        for raw in [b"not a PDF", b"%PDF-broken", b"%PDF-" + b"x"*MAX_PDF_BYTES]:
            with self.assertRaises(ImportErrorDetail): read_pdf(raw)
        for encrypted in [False, True]:
            writer = PdfWriter(); writer.add_blank_page(width=612, height=792)
            if encrypted: writer.encrypt("test")
            buffer = io.BytesIO(); writer.write(buffer)
            with self.assertRaises(ImportErrorDetail): read_pdf(buffer.getvalue())

    def test_validation_flags_duplicates_quantities_prices_and_unknown_images(self):
        document = read_pdf(pdf_bytes()); bad = order()
        bad["items"][0]["quantity"] = 8
        bad["items"][1]["imageId"] = "unknown-image"
        issues = check_orders([bad, copy.deepcopy(bad)], document)
        codes = {i["code"] for i in issues}
        self.assertTrue({"duplicate", "quantity_total", "item_total", "image"}.issubset(codes))
        self.assertIsNone(bad["items"][1]["imageId"])

    def test_nulls_are_missing_data_not_model_errors(self):
        document = read_pdf(pdf_bytes()); missing = order(); missing["recipient"] = None
        issues = check_orders([missing], document)
        self.assertEqual(len(issues), 1)
        self.assertFalse(issues[0]["retryable"])
        calls = []
        def extract(doc, model, feedback=None):
            calls.append(model); return [missing], {"model": model}
        result = process_pdf(pdf_bytes(), extract)
        self.assertEqual(len(calls), 1)
        self.assertEqual(len(result["issues"]), 1)

    def test_inline_size_and_color_labels_trigger_fallback_when_variation_omits_them(self):
        variation = "Material Steel Size 25 cm Color Rust"
        raw = pdf_bytes(variation=variation)
        document = read_pdf(raw)
        missing = order()
        issues = check_orders([missing], document)
        size_issue = next(issue for issue in issues if issue["code"] == "missing_size")
        color_issue = next(issue for issue in issues if issue["code"] == "missing_color")
        self.assertTrue(size_issue["retryable"])
        self.assertTrue(color_issue["retryable"])
        self.assertIn("Size", size_issue["message"])
        self.assertIn("Color/Colour", color_issue["message"])
        calls = []
        def extract(doc, model, feedback=None):
            calls.append((model, feedback))
            data = order()
            if feedback:
                data["items"][0]["variation"] = variation
            return [data], {"model": model}
        result = process_pdf(raw, extract)
        self.assertEqual(len(calls), 2)
        self.assertTrue(calls[1][1])
        self.assertIn("前后相邻文字块", " ".join(issue["message"] for issue in calls[1][1]))
        self.assertEqual(result["orders"][0]["items"][0]["variation"], variation)
        self.assertFalse(any(issue["code"] == "missing_size" for issue in result["issues"]))
        self.assertFalse(any(issue["code"] == "missing_color" for issue in result["issues"]))

    def test_optional_gift_message_from_gift_page_survives_validation_without_becoming_notes(self):
        for message in [None, "Happy birthday, Taylor!\nLove, Sam"]:
            raw = pdf_bytes(gift_message=message)
            document = read_pdf(raw)
            if message:
                for line in message.splitlines():
                    self.assertIn(line, document["pages"][1]["text"])
            gifted = {**order(), "isGift": None, "giftMessage": message}
            validate_shape({"orders": [gifted]})
            result = process_pdf(raw, lambda doc, model, feedback=None: ([gifted], {"model": model}))
            self.assertEqual(result["orders"][0]["giftMessage"], message)
            self.assertEqual(result["orders"][0]["notes"], "Test fixture")
            self.assertEqual(result["issues"], [])
            self.assertEqual(len(result["attempts"]), 1)

    def test_fallback_runs_once_and_keeps_all_original_pages(self):
        calls = []
        def extract(doc, model, feedback=None):
            calls.append(model)
            self.assertEqual(len(doc["pages"]), 2)
            data = order()
            if len(calls) == 1: data["orderTotal"] = 200
            else: self.assertTrue(feedback)
            return [data], {"model": model, "inputTokens": 100, "outputTokens": 100}
        result = process_pdf(pdf_bytes(), extract)
        self.assertEqual(len(calls), 2)
        self.assertEqual(result["orders"][0]["amount"], 83.94)
        self.assertEqual(result["orders"][0]["orderTotal"], 91.93)
        self.assertEqual(result["issues"], [])
        self.assertIn("Gift page", result["sourceText"])

    def test_subtotal_is_sales_amount_and_tax_stays_separate(self):
        extracted = order()
        extracted.update(itemTotal=36.50, discount=6.57, shippingTotal=5.80,
                         subtotal=35.73, tax=7.15, deliveryFee=None,
                         orderTotal=42.88, amount=42.88)
        result = process_pdf(pdf_bytes(), lambda doc, model, feedback=None: ([copy.deepcopy(extracted)], {"model": model}))
        saved = result["orders"][0]
        self.assertEqual(saved["amount"], 35.73)
        self.assertEqual(saved["subtotal"], 35.73)
        self.assertEqual(saved["tax"], 7.15)
        self.assertEqual(saved["orderTotal"], 42.88)
        self.assertFalse(any(issue["code"] in {"discount", "amount_subtotal", "order_total"}
                             for issue in result["issues"]))

    def test_fallback_failure_preserves_reviewable_first_result(self):
        calls = []
        def extract(doc, model, feedback=None):
            calls.append(model)
            if len(calls) > 1: raise ImportErrorDetail(429, "test")
            data = order(); data["orderTotal"] = 200
            return [data], {"model": model}
        result = process_pdf(pdf_bytes(), extract)
        self.assertTrue(result["warnings"])
        self.assertTrue(result["issues"])
        self.assertEqual(result["orders"][0]["amount"], 83.94)
        self.assertEqual(result["orders"][0]["orderTotal"], 200)

    def test_schema_rejects_missing_fields_and_nonfinite_values(self):
        validate_shape({"orders": [order()]})
        for data in [{"orders": [{}]}, {"orders": [{**order(), "amount": float("nan")}]}, {"orders": [], "extra": 1}]:
            with self.assertRaises(ImportErrorDetail): validate_shape(data)

    def test_direct_api_uses_strict_schema_no_images_and_no_storage(self):
        seen = []
        variation = "Size: 20 x 8 cm\nColor: Gold"
        customization = 'Engrave: <Taylor>\nDate: 2026-12-01'
        extracted = order()
        extracted["items"][0].update(variation=variation, customization=customization)
        raw = pdf_bytes(variation=variation, customization=customization, gift_message="Happy birthday!")
        extracted["giftMessage"] = "Happy birthday!"
        def open_request(request, timeout):
            seen.append(request)
            return io.BytesIO(json.dumps({"status": "completed", "output": [{"type": "message", "content": [
                {"type": "output_text", "text": json.dumps({"orders": [extracted]})}]}],
                "usage": {"input_tokens": 100, "output_tokens": 50}}).encode())
        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-only"}), patch("lib.pdf_orders.urlopen", open_request):
            orders, usage = call_openai(read_pdf(raw), "test-model")
        payload = json.loads(seen[0].data)
        self.assertEqual(seen[0].full_url, "https://api.openai.com/v1/responses")
        self.assertFalse(payload["store"])
        self.assertTrue(payload["text"]["format"]["strict"])
        self.assertNotIn("data:image", json.dumps(payload))
        self.assertIn("Gift page", payload["input"][1]["content"])
        self.assertIn("Size:", payload["input"][0]["content"])
        self.assertEqual(orders[0]["statedQuantity"], 7)
        item_schema = payload["text"]["format"]["schema"]["properties"]["orders"]["items"]["properties"]["items"]["items"]
        self.assertIn("customization", item_schema["required"])
        self.assertEqual(item_schema["properties"]["customization"]["type"], ["string", "null"])
        document = json.loads(payload["input"][1]["content"])["document"]
        self.assertIn("Size: 20 x 8 cm", document[0]["text"])
        self.assertIn("Engrave: <Taylor>", document[0]["text"])
        self.assertEqual(orders[0]["items"][0]["variation"], variation)
        self.assertEqual(orders[0]["items"][0]["customization"], customization)
        self.assertIsNone(orders[0]["items"][1]["customization"])
        self.assertEqual(orders[0]["giftMessage"], "Happy birthday!")
        self.assertEqual(orders[0]["notes"], "Test fixture")
        self.assertEqual(usage["outputTokens"], 50)

    def test_refusal_truncation_and_provider_errors_never_become_saved_orders(self):
        for response in [{"status": "incomplete"}, {"status": "completed", "output": [{"type": "message", "content": [{"type": "refusal"}]}]}]:
            with patch.dict(os.environ, {"OPENAI_API_KEY": "test"}), patch("lib.pdf_orders.urlopen", return_value=io.BytesIO(json.dumps(response).encode())):
                with self.assertRaises(ImportErrorDetail): call_openai(read_pdf(pdf_bytes()), "test-model")
        with patch.dict(os.environ, {"OPENAI_API_KEY": "test-secret"}), patch("lib.pdf_orders.urlopen", side_effect=HTTPError("", 401, "test-secret", {}, None)):
            with self.assertRaises(ImportErrorDetail) as caught: call_openai(read_pdf(pdf_bytes()), "test-model")
            self.assertNotIn("test-secret", str(caught.exception))


if __name__ == "__main__": unittest.main()
