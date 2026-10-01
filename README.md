# Paper Workbench · 研读

### A local desktop workspace for evidence-based paper reading and comparison

**Read PDFs in their original layout, keep conclusions linked to page evidence, and turn a growing paper collection into a comparison matrix and editable review drafts. Your library stays on your computer; model requests start when you choose them.**

English | [中文](README_ZH.md)

[Quick Start](#quick-start) · [Features](#features) · [Usage](#usage) · [Current Scope](#current-scope) · [Data and Model Requests](#data-and-model-requests)

![Original-page PDF reading with an evidence sidebar](docs/images/reader.png)

*Actual version 0.1.0 interface with original synthetic test PDFs. The interface is currently in Chinese.*

## Features

- **Read and record evidence:** import multiple local PDFs with content deduplication, zoom original pages, restore the last page, select text or a figure region, and save conclusions with experimental conditions and revision history.
- **Compare papers around a research question:** associate papers with multiple projects and compare five fields—research question, method, dataset, result, and limitation—using confirmed local evidence or optional model extraction.
- **Keep scope and coverage visible:** a task freezes its full paper list, question, document revisions, and source text. Coverage reports supported, not reported, and insufficient fields against the complete snapshot.
- **Continue extraction work:** per-paper and per-chunk checkpoints, budget pauses, failed-item retries, and explicit treatment of requests with unknown cost help preserve task progress.
- **Write and export:** edit review drafts, save draft versions, export a source-linked Markdown matrix and draft, and generate basic BibTeX entries for manual completion.

![A research project showing field coverage and the evidence comparison matrix](docs/images/comparison.png)

*Comparison screen using synthetic demonstration material. Example results do not establish research or model performance.*

## Quick Start

Version **0.1.0** is a runnable first build. Some planned first-version capabilities remain unfinished; see [Current Scope](#current-scope). This repository publishes source code. No prebuilt application or GitHub Release is included.

### Run from source

Use **Windows** and **Node.js 24.15.0 or later**. Windows is the currently exercised desktop platform; other platforms have not been validated. After cloning or extracting the source, run these commands in the project directory:

```powershell
npm ci
npm run dev
```

Electron 44 installs its runtime lazily: the first `npm run dev` may download the Electron binary when importing the package. Installation and the first launch therefore require network access. The app itself reads local PDFs without a development web server.

`dev` builds the renderer and launches the desktop window. Close the window and run it again after changing source files. Once a renderer build exists, `npm start` opens it.

### Build a local Windows application

```powershell
node node_modules/electron/install.js
npm run package
```

The first command explicitly ensures that the runtime exists, including when packaging before the first launch. Packaging creates `release/win-unpacked/`. You can then double-click [`启动阅读器.cmd`](启动阅读器.cmd) in the project root, or launch `release/win-unpacked/论文AI阅读器.exe`. Keep the entire `win-unpacked` folder when moving the built app. The built app contains Electron and does not require Node.js on the machine where it runs.

## Usage

1. Open **我的文献库** (My library) and import one or more PDFs. Identical file contents are deduplicated.
2. Open a paper, select text or drag a region around a figure or table, and save an evidence card in the sidebar. Record the conclusion, comparison field, and experimental conditions; confirm the evidence before using it in local comparisons.
3. Create a research project, add papers, and start a comparison. The default local mode uses confirmed evidence and needs no API key.
4. Follow the source links in the evidence matrix to check the original material. Edit and save the review draft, then export Markdown. BibTeX entries contain local titles; fill in authors, year, DOI, and other bibliographic details yourself.
5. For selection translation/explanation or model extraction, configure a Chat Completions-compatible service and model in **模型设置** (Model settings). Enter input/output prices in USD per million tokens. A default zero price does not mean the service is free.

You can try the workflow with [`tests/fixtures/retrieval-study-1.pdf`](tests/fixtures/retrieval-study-1.pdf). All PDFs in `tests/fixtures/` are original synthetic regression material, not published papers.

The library and projects have no fixed paper-count cap. Forty items per page is a browsing setting. Pagination and papers added later do not change an existing task's denominator. Incremental comparisons include only papers that have never appeared in a previous task's scope for that project; unfinished earlier tasks can be resumed separately. Available memory, disk space, model capacity, and budget still limit practical processing.

## Current Scope

| Area | Version 0.1.0 |
| --- | --- |
| Reading | Original PDF pages, zoom, page restoration, text/region selection. No PDF full-text search, custom evidence Q&A, built-in OCR, dedicated formula reasoning, or chart-value recognition. Library search is title-based. |
| Projects and comparison | Multiple project associations and five-field evidence matrices. Whole-project and newly added-paper scopes are available; arbitrary paper subsets and project tags are not. Dataset sorting is available; thematic, metric, and experimental-condition grouping is not implemented. |
| Drafts | Editable drafts, saved versions, and optional model drafts in separate capacity-based groups. No cross-group global review synthesis or automatic continuation of draft generation. Manual drafts are preserved. |
| Revisions | Evidence revision history and conservative document-level marking of affected historical tasks as needing review. No field-level automatic partial refresh. |
| Integrations | User-configured Chat Completions-compatible providers. Zotero synchronization, built-in OCR, and richer document parsing are future work. |

Model extraction preserves individual facts, their conditions, and source identifiers. Source identifiers are checked structurally; **a valid identifier does not prove that the source supports the claim**. Read the cited text and check factual and mathematical statements yourself. Results with different datasets, metrics, or experimental conditions should not be directly ranked.

All extractable text chunks of long documents enter the task. Model context limits, accuracy, and fees depend on the configured service. Cancellation cannot retract requests already sent. Budget limits are estimates checked before dispatch; actual usage can exceed them.

### Validation boundary

The engineering regression suite uses synthetic PDFs and a deterministic local model service. It covers task persistence, scope snapshots, source handling, UI flows, security boundaries, and recovery behavior. A 137-document synthetic task exercises task scope and coverage; it is not a real-paper quality or throughput benchmark.

There has been no accuracy evaluation against real paid services or users' real paper collections. Planned quality acceptance with 20 legally usable papers, 100 pre-labeled anchors and factual checks, and at least three target readers completing real tasks remains outstanding. This first build does not claim completion of every planned first-version requirement.

## Data and Model Requests

**模型设置** shows the actual data directory. Imported PDF copies, the SQLite database, evidence, tasks, drafts, and request-state records live there. To back up the library, close the app and copy the complete directory.

Remote API keys are encrypted through the Windows system credential facility and read only by the main process. If encryption is unavailable, saving a key is refused rather than falling back to plaintext. Compatible local services may use an empty key. Saved keys are not shown again in the settings form.

| Action | Data sent to the configured service |
| --- | --- |
| Local reading, evidence editing, or local comparison | None |
| Selection translation or explanation | The selected text |
| Confirmed model extraction task | Extractable full text of the selected papers, sent in batches |
| Confirmed model draft request | Supported fields, their conditions, and source identifiers |

The PDF binary itself is not uploaded. Requests whose cost/result is unknown are not automatically resent by ordinary recovery; a separate choice is required to accept possible duplicate charges.

The renderer uses sandboxing and context isolation. It has no Node.js access, arbitrary file-path reading, or direct network request capability. Fixed IPC endpoints validate parameters, window identity, and document IDs in the main process.

## Development

```powershell
node node_modules/electron/install.js
npm test
npm run typecheck
npm run build
npm run package
npm run test:e2e
```

Run `npm ci` first if dependencies are not installed. The unit suite contains 86 tests and the end-to-end suite contains 4 tests. The packaged-launcher test requires `npm run package`; it is skipped when the packaged application does not exist. End-to-end tests use real Electron, PDF.js, and SQLite, replacing only operating-system file dialogs and synthetic test inputs. Run them from an ordinary Windows user terminal if a development sandbox token prevents Chromium from launching; the application's own sandbox remains enabled.

`PAPER_DATA_DIR` selects an isolated app data directory, and `PAPER_START_HIDDEN=1` hides the window for testing. To regenerate the checked-in synthetic PDF fixtures, install Python and ReportLab, then run `python tests/fixtures/make_sample.py`; Python is not needed to run the app.

| Path | Purpose |
| --- | --- |
| `src/` | React/TypeScript interface and PDF.js rendering |
| `desktop/` | Electron main/preload processes, SQLite store, model adapter, and serial task queue |
| `scripts/dev.mjs` | Build-and-launch development entry |
| `tests/` | Unit tests, end-to-end tests, and synthetic PDF fixtures |
| `docs/images/` | Actual interface screenshots with demonstration data |
| [Design references](docs/设计参考.md) | Public project references and the product choices drawn from them |

## References and License

The reading and workspace design draws on public projects including [Open Paper](https://github.com/khoj-ai/openpaper), [Hana Paper Reader](https://github.com/TheEarlyWinter/hana-paper-reader), [ChatPDF-Pro](https://github.com/juyou4/ChatPDF-Pro), and [Trace Research Paper Studio](https://github.com/Ahmet-Ruchan/trace-research-paper-studio). Their source code has not been copied into this project. [PDF.js](https://github.com/mozilla/pdf.js) is an actual dependency under Apache-2.0. [Docling](https://github.com/docling-project/docling) is a possible future parsing route and is not integrated in this version.

No project license file has been selected for this source publication. Dependencies retain their own licenses.
