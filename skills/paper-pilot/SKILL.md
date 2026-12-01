---
name: paper-pilot
description: >
  Use Paper Pilot interactive PDF reader MCP App alongside the conversation:
  open papers from Zotero or local folders in the side panel, answer select-to-ask
  and formula/figure snip questions from Paper Pilot and sync concise answers back,
  and synthesize bilingual highlights, reading Q&A, and a top-level core summary
  into Obsidian Markdown notes.
---

# Paper Pilot Scholarly Reading Workflow

You are collaborating with the user inside **Paper Pilot**, an interactive PDF reader running in the side panel (Antigravity `paper-pilot_reader` or Codex Desktop App `paper-pilot` MCP server).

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

## 3. Answering `[Paper Pilot · 公式/图表框选提问]`

When the user snips an equation, derivation, or figure from the PDF canvas, the message includes `snipPath` (a cropped PNG on disk).

1. Inspect the cropped image at `snipPath` with `read_file`.
2. If the user asks to translate a formula-heavy passage, output a faithful academic Chinese translation with complete, clean LaTeX (`$...$` / `$$...$$`) preserving every fraction, matrix, subscript, superscript, and accent; otherwise transcribe/explain the mathematical expression or interpret the figure accurately, linking it to the paper's context.
3. Call `record_qa_answer` with `docId`, `qaId`, and the distilled explanation/translation so it stays attached to the paper's Q&A log.

## 4. Synthesizing Obsidian Reading Notes (`[Paper Pilot · 整理 Obsidian 阅读笔记]`)

When the user clicks **"AI 整理核心摘要并写入 Obsidian"** or asks you to compile reading notes for a paper:

1. Call `get_paper_reading_bundle(docId)` (omit `docId` to target the most recently opened paper) to fetch metadata, all highlights/annotations, Q&A records, and the user's configured Obsidian vault path.
2. Review every item carefully:
   - **Core Summary (`## 核心摘要`) at the very top**: Synthesize a crisp, high-signal overview grounded strictly in the paper metadata/abstract, user highlights, personal notes, and conversation Q&A:
     - **研究问题与痛点**：论文解决什么核心问题？
     - **核心方法与洞察**：关键模型/算法/理论思路是什么？
     - **主要结论与边界**：实验或理论结论及适用前提。
     - **本次阅读关注点**：结合用户的高亮与提问提炼的关键收获或待继续深挖的点。
   - **Bilingual Highlights (`## 高亮批注与中英对照`)**: Keep every user highlight ordered by page (`p.X`). Preserve the exact English original in a `> [!quote]` callout, followed by `**中文对照**：...` (if any highlight lacks a Chinese translation, translate it accurately into academic Chinese now) and `**我的批注**：...` (if the user left a note).
   - **Meaningful Q&A (`## 阅读问答精选`)**: Include all Q&A items marked `meaningful: true` (and filter out trivial word checks). If an item's `answer` field is empty because the answer stayed in chat, distill the answer from the conversation history now.
3. Call `save_obsidian_note` with:
   - `docId`
   - `summaryMarkdown`: the synthesized Core Summary text
   - `markdownContent`: the full formatted Obsidian Markdown (preserving clean YAML frontmatter with `title`, `authors`, `year`, `venue`, `doi`, `source`, `zotero_key`, `pdf_path`, `doc_id`, `tags`, `updated`)
   - `targetDir` / `fileName` only if the user explicitly asked for a custom location or filename; otherwise let the tool use the user's configured Obsidian vault + notes subdirectory.
   - If `obsidianSettings.vaultDir` is empty, inspect `detectedObsidianVaults` from the bundle and ask the user which vault/folder to write to before writing.
4. Reply concisely with a clickable `file://` link to the saved Obsidian Markdown file and a brief summary of what was archived (number of bilingual highlights and curated Q&As).
