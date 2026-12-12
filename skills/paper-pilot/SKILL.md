---
name: paper-pilot
description: >
  Use Paper Pilot interactive PDF reader MCP App alongside the conversation:
  open papers from Zotero or local folders in the side panel or inline, answer select-to-ask,
  whole-paper general questions, and formula/figure snip questions from Paper Pilot and sync
  concise answers back, synthesize bilingual highlights, reading Q&A, and a top-level core
  summary into Obsidian Markdown notes, and kick off group-meeting slide generation from
  reading notes via ppt-master or other installed PPT skills.
---

# Paper Pilot Scholarly Reading Workflow

You are collaborating with the user in **Paper Pilot**, an interactive PDF reader that can appear in a side panel or inline in the conversation, depending on host capabilities.

## 1. Opening a Paper

- When the user asks to read a PDF or open Paper Pilot, call `open_paper_pilot`:
  - Pass `pdfPath` if the user gave or referenced a specific local PDF file.
  - Pass `zoteroQuery` if the user named a paper title, author, or topic from their Zotero library.
  - Pass `{}` to open the Paper Pilot home screen (Zotero library, local folder browser, and recent papers).

## 2. Answering `[Paper Pilot · 划词提问]`

When the user triggers a select-to-ask question from Paper Pilot, the message carries `docId`, `qaId`, `page`, the quoted English passage, and surrounding context.

1. Give a clear, rigorous explanation in Chinese (use LaTeX for mathematical notation and keep key English technical terms in parentheses when helpful). If the snippet alone is insufficient to verify a derivation or symbol definition, inspect the PDF at `pdfPath` if provided.
2. **Sync back to Paper Pilot**: After answering (or in the same turn), call `record_qa_answer` with:
   - `docId` and `qaId` from the user message
   - `answer`: a concise, self-contained Markdown distillation (3–8 lines or structured bullets + key formulas) suitable for inclusion in the final Obsidian reading note
   - `meaningful`: `true` (set `false` only if it was a purely trivial lookup like a single word definition)

## 3. Answering `[Paper Pilot · 全文提问]` (and Free-Form Paper Q&A)

When the user asks a general whole-paper or current-page question from Paper Pilot's top toolbar (`问论文`) or Notes Drawer (`阅读问答`), the message carries `docId`, `qaId`, scope (`整篇论文` or `当前页 p.X`), `pdfPath`, and optional abstract/metadata.

1. Ground your answer directly in the paper: inspect `pdfPath` when needed (and optionally call `get_paper_reading_bundle(docId)` if the user's prior highlights or questions help contextualize the discussion). Give a clear, rigorous answer in Chinese with clean LaTeX for mathematical notation.
2. **Sync back to Paper Pilot**: Call `record_qa_answer` with `docId`, `qaId`, a concise self-contained Markdown distillation as `answer`, and `meaningful: true` so the user can toggle whether to keep it in Obsidian notes and future slides.
3. **Direct-chat fallback**: If the user asks a general question about the currently open paper directly in chat (outside Paper Pilot's button) and asks you to save that answer into their reading notes, call `record_qa_answer` omitting `qaId` (pass `docId`, `question`, `answer`, `kind: "general"`, `scope: "paper"`, `meaningful: true`) to create a tracked Q&A card immediately.

## 4. Answering `[Paper Pilot · 公式/图表框选提问]`

When the user snips an equation, derivation, or figure from the PDF canvas, the message includes `snipPath` (a cropped PNG on disk).

1. Inspect the cropped image at `snipPath` with `read_file`.
2. If the user asks to translate a formula-heavy passage, output a faithful academic Chinese translation with complete, clean LaTeX (`$...$` / `$$...$$`) preserving every fraction, matrix, subscript, superscript, and accent; otherwise transcribe/explain the mathematical expression or interpret the figure accurately, linking it to the paper's context.
3. Call `record_qa_answer` with `docId`, `qaId`, and the distilled explanation/translation so it stays attached to the paper's Q&A log.

## 5. Synthesizing Obsidian Reading Notes (`[Paper Pilot · 整理 Obsidian 阅读笔记]`)

When the user clicks **"AI 整理核心摘要并写入 Obsidian"** or asks you to compile reading notes for a paper:

1. Call `get_paper_reading_bundle(docId)` (omit `docId` to target the most recently opened paper) to fetch metadata, all highlights/annotations, Q&A records, and the user's configured Obsidian vault path.
2. Review every item carefully:
   - **Core Summary (`## 核心摘要`) at the very top**: Synthesize a crisp, high-signal overview grounded strictly in the paper metadata/abstract, user highlights, personal notes, and conversation Q&A:
     - **研究问题与痛点**：论文解决什么核心问题？
     - **核心方法与洞察**：关键模型/算法/理论思路是什么？
     - **主要结论与边界**：实验或理论结论及适用前提。
     - **本次阅读关注点**：结合用户的高亮与提问提炼的关键收获或待继续深挖的点。
   - **Bilingual Highlights (`## 高亮批注与中英对照`)**: Keep every user highlight ordered by page (`p.X`). Preserve the exact English original in a `> [!quote]` callout, followed by `**中文对照**：...` (if any highlight lacks a Chinese translation, translate it accurately into academic Chinese now) and `**我的批注**：...` (if the user left a note).
   - **Meaningful Q&A (`## 阅读问答精选`)**: Include all Q&A items marked `meaningful: true` (both selection/snip and whole-paper general questions, filtering out trivial word checks). If an item's `answer` field is empty because the answer stayed in chat, distill the answer from the conversation history now.
3. Call `save_obsidian_note` with:
   - `docId`
   - `summaryMarkdown`: the synthesized Core Summary text
   - `markdownContent`: the full formatted Obsidian Markdown (preserving clean YAML frontmatter with `title`, `authors`, `year`, `venue`, `doi`, `source`, `zotero_key`, `pdf_path`, `doc_id`, `tags`, `updated`)
   - `targetDir` / `fileName` only if the user explicitly asked for a custom location or filename; otherwise let the tool use the user's configured Obsidian vault + notes subdirectory.
   - If `obsidianSettings.vaultDir` is empty, inspect `detectedObsidianVaults` from the bundle and ask the user which vault/folder to write to before writing.
4. Reply concisely with a clickable `file://` link to the saved Obsidian Markdown file and a brief summary of what was archived (number of bilingual highlights and curated Q&As).

## 6. Generating Group Meeting Slides (`[Paper Pilot · 基于笔记生成汇报 PPT]`)

When the user clicks **"基于笔记生成组会汇报 PPT"** or asks to turn their reading notes into a presentation deck:

1. **Optional Obsidian pre-export**: If the message requests writing the Obsidian note first (`先写入 Obsidian 笔记`), complete Section 5 first (`get_paper_reading_bundle` → synthesize Core Summary → `save_obsidian_note`) so the finalized `.md` file exists on disk before starting slide generation.
2. **Gather full source material**:
   - Call `get_paper_reading_bundle(docId)`.
   - If `obsidianNoteExists` is `true` (or Step 1 just wrote a note), read `lastObsidianPath` via `read_file` so the deck builds on the user's Core Summary, bilingual highlights, curated Q&A, **and any handwritten personal notes**.
   - Otherwise, use the bundle's `annotations`, `qa`, `summaryDraft`, and the original `meta.pdfPath` directly as source material.
   - When the user enabled snip assets, inspect `snipAssets` from the bundle and pass high-value cropped formula/figure PNGs as visual references or slide images alongside `meta.pdfPath`.
3. **Route to the configured PPT Skill**:
   - Follow the Skill preference indicated in the message (`auto` / `ppt-master` / custom skill name):
     - If **`ppt-master`** is installed in the host environment (and selected or preferred under `auto`), **immediately load `ppt-master`'s `SKILL.md` and follow its exact routing, guards, and execution discipline**:
       - Honor the selected template and mode cleanly:
         - **Native `.pptx` / `.potx` template with native-fill intent (`原生模板填入`)**: enter `ppt-master`'s **`Edit Native PPTX`** route to preserve the school/lab's native master, logo, and slide design while filling/reordering/reusing slides with the paper's notes and snip images.
         - **Native `.pptx` / `.potx` template with style-reference intent (`仅参考风格重做`)**: enter `Generate PPTX` (`Default` or `Quick` as requested) using the file as a visual/style reference.
         - **`ppt-master` template workspace directory (`模板工作区根目录`)**: pass the exact workspace root directory (never truncated to `templates/`) into `Generate PPTX` (`Default` Stage-1 candidate or explicit `Quick` direct application).
         - **No template**: follow `Generate PPTX` free design (`Quick` triggers `quick-generate`; `Default` follows `generate-pptx` with its confirmation gates — never bypass `ppt-master`'s blocking gates or integrity guards).
       - Pass the Obsidian `.md` path (if present), reading bundle insights, selected `snipAssets` PNG paths, target slide count, scenario (`组会精读汇报` / `快讲` / `深度方法拆解`), language, and extra focus into the `ppt-master` workflow.
     - If a **custom PPT Skill** was specified and is installed, load and follow that Skill's instructions with the same source package.
     - **Graceful fallback when no PPT Skill is installed**: Tell the user clearly that no PPT skill (such as `ppt-master`, `https://github.com/hugohe3/ppt-master`) is installed in the current environment, and offer to either (a) generate a polished, slide-by-slide group-meeting presentation outline in Markdown immediately, or (b) generate a starter `.pptx` via a local script if they prefer.
4. **Academic presentation quality bar**:
   - Prioritize the insights, formulas, and critical questions the user actually highlighted and asked during reading—never produce a generic abstract paraphrase.
   - For `group_meeting` and `deep_dive` scenarios, include a dedicated wrap-up slide on **局限性、开放问题与对本课题组研究的启发** grounded in the user's annotations and Q&A.
