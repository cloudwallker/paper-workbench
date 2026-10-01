from pathlib import Path
from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.pagesizes import letter
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont

root = Path(__file__).resolve().parent
for i in range(1, 9):
    canvas = Canvas(str(root / f'retrieval-study-{i}.pdf'), pagesize=letter)
    canvas.setTitle(f'Retrieval cost study {i} (synthetic test document)')
    canvas.setAuthor('Demo Research')
    canvas.setFont('Helvetica-Bold', 20)
    canvas.drawString(52, 740, f'Retrieval cost study {i}')
    canvas.setFont('Helvetica', 10)
    canvas.drawString(52, 712, 'Synthetic test material. These numbers are examples, not published research.')
    canvas.setFont('Helvetica-Bold', 14)
    canvas.drawString(52, 665, '1. Research question')
    canvas.setFont('Helvetica', 12)
    for y, line in [(638, 'How can selective retrieval reduce computation while preserving accuracy?'),
                    (590, 'Method A uses an adaptive top-k rule for selecting document passages.'),
                    (565, 'Dataset: Demo QA. Baseline: fixed retrieval of ten passages.'),
                    (540, f'The measured retrieval cost is reduced by {10+i}% under the same setup.'),
                    (515, 'The experiment excludes indexing cost and uses the same GPU hardware.'),
                    (467, 'The result should not be compared with different datasets or cost metrics.')]:
        canvas.drawString(52, y, line)
    canvas.setFont('Helvetica-Bold', 14)
    canvas.drawString(52, 420, '2. Evidence and interpretation')
    canvas.setFont('Helvetica', 12)
    canvas.drawString(52, 390, 'Every reported value must retain its page and experimental conditions.')
    canvas.drawString(52, 365, 'AI explanations are working notes and require human verification.')
    canvas.drawString(52, 52, '1')
    canvas.showPage()
    canvas.setFont('Helvetica-Bold', 18)
    canvas.drawString(52, 740, '3. Limitations')
    canvas.setFont('Helvetica', 12)
    canvas.drawString(52, 700, 'This small synthetic sample does not establish a general performance claim.')
    canvas.drawString(52, 675, 'Additional documents may introduce contradictory evidence.')
    canvas.drawString(52, 650, 'New evidence should update affected comparisons and review drafts.')
    canvas.drawString(52, 52, '2')
    canvas.save()
print('Created 8 original two-page test PDFs.')

pdfmetrics.registerFont(UnicodeCIDFont('STSong-Light'))
canvas = Canvas(str(root / 'cjk-reading.pdf'), pagesize=letter)
canvas.setTitle('Chinese CID font offline regression')
canvas.setFont('STSong-Light', 20)
canvas.drawString(52, 740, '中文论文离线阅读')
canvas.setFont('STSong-Light', 14)
canvas.drawString(52, 680, '方法：根据证据比较论文，保留实验条件与原文来源。')
canvas.drawString(52, 645, '结论：没有相同数据集和指标口径，不直接排名。')
canvas.save()
print('Created Chinese non-embedded CID font test PDF.')
