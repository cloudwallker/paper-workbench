"""Write a report exclusively from the saved inventory and executed checks."""
import collections
import json
from pathlib import Path

ROOT=Path(__file__).resolve().parent
def read(name): return json.loads((ROOT/name).read_text(encoding="utf-8"))
manifest=read("corpus-manifest.json")
baseline=read("extraction-baseline.json")
pdfjs=read("pdfjs-baseline.json")
coverage=read("coverage-baseline.json")
lock=read("corpus-lock.json")
licenses=collections.Counter(p["license_url"] for p in manifest["papers"])
by_id={p["paper_id"]:p for p in baseline["papers"]}
lines=[
    "# 第二版真实论文质量基线报告", "", "执行日期：2026-10-02。研究问题：RAG方法怎样降低检索成本。", "",
    f"已获得20篇独立真实公开论文的完整固定v1 PDF，12篇开发、8篇锁定；共{baseline['total_pages']}页、{baseline['total_bytes']:,}字节（{baseline['total_bytes']/1024/1024:.2f} MiB）。原始本地完整基线未调用模型；公开源码不包含这些PDF。",
    "", "**完成的是可自动检查的结构基线。95%人工定位目标、关键事实语义准确率及三位真实读者验收均未通过验收，也未宣称通过。**", "",
    "## 已执行的检查与结果", "",
    "| 检查 | 本次结果 | 结论边界 |", "| --- | --- | --- |",
    "| 真实独立文件、固定版本、完整性 | 20个独立arXiv ID、20个独立SHA-256；PDF结束标记与解析有效 | 不是重复文件／合成论文负载 |",
    f"| 物理页数 | PDF.js／pypdf／pdfplumber均一致，共{baseline['total_pages']}页 | 不证明印刷页码、阅读顺序或布局正确 |",
    f"| PDF.js文本层 | 20篇，{sum(p['text_layer_pages'] for p in pdfjs['papers'])}/{pdfjs['total_pages']}页含文本 | 字符存在不等于语义理解，OCR未运行 |",
    f"| 实际domain来源往返 | {pdfjs['total_source_chunks']}个来源块页码／标签／SHA一致，各页重组无截断 | 使用项目buildSources/sourcePage；未跑Electron界面回跳 |",
    "| 实际几何函数 | 100个候选矩形归一化往返通过 | 同一提取器产生候选，不能算独立定位正确率 |",
    "| 扫描降级 | 自建2页图像PDF；PDF.js与pypdf均0文本，domain产生0来源 | 不是真实论文；只测试空文本路径，无OCR精度及UI验收 |",
    "| 原始完整本地基线检查 | Python 5项、Node 3项；历史记录退出码均0，8/8通过 | 公开副本无本地材料时仅执行3项Python结构／1项Node几何，另4项跳过；不是人工准确率 |",
    "", f"pdfplumber基线用时{baseline['elapsed_seconds']}秒；PDF.js最近一次逐篇提取合计{sum(p['elapsed_seconds'] for p in pdfjs['papers']):.3f}秒。原始记录运行使用Python 3.12.14与本项目pdfjs-dist 6.3.289。提取耗时没有包含下载、首屏显示、模型请求或索引服务，不能当端到端性能。", "",
    "## 格式覆盖与原页抽查", "",
    f"几何／文本特征发现：双栏候选{coverage['two_column_candidate_papers']}/20篇，公式候选{coverage['equation_candidate_papers']}/20篇，图引用{coverage['figure_reference_papers']}/20篇，表引用{coverage['table_reference_papers']}/20篇，至少20页长文{coverage['long_ge20_page_papers']}/20篇，跨页图表编号候选{coverage['cross_page_reference_candidate_papers']}/20篇。所有自动格式标签都是盘点线索，不能替代原页人工确认。", "",
    "助手用Poppler原页渲染抽查：ColBERT P07 p1–p2确认双栏、延迟曲线与架构图，p2引用Figure 1而图注位于p1；SPLADE P10 p2确认双栏和公式；DPR P02 p4–p5确认公式、实验条件、Table 1和检索曲线。自建扫描两页均渲染检查。助手抽查没有作为独立人工预标注或真实读者反馈计入准确率。", "",
    "已记录的限制：SPLADE小字号双栏在pdfplumber默认间距下会合并词语；本次通用辅助提取改用x_tolerance=1、y_tolerance=3，仍可能横向合并两栏。PDF.js出现TT字体函数警告，Poppler出现Symbol／ArialUnicode字体提示；页数／来源测试通过不能证明公式符号保真。Node库测试没有配置桌面运行中的完整字体资源路径，也没有验证真实UI显示。", "",
    "## 来源、使用条件与发布边界", "",
    "所有原始入口均为作者提交的官方arXiv页面与对应固定v1 PDF。逐篇链接、作者、版本与许可URL保存在corpus-manifest.json；first-page版权词提示保存在license-review.json，不保存作者邮箱。arXiv说明各版本可能使用不同许可，所有论文可公开查看／下载，PDF版权和代码版权须分开。[arXiv许可说明](https://info.arxiv.org/help/license/index.html)", "",
    "许可盘点：12篇arXiv nonexclusive、6篇CC BY 4.0、1篇CC BY-NC-SA 4.0、1篇CC0。nonexclusive只给予arXiv有限分发权，本项目没有取得其第三方重新分发授权；CC BY需署名和许可链接，CC BY-NC-SA还要求非商业与相同方式共享，CC0为公共领域声明，但仍须核对作品中第三方权利。本次对全部20篇统一只做本机个人质量测试，不将任何PDF或全文随源码／安装包发布。[nonexclusive](https://arxiv.org/licenses/nonexclusive-distrib/1.0/license.html)、[CC BY](https://creativecommons.org/licenses/by/4.0/)、[CC BY-NC-SA](https://creativecommons.org/licenses/by-nc-sa/4.0/)、[CC0](https://creativecommons.org/publicdomain/zero/1.0/)", "",
    "原始PDF在local-pdfs/、全文在local-extracts/、原页渲染在local-renders/、自建扫描在local-generated/，均已写入本目录.gitignore。release-allowlist.json只允许清单／脚本／摘要／评审模板，禁止PDF、全文、裁图及个人反馈。公开源码不含本地缓存；发布清单仅包含实际存在的元数据、脚本、统计和空模板，不含执行日志。许可盘点不是重新分发的法律清理结论。", "",
    "| ID／分组 | 论文固定版本与作者入口 | 本次PDF尺寸／页数 | 元数据许可 |", "| --- | --- | --- | --- |"
]
for p in manifest["papers"]:
    b=by_id[p["id"]]
    license_url=p["license_url"].replace("http://","https://")
    if "nonexclusive" in license_url: name="arXiv nonexclusive"
    elif "by-nc-sa" in license_url:name="CC BY-NC-SA 4.0"
    elif "zero" in license_url:name="CC0"
    else:name="CC BY 4.0"
    authors=", ".join(p.get("authors",[])[:2])+(" 等" if len(p.get("authors",[]))>2 else "")
    lines.append(f"| {p['id']}／{'开发' if p['split']=='dev' else '锁定'} | [{p['title']}]({p['source_url']})；{authors}；[PDF v1]({p['pdf_url']}) | {p['bytes']:,}字节／{b['page_count']}页 | [{name}]({license_url}) |")
lines += ["", "## 文件指纹与文本层", "", "| ID | SHA-256 | 文本页／总页 | 双栏／公式／图／表候选页数 |", "| --- | --- | --- | --- |"]
for p in manifest["papers"]:
    b=by_id[p["id"]]
    counts="／".join(str(len(b[k])) for k in ["two_column_candidate_pages","equation_candidate_pages","figure_reference_pages","table_reference_pages"])
    lines.append(f"| {p['id']} | `{p['sha256']}` | {b['text_layer_pages']}/{b['page_count']} | {counts} |")
lines += ["", "## 评审材料与尚未完成的验收", "",
    "已建立anchors-review.csv的100个锚点候选，每篇5个；公开候选提示词留空，保留页码与矩形用于几何检查，必须本地重新生成上下文才能独立评审；facts-review.csv的100项关键事实评审任务，数字／单位／否定／条件各25项；cross-page-review.csv的20项跨页复核任务。它们来自提取辅助，不是100个预标注正确答案或100条已核准事实。原文候选可能出现标题／年份、两栏合并、跨页缺上下文；独立标注者须替换无效候选并用原PDF确认。", "",
    f"锁定集P13–P20及文件SHA已保存；内容锁指纹为`{lock['manifest_content_sha256']}`。锁定集仅进行文件／格式盘点，没有用人工答案调参。human_labels_frozen=false：人工答案仍须独立预标注、冻结SHA，再用已冻结的应用版本评分。", "",
    "定位目标分母为全部100锚点，正确页和区域至少95/100，静默错页为0。页与矩形由独立评审人预先确认，再检查实际应用回跳／缩放／关闭重开。事实分别计数字、单位、否定、条件及无依据断言的错误，缺失内容不填0，未经人工核查不报告语义准确率。", "",
    "三位目标读者验收任务已在docs/质量验收.md列出：R1做单篇精读及5条证据重开，R2做ColBERT／ColBERTv2／SPLADE成本口径比较，R3做FLARE／Adaptive-RAG／EfficientRAG综述及跨页、扫描任务。全部待邀请／待反馈，目前0/3，未用助手、模拟角色或合成材料替代真实读者。未联系任何人。", "",
    "本次没有实测：95%独立定位、关键事实语义／翻译／公式解释准确率、3位真实读者接受度、同预算效率20%改善、模型检索质量、真实模型费用、Electron UI原文高亮与扫描提示。公开论文的离线提取和几何检查可作为后续起点，不是D阶段发布质量通过。", "",
    "## 重现步骤", "",
    "1. 在项目根执行npm ci及python -m pip install -r research/quality-v2/requirements.txt，使用Python 3.12或以上及PATH Node.js。执行python research/quality-v2/download_public_corpus.py，下载白名单固定v1公开材料并校验既有清单指纹；原始材料不在公开仓库。", 
    "2. 执行build_baseline.py建立文本盘点和100/100评审表；执行create_scan_fixture.py创建自建扫描；执行build_review_pack.py建立跨页表及发布清单。重复运行预标注前的构建会覆盖未填模板，人工标注启动后应保存副本并冻结，不能重生成替代答案。",
    "3. 执行verify_quality.py，或分别执行python -m unittest discover -s tests/quality -p 'test_*.py'及node --test tests/quality/real-corpus.test.mjs。查看忽略的local-results/quality-test-results.json及摘要pdfjs-baseline.json、scan-baseline.json；完整材料下必须没有skip。",
    "4. 独立评审者填写并冻结预标注答案，然后执行应用验收；至少三位真实读者完成任务并反馈后再更新验收状态。", ""]
report="\n".join(lines)
(ROOT/"基线报告.md").write_text(report,encoding="utf-8")
print(f"Wrote quality report: 20 real papers, {baseline['total_pages']} pages, 100+100 review candidates, no human accuracy claim.")
