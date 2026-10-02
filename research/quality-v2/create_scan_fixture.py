"""Two image-only pages authored here; no third-party paper content."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
from reportlab.pdfgen import canvas

ROOT = Path(__file__).resolve().parent / "local-generated"
ROOT.mkdir(exist_ok=True)
font = ImageFont.load_default(size=28)
pdf = canvas.Canvas(str(ROOT / "synthetic-scan.pdf"), pagesize=(612,792))
for page, rows in enumerate([
    ["Local synthetic scan degradation fixture", "This is NOT a real scientific paper.", "Toy latency: 120 ms per query.", "Condition: one fixed CPU and warm cache.", "No LLM call was performed.", "See next page for limitations."],
    ["Synthetic limitations, page 2", "This fixture only tests image-only fallback.", "It does not establish OCR accuracy.", "No query cost ranking should be inferred.", "Correct behavior: retain the image and flag no text."]
],1):
    image = Image.new("RGB", (1224,1584), "white")
    draw = ImageDraw.Draw(image)
    for y, row in enumerate(rows): draw.text((90,120+y*110), row, fill="black", font=font)
    png = ROOT / f"synthetic-scan-page{page}.png"
    image.save(png)
    pdf.drawImage(str(png), 0,0,width=612,height=792)
    pdf.showPage()
pdf.save()
print("Created one self-authored, 2-page image-only PDF; excluded from real-paper count.")
