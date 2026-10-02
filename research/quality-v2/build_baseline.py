"""Offline PDF inventory and candidate review material, never human ground truth."""
from __future__ import annotations
import csv
import hashlib
import json
import platform
import re
import time
from pathlib import Path

import pdfplumber
from pypdf import PdfReader

ROOT = Path(__file__).resolve().parent
EXTRACTS = ROOT / "local-extracts"

def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

def write_csv(path, records):
    with path.open("w", encoding="utf-8-sig", newline="") as out:
        writer = csv.DictWriter(out, fieldnames=list(records[0]))
        writer.writeheader()
        writer.writerows(records)

def normalize(rect, w, h):
    return [round(rect[0]/w, 8), round(rect[1]/h, 8), round(rect[2]/w, 8), round(rect[3]/h, 8)]

def main():
    started = time.perf_counter()
    EXTRACTS.mkdir(exist_ok=True)
    manifest = json.loads((ROOT / "corpus-manifest.json").read_text(encoding="utf-8"))
    anchors, anchor_contexts, facts, contexts, results = [], [], [], [], []
    patterns = {
        "数字": r"\b\d+(?:\.\d+)?(?:%|x)?\b",
        "单位": r"\b(?:ms|milliseconds|seconds|hours|GB|MB|FLOPs|FLOPS|parameters|tokens|passages|queries|dimensions|terms|documents|vectors|bytes|GPU)\b",
        "否定": r"\b(?:not|without|cannot|never|no|doesn't|do not)\b",
        "条件": r"\b(?:when|if|under|given|using|with|while)\b",
    }
    for paper_index, paper in enumerate(manifest["papers"]):
        if paper["status"] != "downloaded":
            raise RuntimeError(f"Missing real PDF: {paper['id']}")
        path = ROOT / paper["local_pdf"]
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != paper["sha256"]:
            raise RuntimeError(f"Hash mismatch: {paper['id']}")
        pypdf_count = len(PdfReader(path).pages)
        t0 = time.perf_counter()
        pages, word_pages = [], []
        two_column_pages, figure_pages, table_pages, equation_pages = [], [], [], []
        with pdfplumber.open(path) as pdf:
            for idx, page in enumerate(pdf.pages):
                text = page.extract_text(x_tolerance=1, y_tolerance=3) or ""
                words = page.extract_words(x_tolerance=1, y_tolerance=3)
                pages.append({"page": idx+1, "width": float(page.width), "height": float(page.height), "text": text})
                word_pages.append(words)
                # Geometric inventory heuristic, not reading-order validation.
                middle = [w for w in words if 0.18*page.height < w["top"] < 0.82*page.height]
                left = sum(w["x1"] < 0.48*page.width for w in middle)
                right = sum(w["x0"] > 0.52*page.width for w in middle)
                if left >= 40 and right >= 40:
                    two_column_pages.append(idx+1)
                if re.search(r"\b(?:Figure|Fig\.)\s*\d", text): figure_pages.append(idx+1)
                if re.search(r"\bTable\s*\d", text): table_pages.append(idx+1)
                if re.search(r"[=∑∏∈≤≥]|\([1-9]\d?\)", text): equation_pages.append(idx+1)
            if len(pages) != pypdf_count:
                raise RuntimeError(f"Page-count disagreement: {paper['id']}")
        write_json(EXTRACTS / f"{paper['id']}-pages.json", pages)
        # Five anchor candidates per independent paper: beginning, body, middle,
        # later page and a table/figure page (when present).
        target_pages = [0, min(1, len(pages)-1), len(pages)//2, max(0, len(pages)-2),
                        (table_pages or figure_pages or [len(pages)])[0]-1]
        for local_index, page_idx in enumerate(target_pages):
            words = word_pages[page_idx]
            candidates = [w for w in words if len(w["text"]) >= 4 and re.search(r"[A-Za-z]", w["text"])
                          and w["x0"] >= 0 and w["x1"] <= pages[page_idx]["width"]
                          and w["top"] >= 0 and w["bottom"] <= pages[page_idx]["height"]]
            if not candidates:
                raise RuntimeError(f"No anchor candidates: {paper['id']} page {page_idx+1}")
            chosen = candidates[min(local_index*13 + 8, len(candidates)-1)]
            rect = normalize([chosen["x0"], chosen["top"], chosen["x1"], chosen["bottom"]],
                             pages[page_idx]["width"], pages[page_idx]["height"])
            anchor_id = f"A{len(anchors)+1:03d}"
            anchors.append({"anchor_id": anchor_id, "paper_id": paper["id"], "split": paper["split"],
                            "sha256": paper["sha256"], "candidate_page_1based": page_idx+1,
                            "candidate_cue": "", "candidate_rect_normalized": json.dumps(rect),
                            "source_url": paper["source_url"], "independent_annotator": "",
                            "expected_page_1based": "", "expected_rect_normalized": "",
                            "printed_page_label": "", "app_actual_page": "", "app_actual_rect": "",
                            "correct_page_and_region": "", "silent_wrong_page": "",
                            "review_status": "待独立人工预标注", "notes": ""})
            anchor_contexts.append({"anchor_id": anchor_id, "paper_id": paper["id"],
                                    "page": page_idx + 1, "rect": rect, "text": chosen["text"]})
        # Four risk categories plus a rotating fifth yields 25 tasks per category.
        cats = ["数字", "单位", "否定", "条件", list(patterns)[paper_index % 4]]
        used = set()
        for cat in cats:
            candidates = []
            for pg in pages:
                for line_index, line in enumerate(pg["text"].splitlines()):
                    key = (pg["page"], line_index, cat)
                    if key in used or len(line.strip()) < 25 or re.search(r"arXiv:|@|https?://", line):
                        continue
                    match = re.search(patterns[cat], line, re.I)
                    if match:
                        relevance = len(re.findall(r"retriev|latency|memory|cost|token|parameter|passage|query|queries|FLOP|index|speed|time|training|accuracy|performance|question", line, re.I))
                        # Prefer early scientific prose; late bibliography is lower priority.
                        score = relevance*5 - pg["page"]/len(pages)
                        candidates.append((score, pg["page"], line_index, line, match.group(0), key))
            if not candidates:
                raise RuntimeError(f"No {cat} review candidate: {paper['id']}")
            _, page_number, line_index, line, cue, key = max(candidates, key=lambda x:x[0])
            used.add(key)
            fact_id = f"F{len(facts)+1:03d}"
            facts.append({"fact_id": fact_id, "paper_id": paper["id"], "split": paper["split"],
                          "risk_category": cat, "sha256": paper["sha256"],
                          "candidate_page_1based": page_number, "candidate_line_0based": line_index,
                          "candidate_cue": "", "source_url": paper["source_url"],
                          "independent_annotator": "", "expected_fact": "", "expected_number": "",
                          "expected_unit": "", "expected_negation": "", "expected_condition": "",
                          "dataset": "", "metric": "", "baseline": "", "cost_scope": "",
                          "app_output": "", "number_error": "", "unit_error": "",
                          "negation_error": "", "condition_error": "", "unsupported_claim": "",
                          "review_status": "待独立人工预标注", "notes": "候选可能为标题/作者/年份；标注者须替换成研究问题关键事实"})
            contexts.append({"fact_id": fact_id, "paper_id": paper["id"], "page": page_number,
                             "line": line_index, "text": line})
        results.append({"paper_id": paper["id"], "split": paper["split"], "sha256": paper["sha256"],
                        "bytes": len(data), "page_count": len(pages), "pypdf_page_count": pypdf_count,
                        "text_chars": sum(len(p["text"]) for p in pages),
                        "text_layer_pages": sum(bool(p["text"].strip()) for p in pages),
                        "empty_text_pages": [p["page"] for p in pages if not p["text"].strip()],
                        "two_column_candidate_pages": two_column_pages,
                        "figure_reference_pages": figure_pages, "table_reference_pages": table_pages,
                        "equation_candidate_pages": equation_pages,
                        "long_document_ge20_pages": len(pages) >= 20,
                        "cross_page_candidate": {"from_page": 2, "to_page": min(3,len(pages)),
                                                 "status": "待人工确认两个相邻页的同段/表格/引用关系"},
                        "extract_seconds": round(time.perf_counter()-t0, 3)})
        print(f"extracted {paper['id']} {paper['short_name']}: {len(pages)} pages", flush=True)
    write_csv(ROOT / "anchors-review.csv", anchors)
    write_json(ROOT / "anchors-machine.json", [{"anchor_id":a["anchor_id"],"paper_id":a["paper_id"],"page":a["candidate_page_1based"],"rect":json.loads(a["candidate_rect_normalized"])} for a in anchors])
    write_csv(ROOT / "facts-review.csv", facts)
    write_json(EXTRACTS / "anchor-contexts.json", anchor_contexts)
    write_json(EXTRACTS / "fact-contexts.json", contexts)
    lock_path = ROOT / "corpus-lock.json"
    canonical = json.dumps([{k:p[k] for k in ["id","arxiv_id","version","sha256","split"]} for p in manifest["papers"]], sort_keys=True)
    lock = {"created_utc": "2026-10-02", "manifest_content_sha256": hashlib.sha256(canonical.encode()).hexdigest(),
            "dev_ids": [p["id"] for p in manifest["papers"] if p["split"]=="dev"],
            "locked_ids": [p["id"] for p in manifest["papers"] if p["split"]=="locked"],
            "locked_files": [{"id":p["id"],"sha256":p["sha256"]} for p in manifest["papers"] if p["split"]=="locked"],
            "human_labels_frozen": False, "tuning_on_locked_set_permitted": False}
    if lock_path.exists() and json.loads(lock_path.read_text(encoding="utf-8")) != lock:
        raise RuntimeError("Existing corpus lock changed; do not silently overwrite")
    write_json(lock_path, lock)
    summary = {"run_utc": "2026-10-02", "runtime": platform.python_version(),
               "extractor": f"pdfplumber {pdfplumber.__version__} x_tolerance=1 y_tolerance=3; pypdf independent count",
               "real_independent_papers": len(results), "total_pages": sum(r["page_count"] for r in results),
               "total_bytes": sum(r["bytes"] for r in results), "candidate_anchors": len(anchors),
               "candidate_fact_review_tasks": len(facts),
               "facts_by_category": {cat:sum(f["risk_category"]==cat for f in facts) for cat in patterns},
               "independent_human_annotations": 0, "semantic_accuracy": None, "anchor_accuracy": None,
               "real_reader_acceptances": 0, "papers": results,
               "elapsed_seconds": round(time.perf_counter()-started,3)}
    write_json(ROOT / "extraction-baseline.json", summary)
    print(f"RESULT {len(results)} papers / {summary['total_pages']} pages / {len(anchors)} anchors / {len(facts)} fact tasks", flush=True)

if __name__ == "__main__":
    main()
