import React, { useMemo } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';

interface MathSegment {
  type: 'text' | 'inline' | 'display';
  value: string;
}

/**
 * Split mixed prose + LaTeX into safe text / inline-math / display-math segments.
 * Supports $$...$$, \[...\], $...$, and \(...\), while preserving literal escaped \$.
 */
function parseMathSegments(input: string): MathSegment[] {
  const segments: MathSegment[] = [];
  const len = input.length;
  let i = 0;
  let buf = '';

  const flushText = () => {
    if (buf) {
      segments.push({ type: 'text', value: buf });
      buf = '';
    }
  };

  while (i < len) {
    // Escaped dollar \$
    if (input[i] === '\\' && input[i + 1] === '$') {
      buf += '$';
      i += 2;
      continue;
    }

    // Display math: $$...$$
    if (input[i] === '$' && input[i + 1] === '$') {
      const end = input.indexOf('$$', i + 2);
      if (end > i + 2) {
        flushText();
        segments.push({ type: 'display', value: input.slice(i + 2, end).trim() });
        i = end + 2;
        continue;
      }
    }

    // Display math: \[...\]
    if (input[i] === '\\' && input[i + 1] === '[') {
      const end = input.indexOf('\\]', i + 2);
      if (end > i + 2) {
        flushText();
        segments.push({ type: 'display', value: input.slice(i + 2, end).trim() });
        i = end + 2;
        continue;
      }
    }

    // Inline math: \(...\)
    if (input[i] === '\\' && input[i + 1] === '(') {
      const end = input.indexOf('\\)', i + 2);
      if (end > i + 2) {
        flushText();
        segments.push({ type: 'inline', value: input.slice(i + 2, end).trim() });
        i = end + 2;
        continue;
      }
    }

    // Inline math: $...$ (single line, non-empty, not starting with whitespace)
    if (input[i] === '$' && input[i + 1] !== '$' && input[i + 1] !== ' ' && input[i + 1] !== '\n') {
      let j = i + 1;
      let found = -1;
      while (j < len) {
        if (input[j] === '\n') break;
        if (input[j] === '\\' && j + 1 < len) {
          j += 2;
          continue;
        }
        if (input[j] === '$') {
          if (j > i + 1 && input[j - 1] !== ' ') {
            found = j;
          }
          break;
        }
        j++;
      }
      if (found > i + 1) {
        const inner = input.slice(i + 1, found);
        // Guard against plain currency ranges like "$100 to $200"
        const looksLikePrice = /^\d+(?:[.,]\d+)?(?:\s*(?:to|–|-|和|至|到))?$/.test(inner.trim());
        if (!looksLikePrice) {
          flushText();
          segments.push({ type: 'inline', value: inner.trim() });
          i = found + 1;
          continue;
        }
      }
    }

    buf += input[i];
    i++;
  }

  flushText();
  return segments;
}

function renderLatex(expr: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expr, {
      displayMode,
      output: 'html',
      throwOnError: false,
      strict: false,
      trust: false,
    });
  } catch {
    return '';
  }
}

interface MathTextProps {
  text: string;
  className?: string;
}

export const MathText: React.FC<MathTextProps> = React.memo(({ text, className }) => {
  const rendered = useMemo(() => {
    const segs = parseMathSegments(text);
    return segs.map((seg, idx) => {
      if (seg.type === 'text') {
        return <React.Fragment key={idx}>{seg.value}</React.Fragment>;
      }
      const html = renderLatex(seg.value, seg.type === 'display');
      if (!html) {
        return <React.Fragment key={idx}>{seg.value}</React.Fragment>;
      }
      if (seg.type === 'display') {
        return (
          <div
            key={idx}
            className="pl-math-display"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      }
      return (
        <span
          key={idx}
          className="pl-math-inline"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    });
  }, [text]);

  return <div className={className}>{rendered}</div>;
});
