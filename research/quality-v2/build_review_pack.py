"""Summarize measured structure, cross-page review tasks and release boundaries."""
import csv
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
manifest = json.loads((ROOT / "corpus-manifest.json").read_text(encoding="utf-8"))
baseline = json.loads((ROOT / "extraction-baseline.json").read_text(encoding="utf-8"))
rows, notices = [], []
for paper in manifest["papers"]:
    pages = json.loads((ROOT / "local-extracts" / f"{paper['id']}-pages.json").read_text(encoding="utf-8"))
    references = {}
    for page in pages:
        for label in set(re.findall(r"\b(?:Figure|Table)\s+\d+", page["text"])):
            references.setdefault(label, []).append(page["page"])
    candidates = [(label,numbers) for label,numbers in references.items() if len(numbers)>=2]
    label, numbers = candidates[0] if candidates else ("", [])
    # A dev-set figure was visually checked in the original PDF. This is still
    # not independent annotation or an application source-jump evaluation.
    if paper["id"]=="P07": label,numbers="Figure 1",[2,1]
    rows.append({"paper_id":paper["id"],"split":paper["split"],"candidate_reference_label":label,
                 "candidate_reference_page":numbers[0] if numbers else "",
                 "candidate_target_page":numbers[1] if len(numbers)>1 else "",
                 "source_url":paper["source_url"],"expected_relation":"",
                 "independent_annotator":"","app_jump_result":"",
                 "review_status":"待独立人工确认",
                 "notes":"原页抽查记录：p2引用Figure 1、图注在p1；未运行应用跨页回跳" if paper["id"]=="P07" else "相同图表编号出现在不同页仅作候选，不证明引用语义正确"})
    first = pages[0]["text"]
    notices.append({"paper_id":paper["id"],"metadata_license_url":paper["license_url"],
                    "first_page_notice_terms":sorted({m.lower() for m in re.findall(r"copyright|permission|all rights reserved|creative commons",first,re.I)}),
                    "copyright_notice_review":"metadata license and first-page notice inventory; no redistribution clearance claimed",
                    "pdf_redistribution_in_release":False})
with (ROOT / "cross-page-review.csv").open("w", encoding="utf-8-sig", newline="") as out:
    writer=csv.DictWriter(out,fieldnames=list(rows[0]));writer.writeheader();writer.writerows(rows)
(ROOT / "license-review.json").write_text(json.dumps({"checked_utc":"2026-10-02","method":"official fixed-v1 abstract license links + arXiv/CC primary license pages + first-page notice inventory", "papers":notices},ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
summary = {"two_column_candidate_papers":sum(bool(p["two_column_candidate_pages"]) for p in baseline["papers"]),
           "equation_candidate_papers":sum(bool(p["equation_candidate_pages"]) for p in baseline["papers"]),
           "figure_reference_papers":sum(bool(p["figure_reference_pages"]) for p in baseline["papers"]),
           "table_reference_papers":sum(bool(p["table_reference_pages"]) for p in baseline["papers"]),
           "long_ge20_page_papers":sum(p["long_document_ge20_pages"] for p in baseline["papers"]),
           "cross_page_reference_candidate_papers":sum(bool(r["candidate_reference_label"]) for r in rows),
           "visual_spot_checks":[{"paper":"P07","pages":[1,2],"confirmed":"dual columns; Figure 1 on p1, reference on p2; chart and diagram"},
                                 {"paper":"P10","pages":[2],"confirmed":"dual columns and equations"},
                                 {"paper":"P02","pages":[4,5],"confirmed":"dual columns, equations, experimental conditions, Table 1 and retrieval curve"}],
           "independent_human_ground_truth":False,"real_readers_completed":0,
           "scope":"format inventory and assistant visual spot checks, not independent accuracy or UI acceptance"}
(ROOT / "coverage-baseline.json").write_text(json.dumps(summary,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
allowlist = [
    ".gitignore", "README.md", "anchors-machine.json", "anchors-review.csv",
    "build_baseline.py", "build_review_pack.py", "corpus-lock.json", "corpus-manifest.json",
    "coverage-baseline.json", "create_scan_fixture.py", "cross-page-review.csv",
    "download_public_corpus.py", "extraction-baseline.json", "facts-review.csv",
    "license-review.json", "pdfjs-baseline.json", "release-allowlist.json", "requirements.txt",
    "scan-baseline.json", "verify_quality.py", "write_quality_report.py", "基线报告.md",
]
missing = [name for name in allowlist if not (ROOT / name).is_file()]
if missing:
    raise RuntimeError(f"Release metadata missing: {', '.join(missing)}")
(ROOT / "release-allowlist.json").write_text(json.dumps({
    "policy": "metadata/scripts/summary/review templates only; no original PDFs, quoted text, full text, renders, logs or personal reader feedback",
    "files": allowlist,
    "project_test_files": ["tests/quality/real-corpus.test.mjs", "tests/quality/test_real_corpus.py"],
    "excluded_directory_patterns": ["local-pdfs/**", "local-extracts/**", "local-renders/**", "local-generated/**", "local-results/**", "__pycache__/**"],
    "excluded_file_patterns": ["test-results.json", "*.tmp"],
}, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
print(f"Prepared {len(rows)} cross-page review tasks and release allowlist (no PDFs).")
