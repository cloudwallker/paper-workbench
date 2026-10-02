"""Offline checks of artifacts; no assertion of human accuracy."""
import csv
import hashlib
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / "research" / "quality-v2"

class CorpusTests(unittest.TestCase):
    def test_locked_split_keeps_its_original_content_fingerprints(self):
        corpus = json.loads((ROOT / "corpus-manifest.json").read_text(encoding="utf-8"))["papers"]
        lock = json.loads((ROOT / "corpus-lock.json").read_text(encoding="utf-8"))
        canonical = json.dumps([{k:p[k] for k in ["id","arxiv_id","version","sha256","split"]} for p in corpus],sort_keys=True)
        self.assertEqual(lock["manifest_content_sha256"],hashlib.sha256(canonical.encode()).hexdigest())
        self.assertEqual([f"P{n:02d}" for n in range(13,21)],lock["locked_ids"])
        self.assertFalse(lock["human_labels_frozen"])
        self.assertFalse(lock["tuning_on_locked_set_permitted"])

    @unittest.skipUnless((ROOT / "local-pdfs").exists(),
                         "Local PDF cache is not distributed; run download_public_corpus.py first")
    def test_twenty_independent_real_files_and_fixed_splits(self):
        corpus = json.loads((ROOT / "corpus-manifest.json").read_text(encoding="utf-8"))["papers"]
        self.assertEqual(20, len(corpus))
        self.assertEqual(20, len({p["arxiv_id"] for p in corpus}))
        self.assertEqual(20, len({p["sha256"] for p in corpus}))
        self.assertEqual(12, sum(p["split"]=="dev" for p in corpus))
        self.assertEqual(8, sum(p["split"]=="locked" for p in corpus))
        for p in corpus:
            self.assertEqual(p["sha256"], hashlib.sha256((ROOT / p["local_pdf"]).read_bytes()).hexdigest())
            self.assertFalse(p["redistribute_pdf_in_source_release"])
            self.assertTrue(p["license_url"])
            self.assertTrue(p["source_url"].startswith("https://arxiv.org/abs/"))

    def test_review_tasks_do_not_pretend_to_be_ground_truth(self):
        with (ROOT / "anchors-review.csv").open(encoding="utf-8-sig") as stream:
            anchors = list(csv.DictReader(stream))
        with (ROOT / "facts-review.csv").open(encoding="utf-8-sig") as stream:
            facts = list(csv.DictReader(stream))
        self.assertEqual(100, len(anchors))
        self.assertEqual(100, len(facts))
        for cat in ["数字","单位","否定","条件"]:
            self.assertEqual(25, sum(f["risk_category"]==cat for f in facts))
        for a in anchors:
            rect = json.loads(a["candidate_rect_normalized"])
            self.assertTrue(0 <= rect[0] < rect[2] <= 1)
            self.assertTrue(0 <= rect[1] < rect[3] <= 1)
            self.assertEqual("",a["correct_page_and_region"])
            self.assertEqual("",a["independent_annotator"])
        for f in facts:
            self.assertEqual("", f["expected_fact"])
            self.assertEqual("", f["app_output"])

    def test_two_independent_extractors_agree_on_physical_page_count(self):
        baseline = json.loads((ROOT / "extraction-baseline.json").read_text(encoding="utf-8"))
        self.assertIsNone(baseline["anchor_accuracy"])
        self.assertIsNone(baseline["semantic_accuracy"])
        self.assertEqual(0, baseline["real_reader_acceptances"])
        for p in baseline["papers"]:
            self.assertEqual(p["page_count"], p["pypdf_page_count"])
            self.assertGreater(p["text_chars"],0)

    @unittest.skipUnless((ROOT / "local-generated").exists(),
                         "Local scan fixture is not distributed; run create_scan_fixture.py first")
    def test_image_only_scan_fixture_has_no_text_and_is_separate(self):
        from pypdf import PdfReader
        scan = PdfReader(ROOT / "local-generated" / "synthetic-scan.pdf")
        self.assertEqual(2,len(scan.pages))
        self.assertEqual(["",""],[(page.extract_text() or "").strip() for page in scan.pages])
        corpus = json.loads((ROOT / "corpus-manifest.json").read_text(encoding="utf-8"))["papers"]
        self.assertFalse(any("synthetic" in p["local_pdf"] for p in corpus))

if __name__ == "__main__":
    unittest.main()
