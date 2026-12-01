export interface SpanGeom {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  fontSize: number;
}

interface PositionedItem {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  midY: number;
  height: number;
  fontSize: number;
  consumed?: boolean;
}

const BIG_OPS = new Set(['∑', 'Σ', '∏', 'Π', '∫', '∬', '∮', '⋃', '⋂', '⨁', '⨂']);

function cleanSpanText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function horizOverlap(a: PositionedItem, b: PositionedItem): boolean {
  const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  if (overlap > 1) return true;
  const aMid = (a.left + a.right) / 2;
  const bMid = (b.left + b.right) / 2;
  return (aMid >= b.left - 3 && aMid <= b.right + 3) || (bMid >= a.left - 3 && bMid <= a.right + 3);
}

/**
 * Extract lightweight geometric layout hints (stacked fractions, summation limits,
 * subscripts & superscripts) from PDF.js TextLayer DOM spans intersecting a Selection Range.
 * Returns undefined when no mathematical layout signals are found (zero noise for plain prose).
 */
export function extractMathLayoutHint(rawSpans: SpanGeom[]): string | undefined {
  const items: PositionedItem[] = [];
  for (const s of rawSpans) {
    const text = cleanSpanText(s.text);
    if (!text) continue;
    const height = Math.max(1, s.bottom - s.top);
    items.push({
      text,
      left: s.left,
      right: s.right,
      top: s.top,
      bottom: s.bottom,
      midY: (s.top + s.bottom) / 2,
      height,
      fontSize: s.fontSize > 0 ? s.fontSize : height,
    });
  }
  if (items.length < 2) return undefined;

  // Estimate body prose font size using the 65th percentile (resistant to many tiny sub/superscripts)
  const sortedFs = items.map((i) => i.fontSize).sort((a, b) => a - b);
  const bodyFs = sortedFs[Math.min(sortedFs.length - 1, Math.floor(sortedFs.length * 0.65))];
  if (!bodyFs || bodyFs <= 0) return undefined;

  // Step 1: Identify anchor baseline clusters from normal-sized spans
  const normalItems = items
    .filter((i) => i.fontSize >= bodyFs * 0.84)
    .sort((a, b) => a.midY - b.midY);

  interface LineCluster {
    midY: number;
    items: PositionedItem[];
  }
  const lines: LineCluster[] = [];
  for (const it of normalItems) {
    const match = lines.find((ln) => Math.abs(ln.midY - it.midY) <= bodyFs * 0.62);
    if (match) {
      match.items.push(it);
      match.midY = match.items.reduce((acc, x) => acc + x.midY, 0) / match.items.length;
    } else {
      lines.push({ midY: it.midY, items: [it] });
    }
  }
  if (lines.length === 0) {
    lines.push({
      midY: items.reduce((acc, x) => acc + x.midY, 0) / items.length,
      items: [],
    });
  }
  lines.sort((a, b) => a.midY - b.midY);

  // Assign smaller spans (subscripts, superscripts, fraction numerators/denominators) to nearest line
  const normalSet = new Set(normalItems);
  for (const it of items) {
    if (normalSet.has(it)) continue;
    let bestLine = lines[0];
    let bestDist = Math.abs(it.midY - bestLine.midY);
    for (let i = 1; i < lines.length; i++) {
      const d = Math.abs(it.midY - lines[i].midY);
      if (d < bestDist) {
        bestDist = d;
        bestLine = lines[i];
      }
    }
    bestLine.items.push(it);
  }

  let signalsFound = 0;
  const lineOutputs: string[] = [];

  for (const ln of lines) {
    const lineItems = ln.items.sort((a, b) => a.left - b.left || a.top - b.top);
    // Recompute prose baseline from body-sized spans in this line
    const proseSpans = lineItems.filter(
      (i) => i.fontSize >= bodyFs * 0.86 && !BIG_OPS.has(i.text) && i.text.length >= 2,
    );
    const baselineMidY =
      proseSpans.length > 0
        ? proseSpans.reduce((acc, x) => acc + x.midY, 0) / proseSpans.length
        : ln.midY;

    // Step 2: Merge horizontally adjacent fragments on the exact same small sub-row
    // (e.g., numerator spans "λ(" + "A+B)" sitting at identical y above denominator "P")
    const merged: PositionedItem[] = [];
    for (const it of lineItems) {
      const prev = merged[merged.length - 1];
      const sameSubRow =
        prev &&
        Math.abs(prev.midY - it.midY) <= bodyFs * 0.2 &&
        Math.abs(prev.fontSize - it.fontSize) <= bodyFs * 0.14 &&
        it.left - prev.right >= -3 &&
        it.left - prev.right <= bodyFs * 0.45 &&
        prev.fontSize < bodyFs * 0.95 &&
        !BIG_OPS.has(prev.text) &&
        !BIG_OPS.has(it.text);
      if (sameSubRow) {
        const gap = it.left - prev.right > bodyFs * 0.22 ? ' ' : '';
        prev.text = `${prev.text}${gap}${it.text}`;
        prev.right = Math.max(prev.right, it.right);
        prev.top = Math.min(prev.top, it.top);
        prev.bottom = Math.max(prev.bottom, it.bottom);
        prev.midY = (prev.top + prev.bottom) / 2;
        prev.height = Math.max(1, prev.bottom - prev.top);
      } else {
        merged.push({ ...it, consumed: false });
      }
    }

    // Step 3: Build tokens, detecting vertical stacks (big-op limits & inline fractions) and sub/superscripts
    const tokens: Array<{ left: number; right: number; text: string; attachPrev?: boolean }> = [];

    for (let i = 0; i < merged.length; i++) {
      const cur = merged[i];
      if (cur.consumed) continue;

      // Collect any unconsumed items in this line that horizontally overlap cur and are vertically stacked
      const stackGroup = [cur];
      for (let j = i + 1; j < merged.length; j++) {
        const other = merged[j];
        if (other.consumed) continue;
        if (other.left > cur.right + bodyFs * 1.2) break;
        if (
          horizOverlap(cur, other) &&
          Math.abs(cur.midY - other.midY) >= bodyFs * 0.35 &&
          Math.abs(cur.midY - other.midY) <= bodyFs * 1.8 &&
          cur.text.length <= 28 &&
          other.text.length <= 28
        ) {
          stackGroup.push(other);
        }
      }

      if (stackGroup.length >= 2) {
        stackGroup.sort((a, b) => a.midY - b.midY);
        const bigOpIdx = stackGroup.findIndex((x) => BIG_OPS.has(x.text));
        if (bigOpIdx >= 0) {
          for (const x of stackGroup) x.consumed = true;
          const op = stackGroup[bigOpIdx].text;
          const above = stackGroup.slice(0, bigOpIdx).map((x) => x.text).join(' ');
          const below = stackGroup.slice(bigOpIdx + 1).map((x) => x.text).join(' ');
          const expr = `${op}${below ? `_{${below}}` : ''}${above ? `^{${above}}` : ''}`;
          signalsFound++;
          tokens.push({
            left: Math.min(...stackGroup.map((x) => x.left)),
            right: Math.max(...stackGroup.map((x) => x.right)),
            text: expr,
          });
          continue;
        }

        // Two-tier stack where upper sits above baseline and lower sits below baseline => fraction!
        if (stackGroup.length === 2) {
          const [upper, lower] = stackGroup;
          const isFractionGeometry =
            upper.midY < baselineMidY - bodyFs * 0.08 &&
            lower.midY > baselineMidY + bodyFs * 0.08 &&
            lower.top >= upper.top + upper.height * 0.45;
          if (isFractionGeometry) {
            upper.consumed = true;
            lower.consumed = true;
            signalsFound++;
            tokens.push({
              left: Math.min(upper.left, lower.left),
              right: Math.max(upper.right, lower.right),
              text: `\\frac{${upper.text}}{${lower.text}}`,
            });
            continue;
          }
        }
      }

      cur.consumed = true;
      const isSmall = cur.fontSize <= bodyFs * 0.85 && cur.text.length <= 16;
      const dy = cur.midY - baselineMidY;
      if (isSmall && dy > bodyFs * 0.14) {
        signalsFound++;
        const sub = cur.text.length === 1 ? `_${cur.text}` : `_{${cur.text}}`;
        tokens.push({ left: cur.left, right: cur.right, text: sub, attachPrev: true });
      } else if (isSmall && dy < -bodyFs * 0.16) {
        signalsFound++;
        const sup = cur.text.length === 1 ? `^${cur.text}` : `^{${cur.text}}`;
        tokens.push({ left: cur.left, right: cur.right, text: sup, attachPrev: true });
      } else {
        tokens.push({ left: cur.left, right: cur.right, text: cur.text });
      }
    }

    // Reassemble tokens cleanly on this line
    let lineStr = '';
    for (let i = 0; i < tokens.length; i++) {
      const tk = tokens[i];
      if (!lineStr) {
        lineStr = tk.text;
      } else if (tk.attachPrev || /^[,.;:)\]}]/.test(tk.text)) {
        lineStr += tk.text;
      } else if (/[(\[{]$/.test(lineStr)) {
        lineStr += tk.text;
      } else {
        lineStr += ` ${tk.text}`;
      }
    }
    if (lineStr) lineOutputs.push(lineStr);
  }

  if (signalsFound === 0) return undefined;
  return lineOutputs.join(' ').replace(/-\s+/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Collect geometric rects for all text spans inside a PDF.js TextLayer intersecting a DOM Range.
 */
export function extractRangeSpanGeoms(layerEl: HTMLElement, range: Range): SpanGeom[] {
  const spans = Array.from(layerEl.querySelectorAll('span'));
  const result: SpanGeom[] = [];

  for (const span of spans) {
    if (!span.textContent || !range.intersectsNode(span)) continue;
    const textNode = span.firstChild;
    if (!textNode || textNode.nodeType !== Node.TEXT_NODE) continue;
    const fullText = textNode.textContent || '';
    if (!fullText.trim()) continue;

    let start = 0;
    let end = fullText.length;
    if (textNode === range.startContainer) {
      start = Math.max(0, Math.min(fullText.length, range.startOffset));
    }
    if (textNode === range.endContainer) {
      end = Math.max(0, Math.min(fullText.length, range.endOffset));
    }
    if (end <= start) continue;

    const sliceText = fullText.slice(start, end);
    if (!sliceText.trim()) continue;

    let rect: DOMRect;
    if (start === 0 && end === fullText.length) {
      rect = span.getBoundingClientRect();
    } else {
      const sub = document.createRange();
      sub.setStart(textNode, start);
      sub.setEnd(textNode, end);
      rect = sub.getBoundingClientRect();
    }
    if (rect.width <= 0 || rect.height <= 0) continue;

    const fs = parseFloat(window.getComputedStyle(span).fontSize) || rect.height;
    result.push({
      text: sliceText,
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      fontSize: fs,
    });
  }

  return result;
}
