"""Synthetic order only: never commit customer PDFs or API credentials."""
import io
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject, NameObject, NumberObject, DecodedStreamObject, EncodedStreamObject
from PIL import Image
from lib.pdf_orders import ORDER_SCHEMA


def order():
    data = {key: None for key in ORDER_SCHEMA["properties"]}
    data.update(externalId="9990001234", store="Test Shop", buyerName="Example Buyer", recipient="Example Buyer",
                email="buyer@example.invalid", country="US", countryName="United States", state="Colorado", city="Denver",
                address="100 Example Street", postal="80237-1132", orderedAt="2026-11-23", deadline="2026-12-02",
                currency="USD", itemTotal=104.93, discount=20.99, subtotal=83.94, tax=7.68, deliveryFee=0.31,
                shippingTotal=0, orderTotal=91.93, amount=83.94, statedQuantity=7, isGift=True, notes="Test fixture",
                items=[{"title": "Door bells", "sku": "LD-443-6-bells", "variation": None, "customization": None, "quantity": 4,
                        "unitPrice": 14.99, "sourcePage": 1, "imageId": "p1-img1"},
                       {"title": "Temple bells", "sku": "LD-389- ring bells", "variation": None, "customization": None, "quantity": 3,
                        "unitPrice": 14.99, "sourcePage": 1, "imageId": "p1-img2"}])
    return data


def pdf_bytes(gift_message=None, image_size=(1, 1), jpeg_images=False, variation=None, customization=None):
    writer = PdfWriter()
    font = writer._add_object(DictionaryObject({NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"), NameObject("/BaseFont"): NameObject("/Helvetica")}))
    assets = DictionaryObject()
    for name, color in [("/Pic1", b"\xff\x00\x00"), ("/Pic2", b"\x00\x00\xff")]:
        if jpeg_images:
            output = io.BytesIO()
            Image.new("RGB", image_size, tuple(color)).save(output, format="JPEG", quality=95)
            asset = EncodedStreamObject(); asset._data = output.getvalue()
            asset[NameObject("/Filter")] = NameObject("/DCTDecode")
        else:
            asset = DecodedStreamObject(); asset.set_data(color * (image_size[0] * image_size[1]))
            asset = asset.flate_encode()
        asset.update({NameObject("/Type"): NameObject("/XObject"), NameObject("/Subtype"): NameObject("/Image"),
                      NameObject("/Width"): NumberObject(image_size[0]), NameObject("/Height"): NumberObject(image_size[1]),
                      NameObject("/BitsPerComponent"): NumberObject(8), NameObject("/ColorSpace"): NameObject("/DeviceRGB")})
        assets[NameObject(name)] = writer._add_object(asset)
    lines = [
        ["Order #9990001234", "Test Shop", "Ship to Example Buyer", "100 Example Street", "Denver, Colorado 80237-1132",
         "United States", "7 items", "Door bells SKU: LD-443-6-bells", "4 x USD 14.99", "Temple bells SKU: LD-389- ring bells",
         "3 x USD 14.99", "Item total USD 104.93", "Shop discount - USD 20.99", "Subtotal USD 83.94",
         "Tax USD 7.68", "Delivery fee USD 0.31", "Shipping total USD 0.00", "Order total USD 91.93"],
        ["Test Shop", "Order #9990001234", "Gift page", "Door bells Quantity: 4", "Temple bells Quantity: 3"],
    ]
    details = []
    if variation is not None:
        details.extend(["Specifications", *variation.splitlines()])
    if customization is not None:
        details.extend(["Personalization", *customization.splitlines()])
    lines[0][9:9] = details
    if gift_message is not None:
        lines[1].extend(["Gift message", *gift_message.splitlines()])
    for index, texts in enumerate(lines):
        page = writer.add_blank_page(width=612, height=792)
        page[NameObject("/Resources")] = DictionaryObject({NameObject("/Font"): DictionaryObject({NameObject("/F1"): font}), NameObject("/XObject"): assets})
        content = "\n".join(f"BT /F1 10 Tf 1 0 0 1 200 {750-i*25} Tm ({text}) Tj ET" for i, text in enumerate(texts))
        if index == 0:
            content += "\nq 40 0 0 40 150 550 cm /Pic1 Do Q\nq 40 0 0 40 150 500 cm /Pic2 Do Q"
        stream = DecodedStreamObject(); stream.set_data(content.encode())
        page[NameObject("/Contents")] = writer._add_object(stream)
    output = io.BytesIO(); writer.write(output)
    return output.getvalue()
