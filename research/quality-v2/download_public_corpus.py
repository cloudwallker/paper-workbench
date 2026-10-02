"""Download only the 20 allowlisted, author-uploaded public arXiv versions.

Local PDFs and extracted text are not release artifacts. No API or credentials.
"""
from __future__ import annotations
import hashlib
import html
import json
import re
import time
import urllib.request
import urllib.error
from urllib.parse import urlparse
from pathlib import Path
from html.parser import HTMLParser

ROOT = Path(__file__).resolve().parent
PAPERS = [
    ("2005.11401", "RAG", "dev", "生成与检索基础"),
    ("2004.04906", "DPR", "dev", "密集检索与召回"),
    ("2002.08909", "REALM", "dev", "预训练检索"),
    ("2007.01282", "FiD", "dev", "检索片段数与生成成本"),
    ("2112.04426", "RETRO", "dev", "索引规模与模型参数"),
    ("2208.03299", "Atlas", "dev", "少样本检索与索引更新"),
    ("2004.12832", "ColBERT", "dev", "后期交互与查询开销"),
    ("2112.01488", "ColBERTv2", "dev", "残差压缩与索引体积"),
    ("2104.06967", "TAS-B", "dev", "高效检索训练"),
    ("2107.05720", "SPLADE", "dev", "稀疏表示与第一阶段检索"),
    ("2212.10496", "HyDE", "dev", "无标注检索及生成额外成本"),
    ("2305.06983", "FLARE", "dev", "主动检索与调用次数"),
    ("2212.10509", "IRCoT", "locked", "多步检索与推理"),
    ("2301.12652", "REPLUG", "locked", "黑盒模型检索增强"),
    ("2310.11511", "Self-RAG", "locked", "自反思及按需检索"),
    ("2307.03172", "Lost in the Middle", "locked", "长上下文证据位置"),
    ("2403.14403", "Adaptive-RAG", "locked", "自适应检索策略"),
    ("2405.14831", "HippoRAG", "locked", "知识图谱与多跳检索"),
    ("2406.15319", "LongRAG", "locked", "长检索单元"),
    ("2408.04259", "EfficientRAG", "locked", "高效多跳检索"),
]

class Metadata(HTMLParser):
    def __init__(self):
        super().__init__()
        self.meta = {}
        self.licenses = []
    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "meta" and a.get("name", "").startswith("citation_"):
            self.meta.setdefault(a["name"], []).append(a.get("content", ""))
        if tag == "a" and ("creativecommons.org" in a.get("href", "") or "/licenses/" in a.get("href", "")):
            self.licenses.append(a["href"])

def fetch(url):
    if not re.fullmatch(r"https://arxiv\.org/(abs|pdf)/\d{4}\.\d{4,5}v1", url):
        raise ValueError("URL outside strict public-paper allowlist")
    errors = []
    for variant in [url, url+"?download=1", url.replace("arxiv.org/", "export.arxiv.org/")]:
        try:
            req = urllib.request.Request(variant, headers={"User-Agent": "PaperReader-Local-Quality-Baseline/2.0"})
            with urllib.request.urlopen(req, timeout=60) as resp:
                if urlparse(resp.url).hostname not in {"arxiv.org", "www.arxiv.org", "export.arxiv.org"}:
                    raise ValueError("Unapproved redirect")
                data = resp.read(80 * 1024 * 1024 + 1)
                if len(data) > 80 * 1024 * 1024:
                    raise ValueError("Over size limit")
                if "/pdf/" in url and (not data.startswith(b"%PDF") or b"%%EOF" not in data[-2048:]):
                    raise ValueError("Partial or malformed PDF")
                return data
        except (urllib.error.URLError, ValueError) as exc:
            errors.append(f"{type(exc).__name__}:{getattr(exc,'code','invalid_or_unavailable')}")
            time.sleep(3.1)
    raise ValueError("; ".join(errors))

def main():
    (ROOT / "local-pdfs").mkdir(parents=True, exist_ok=True)
    manifest_path = ROOT / "corpus-manifest.json"
    prior = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {"papers": []}
    seen = {p["arxiv_id"]: p for p in prior["papers"]}
    papers = []
    for i, (arxiv_id, short, split, topic) in enumerate(PAPERS, 1):
        pdf_path = ROOT / "local-pdfs" / f"{arxiv_id}v1.pdf"
        if arxiv_id in seen and seen[arxiv_id].get("status")=="downloaded" and pdf_path.exists():
            cached = pdf_path.read_bytes()
            if hashlib.sha256(cached).hexdigest() != seen[arxiv_id]["sha256"]:
                raise RuntimeError(f"Cached fixed-v1 fingerprint mismatch: P{i:02d}")
            if b"%%EOF" in cached[-2048:]:
                papers.append(seen[arxiv_id])
                print(f"cached {i:02d}/20 {short}", flush=True)
                continue
        abs_url = f"https://arxiv.org/abs/{arxiv_id}v1"
        pdf_url = f"https://arxiv.org/pdf/{arxiv_id}v1"
        p = {"id": f"P{i:02d}", "arxiv_id": arxiv_id, "version": "v1", "short_name": short,
             "split": split, "topic": topic, "source_url": abs_url, "pdf_url": pdf_url,
             "source_kind": "author-uploaded arXiv preprint", "checked_utc": "2026-10-02",
             "redistribute_pdf_in_source_release": False,
             "use_scope": "public access; local personal quality test only; no PDF redistribution"}
        try:
            source = fetch(abs_url).decode("utf-8")
            meta = Metadata()
            meta.feed(source)
            p["title"] = html.unescape(meta.meta.get("citation_title", [short])[0])
            p["authors"] = meta.meta.get("citation_author", [])
            p["license_url"] = meta.licenses[0] if meta.licenses else None
            p["license_verification"] = "official version-specific abstract page link" if meta.licenses else "unresolved; no redistribution"
            time.sleep(3.1)
            data = fetch(pdf_url)
            if not data.startswith(b"%PDF"):
                raise ValueError("Not a PDF")
            if arxiv_id in seen and seen[arxiv_id].get("sha256") and hashlib.sha256(data).hexdigest() != seen[arxiv_id]["sha256"]:
                raise ValueError("Downloaded fixed-v1 fingerprint mismatch; keep the existing corpus lock")
            pdf_path.write_bytes(data)
            p.update(status="downloaded", bytes=len(data), sha256=hashlib.sha256(data).hexdigest(),
                     local_pdf=f"local-pdfs/{arxiv_id}v1.pdf")
            print(f"downloaded {i:02d}/20 {short} {len(data)} bytes", flush=True)
        except Exception as exc:
            p.update(status="download_failed", error=type(exc).__name__, detail=str(exc)[:250])
            print(f"failed {i:02d}/20 {short}: {type(exc).__name__}: {str(exc)[:180]}", flush=True)
        papers.append(p)
        manifest_path.write_text(json.dumps({"schema_version": 2, "research_question": "RAG方法如何降低检索成本；区分索引、查询、生成及多跳调用成本", "locked_policy": "8 papers reserved from tuning; only inventory/format baselines permitted before independent annotation", "papers": papers}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        time.sleep(3.1)
    print(f"RESULT {sum(p['status']=='downloaded' for p in papers)}/20 PDFs", flush=True)

if __name__ == "__main__":
    main()
