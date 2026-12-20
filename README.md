# Paper Workbench · 研读

### A local desktop workspace for evidence-based paper reading and comparison

**Read original PDFs, keep conclusions linked to their sources, compare a growing paper collection under explicit research conditions, and build resumable review drafts. Your library stays on your computer; offline reading is the default and model requests start when you choose them.**

English | [中文](README_ZH.md)

[Quick Start](#quick-start) · [Features](#features) · [Usage](#usage) · [Current Scope](#current-scope) · [Data and Model Requests](#data-and-model-requests)

![Original-page PDF reading with an evidence sidebar](docs/images/reader.png)

*Actual version 0.2.0 interface with original synthetic demonstration PDFs. The interface is currently in Chinese.*

## Features

Version 0.2.0 adds full-text and tag filtering, arbitrary subsets, original-source Q&A, resumable global reviews, partial refresh, and credential-free backups to the original reading and comparison workflow.

- **Read, search, and collect evidence:** import local PDFs with content deduplication, search extracted full text, return to matching pages, select text or a figure region, and save local PNG crops. Keep the original passage, model assistance, and your final wording separate, with conditions and revision history.
- **Choose a precise comparison scope:** filter the library by title, tags, or parsed text; associate a paper with multiple projects; select a whole project, any subset across pages, or newly added papers. Each task freezes its paper list, question, filters, grouping rules, revisions, and original sources.
- **Ask questions with original citations:** confirm the material sent for evidence Q&A or symbol explanation, then inspect answers, background knowledge, quoted sources, usage, and a separate question history. Citation validity is checked structurally; source support still needs your review.
- **Build a review from groups to a global draft:** group papers by topic, dataset, metric, and experimental condition, split work by capacity, and recursively merge the results. Checkpoints preserve progress through pauses, budgets, failures, and app restarts.
- **Refresh affected work and retain your writing:** create a new snapshot after evidence or scope changes, reuse unchanged valid fields, and recompute affected parts. A changed research question refreshes every model-extracted field. Saved manual drafts take priority in Markdown exports; history and the old task denominator remain available.
- **Track uncertainty and back up locally:** retain estimated budget reservations for requests with unknown cost, commit extraction receipts and checkpoints atomically, and export a consistent library backup without model credentials.

![A research project showing field coverage and the evidence comparison matrix](docs/images/comparison.png)

*Comparison screen using synthetic demonstration material.*

## Quick Start

This repository distributes **v0.2.0 source code**. Follow the commands below to run it or create a local Windows build. Engineering checks have been recorded, while independent human quality acceptance remains pending; see [Current Scope](#current-scope).

### Run from source

Use **Windows** and **Node.js 24.15.0 or later**. Windows is the exercised desktop platform; other platforms have not been validated. After cloning or extracting the source, run these commands in the project directory:

```powershell
npm ci
npm run dev
```

The first `npm run dev` may download Electron 44 after the renderer builds successfully. A failed build stops before resolving the Electron runtime. Dependency installation and the first launch therefore require network access. Local reading needs no development web server, model service, or API key.

The locked Electron runtime is **44.9.1**, which includes the [mitigation for compromised eMudhra intermediate certificates](https://github.com/electron/electron/security/advisories/GHSA-jr5w-w6x2-84p9). This protects both Chromium networking and Node.js TLS requests used by remote model services. Rebuild existing desktop packages to include the updated runtime.

`dev` builds the renderer and launches the desktop window. Close the window and run it again after changing source files. Once a renderer build exists, `npm start` opens it.

### Build a local Windows application

```powershell
node node_modules/electron/install.js
npm run package
```

The first command explicitly ensures that the runtime exists, including when packaging before the first launch. Packaging creates `release/v2/win-unpacked/`. Close an older running copy, then double-click [`启动阅读器.cmd`](启动阅读器.cmd) in the project root, or launch `release/v2/win-unpacked/论文AI阅读器.exe`. The launcher prefers the v2 directory and falls back to the older build directory only if the v2 executable is absent.

Keep the entire `win-unpacked` folder, its resources, and third-party license files when moving your build. The built app contains Electron and does not require Node.js on the machine where it runs. The local Windows build is currently unsigned.

## Usage

1. Open **我的文献库** (My library) and import one or more PDFs. The app saves local copies, deduplicates identical contents, and leaves your originals unchanged. Edit titles and tags, or filter by title, tags, and parsed full text.
2. Open a paper, zoom its original pages, use physical page numbers or full-text search, and follow a result to its page. Printed page labels are displayed separately when the PDF supplies them. If a region cannot be located uniquely, the app shows a fallback instead of guessing a highlight.
3. Select text or drag a region around a formula, figure, or table. Save an evidence card with its original passage, conclusion, experimental conditions, and one of five fields: research question, method, dataset, result, or limitation. Record units and metric definitions for numerical claims, then confirm the evidence for local comparison. Model answers do not automatically become your final wording.
4. Create a project with a research question and add papers. Set its grouping rules and each paper's topic, dataset, metric, and conditions. Missing information stays missing; it is not filled with zero.
5. Choose the entire project, a cross-page subset, all matches for the current filter, or an incremental scope. Check the paper list and rules before starting. In the default local mode, comparison uses confirmed manual evidence and needs no API key. Inspect supported, not reported, and insufficient fields, together with completed, failed, and unprocessed counts.
6. Follow source links in the matrix, check gaps and conflicts, and save your review draft. Markdown export includes scope, field states, grouping, original sources, printed page labels, and revision status. Basic BibTeX entries use local titles; authors, year, DOI, and other bibliographic details need manual completion.

Try the workflow with [`tests/fixtures/retrieval-study-1.pdf`](tests/fixtures/retrieval-study-1.pdf). PDFs in `tests/fixtures/` are original synthetic regression material, not published papers.

The library and projects have no fixed paper-count cap. Forty items per page is a browsing setting. Pagination and papers added later do not change an existing task's denominator. Incremental comparisons include only papers that have never appeared in a previous task's scope for that project; unfinished earlier tasks can be resumed separately. Practical capacity depends on memory, disk space, model capacity, and budget.

### Optional model workflows

In **模型设置** (Model settings), configure a Chat Completions-compatible endpoint and the service's actual model identifier. Remote services use HTTPS; a local service may use an HTTP loopback address such as `http://127.0.0.1:1234/v1`. Compatible local services may use an empty key. The app includes no model weights and does not start a model service for you.

- Selection translation and explanation use the selected original text. Evidence Q&A and symbol explanation show the sending scope and ask for confirmation for that request. With a text selection, Q&A sends only that selection, page information, and the question. Without one, it retrieves up to 12,000 characters of original snippets from the paper's parsed text; this may miss relevant evidence and does not establish whole-paper coverage.
- After you confirm a model comparison, all extractable text chunks in its frozen paper scope enter per-paper extraction. Results retain facts, units, conditions, and original source identifiers. Different datasets, metrics, hardware, or experimental conditions should not be directly ranked.
- A global review starts with rule-based groups, creates capacity-sized leaf steps, and recursively merges them. It retrieves original source passages for synthesis and stores checkpoints, attempts, and costs. A global draft is saved only when all necessary steps finish. Pause, resume, and restart recovery preserve completed steps.
- Evidence, parsing, project membership, or grouping changes mark affected fields, sources, and review scope. Confirming a refresh creates a child snapshot and reuses unchanged valid results. Changing the research question re-extracts all model fields; changing only grouping rules can reuse valid extracted facts. Old results cannot overwrite revised work.

Model drafts are separate history versions and do not overwrite unsaved manual edits. Once you save a manual draft, export prefers that draft. A paused review can export saved partial checkpoints, explicitly marked as an unfinished global review.

## Current Scope

| Area | Version 0.2.0 and its limits |
| --- | --- |
| Reading | Original PDF pages, zoom, reading-position recovery, physical/printed page labels, full-text search, text/region selection, and local PNG crops. No built-in OCR, dedicated formula proof, chart-value recognition, or translated full-page reflow. |
| Library and comparison | Title/tag/parsed-text filtering, multiple project associations, five-field matrices, whole-project/subset/incremental scopes, and rule-based grouping. Missing conditions, incompatible results, and conflicts remain visible. |
| Q&A | Confirmed original snippets, source citations, symbol explanation, and separate history. No-selection retrieval is limited to 12,000 characters and is not a semantic recall or answer-quality guarantee. |
| Reviews and revisions | Checkpointed group-to-global synthesis, pause/resume, field-level refresh, and preserved snapshots and manual drafts. Reuse and source checks do not replace factual review. |
| Integrations | User-configured Chat Completions-compatible services. Zotero synchronization and richer OCR/document parsing remain future work; Docling is not integrated. |

**A valid source identifier does not prove that the original text supports a claim.** Check factual, numerical, mathematical, and cross-page statements against the PDF. Scanned or textless pages can be viewed, cropped, and recorded manually; empty text does not become a supported model conclusion. Complex columns, formula characters, table structure, and cross-page context require direct inspection.

### Validation boundary

The v0.2.0 [engineering acceptance record](docs/验收.md) reports **139 unit/integration checks**, **10 real desktop flows**, and **2 additional launcher/persistence retests of the final local package**, plus type checking and the production build. Desktop checks use real Electron, PDF.js, and SQLite, with synthetic PDFs, substituted file dialogs, and a deterministic local HTTP model service. They validate engineering behavior and recovery, not paid-provider accuracy. The recorded **8 quality checks** validate sample, extraction, source, and geometry structure.

A real RAG/retrieval-cost baseline contains **20 public papers**, fixed to versions and SHA-256 hashes: **12 development papers and 8 locked papers, totaling 343 pages**. File, page-count, extraction, and source-structure checks are complete. Independent pre-labeling and application testing of **100 location anchors**, semantic review of **100 key facts**, and tasks completed by **at least three real readers (currently 0/3)** remain pending. No 95% location accuracy, model accuracy, usability gain, or full proposal acceptance is claimed. See the [quality acceptance tasks](docs/质量验收.md).

Synthetic 3/10/50/100-paper queues and 1,000 metadata records are engineering test points, not real-paper model throughput benchmarks or paper-count limits. No real paid model service or users' private papers or keys were used for this evaluation.

## Data and Model Requests

Local importing, reading, search, crops, tags, manual evidence, local comparison, and manual writing work offline. Active model operations send data to the service you configure:

| Action | Data sent to the configured service |
| --- | --- |
| Selection translation or explanation | Selected original text and its purpose |
| Evidence Q&A or symbol explanation | Confirmed original snippets, page information, question, and purpose |
| Model field extraction | Extractable full text within the frozen scope, in per-paper chunks |
| Global review | Fields, conditions, original source identifiers and retrieved passages, and intermediate model paragraphs |

The PDF binary and evidence crops themselves are not uploaded. A local model request goes to the local service; any further forwarding depends on that service's own configuration.

Input/output prices are user-entered USD per million tokens, used for estimates and recorded amounts calculated from returned usage. **These amounts are not supplier bills or official live prices; a zero rate does not mean the service is free.** Missing reliable usage, timeouts, or lost results retain unknown cost/result status instead of being treated as zero.

Budgets check work before dispatch; already sent requests may still charge, and actual usage may exceed the estimate. Pause or cancellation cannot retract an in-flight request. Unknown attempts retain their estimated budget reservation even after a later successful retry. Ordinary recovery does not resend them; explicitly accepting possible duplicate charges also does not bypass the budget. When an old unknown attempt has no verifiable estimate, processing pauses conservatively. Extraction receipts and task checkpoints commit together in SQLite so a failed commit cannot leave a charged receipt without its saved checkpoint.

Remote API keys are encrypted using Windows system facilities and read only by the main process. If encryption is unavailable, saving a key is refused instead of falling back to plaintext. Settings show whether a key is saved without displaying it again.

The renderer uses sandboxing and context isolation. It has no Node.js access, arbitrary file-path reading, or direct network request capability. Fixed IPC endpoints validate parameters, window identity, and document IDs in the main process.

## Backup and Recovery

Model settings show the actual data directory. `research.db` stores evidence, projects, tasks, Q&A, and drafts; `documents/` stores imported PDF copies.

Use **导出本地备份** (Export local backup) and choose a folder outside the data directory. It creates a consistent SQLite snapshot, copies PDFs listed in that snapshot, and writes `backup.json` with `credentials:false`. Evidence, task/review checkpoints, and drafts are included; model credentials are excluded. A backup contains your papers and work, so store it according to your material permissions.

To restore manually, exit the app and ensure its processes have ended, retain a backup of current data, then copy only `research.db` and `documents/` into a new empty data directory. Do not copy credentials or mix in old database auxiliary files. Set `PAPER_DATA_DIR` to that directory, start the app, check your work, and configure model keys again. There is currently no one-click restore.

**导出脱敏诊断** (Export redacted diagnostics) records version, platform, hardware, task state, token usage, and known/unknown cost attempts without source text, keys, or personal paths. Sharing is your choice. The [engineering acceptance record](docs/验收.md) describes backup validation and the remaining real-reader recovery exercise.

## Development

```powershell
node node_modules/electron/install.js
npm test
npm run typecheck
npm run build
npm run package
npm run test:e2e
```

Run `npm ci` first if dependencies are not installed. Packaging is needed for the launcher and packaged-app flows. If a development sandbox token prevents Chromium from launching, run desktop tests from an ordinary Windows user terminal; the application's own sandbox remains enabled.

Tests use local HTTP fixtures, including IPv6 loopback. If a host proxy intercepts these requests, set `NODE_USE_ENV_PROXY=0` for the test process; no external model service is required.

The synthetic PDF fixtures are checked out without text line-ending conversion; their binary offsets must remain intact on Windows as well as other platforms.

`PAPER_DATA_DIR` selects an isolated app data directory, and `PAPER_START_HIDDEN=1` hides the window for testing. Python and ReportLab are needed only to regenerate the synthetic PDF fixtures with `python tests/fixtures/make_sample.py`, not to run the app. The quality checks have separate prerequisites and locally cached public samples; see [Quality acceptance](docs/质量验收.md).

| Path | Purpose |
| --- | --- |
| `src/` | React/TypeScript interface and PDF.js rendering |
| `desktop/` | Electron main/preload processes, SQLite store, model adapter, and task/review workflows |
| `scripts/dev.mjs` | Build-and-launch development entry |
| `tests/` | Unit, desktop, and quality checks with synthetic fixtures |
| `docs/images/` | Actual interface screenshots with demonstration data |

## Documentation

- [Engineering acceptance](docs/验收.md): implemented behavior, recorded checks, backup rules, and validation limits.
- [Quality acceptance](docs/质量验收.md): the real-paper baseline and independent anchor, fact, and reader tasks.
- [Dependencies and licenses](docs/依赖与许可证.md): dependency licenses and local build distribution requirements.
- [Design references](docs/设计参考.md): public project references and the product choices drawn from them.

## References and License

The reading and workspace design draws on public projects including [Open Paper](https://github.com/khoj-ai/openpaper), [Hana Paper Reader](https://github.com/TheEarlyWinter/hana-paper-reader), [ChatPDF-Pro](https://github.com/juyou4/ChatPDF-Pro), and [Trace Research Paper Studio](https://github.com/Ahmet-Ruchan/trace-research-paper-studio). Their source code has not been copied into this project. [PDF.js](https://github.com/mozilla/pdf.js) is an actual dependency under Apache-2.0. [Docling](https://github.com/docling-project/docling) is a possible future parsing route and is not integrated in this version.

Maintained by [cloudwallker](https://github.com/cloudwallker). No project license file has been selected for this source publication. Dependencies retain their own licenses; code licenses do not grant redistribution rights for paper PDFs.

## Interface

A local paper reading and comparison workspace with readable evidence panels, clear keyboard focus, and layouts that adapt to smaller windows.

BibTeX exports preserve separate entries when document identifiers normalize to the same citation key. Repeated exports in the same order produce identical keys.

BibTeX also distinguishes IDs that differ only in letter case. Titles are treated as plain text. Symbols such as `%`, `&` and `_` receive TeX escapes, braces and backslashes remain printable, and line breaks become spaces.

In the Markdown comparison table, select a source ID to jump to its snapshot in the same file. Repeated references share one target. Missing snapshots still display a review warning. Readers that strip HTML anchors can use text search for the same ID.

Use **清除筛选** in the library or **清除项目筛选** within a project to clear its title, tag and full-text filters together and return to page one.

## Match comparison papers to references

The Markdown export includes a **BibTeX 引用键** list pairing each title with its citation key. Export BibTeX for the same task to reuse those keys. Entries that normalize to the same key are numbered in document order. Reordering the collection can change those suffixes.

## Find papers that still need evidence

Use **暂无确认的证据** in the library to find papers with no confirmed evidence or **已有确认的证据** to review those with confirmed records. Deleted and unconfirmed records do not qualify. Combine either filter with title, tag or full-text search. Select the same button again to clear it.

Both buttons show counts across all pages for the current title, tag and full-text filters. Selecting one group keeps the other count visible. A paper with several confirmed records counts once. Removing its last confirmed record moves it back to the group awaiting evidence.
