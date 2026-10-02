# 第二版真实论文质量基线

公开元数据、结构统计和独立评审模板，用来研究 RAG 方法如何降低检索成本。索引构建与体积、查询延迟、生成 token、检索／LLM 调用次数和实验条件需分别核对，不同口径不能自动排名。

20 篇作者上传的公开 arXiv 论文，各固定 v1；P01–P12 为开发集，P13–P20 为锁定集。`corpus-manifest.json` 保留公开作者署名、来源、版本、许可链接、SHA-256 和尺寸；`corpus-lock.json` 固定分组和指纹。锁定集仅允许完整性、文本层、页码和格式盘点，不得用其标签调参。

仓库包含 `release-allowlist.json` 所列的 22 个质量文件及其中列出的 2 个项目测试文件。任何论文 PDF、全文、原文提示词、裁图、个人反馈和执行日志均不分发；公开访问不代表第三方可再分发，代码许可不能授权论文 PDF。需要的原始材料在复现者自己的 `local-*` 缓存中生成，并由本目录 `.gitignore` 排除。

`anchors-machine.json` 的 100 个 ID／页码／矩形用于几何检查，`anchors-review.csv` 的 100 条与 `facts-review.csv` 的 100 条是待评审任务；事实的数字、单位、否定、条件各 25 条。公开版 `candidate_cue` 留空，不包含真实原文。页码和矩形由提取器辅助产生，不是独立人工真值；使用原 PDF 及重新生成的本地 `local-extracts/anchor-contexts.json`、`fact-contexts.json` 才能进行独立人工语义评审。

原始完整本地基线记录 Python 5 项、Node 3 项全部通过；这只是结构、提取与几何结果。公开克隆尚无 `local-pdfs`／`local-generated` 时，Python 仅执行 3 项结构检查、跳过 2 项，Node 仅执行 1 项几何检查、跳过 2 项。只有对应缓存目录完全不存在才跳过；目录已存在时，缺文件、错误指纹或解析失败会报错。零退出码不能把跳过的检查算作已通过。

独立人工定位准确率、关键事实语义准确率均为 pending，人工答案尚未冻结，真实读者反馈为 0/3。必须先独立预标注并冻结答案，再用应用输出评分；几何往返不是 95% 定位验收。人工检查和目标读者任务见 [质量验收说明](../../docs/质量验收.md)。

## 本地复现

使用 Python 3.12 或以上（原始记录为 3.12.14）及符合项目 `package.json` engines 的 PATH Node.js。在项目根安装项目依赖和固定的 Python 依赖：

```sh
npm ci
python -m pip install -r research/quality-v2/requirements.txt
```

完整材料默认不在仓库，需要联网从白名单官方来源重新下载；以下命令均从项目根运行，不调用模型：

```sh
python research/quality-v2/download_public_corpus.py
python research/quality-v2/build_baseline.py
python research/quality-v2/create_scan_fixture.py
python research/quality-v2/build_review_pack.py
python research/quality-v2/verify_quality.py
python research/quality-v2/write_quality_report.py
```

下载后须保持 `corpus-lock.json` 所记录的固定 v1 指纹。验证输出中的 skip 必须为 0，才能确认本机完整自动检查已执行。提取／扫描测试依赖本地 PDF 和自建扫描材料；提取和评审包构建依赖 `pdfplumber`、`pypdf`；扫描生成依赖 Pillow、reportlab。脚本使用当前 Python 与 PATH Node，不依赖 Codex 或个人安装路径；扫描字体使用 Pillow 自带字体。

`verify_quality.py` 仅将执行日志保存至忽略的 `local-results/quality-test-results.json`。`write_quality_report.py` 从摘要统计生成本目录报告，报告中的原始完整基线记录不等于本机这次运行。构建会覆盖未填模板；开始人工标注后，应保存独立副本并冻结 SHA，不能用重新生成的候选代替已冻结答案。

English: This directory publishes metadata, structural summaries and unlabelled review templates for 20 fixed-v1 arXiv papers. It does not redistribute PDFs, extracted text, quoted cues, renders, reader feedback or logs. Recreate the local caches before running the full checks or independent semantic review. Human accuracy and reader acceptance remain pending.
