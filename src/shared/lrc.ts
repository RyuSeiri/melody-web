export interface LyricLine {
  /** Seconds. */
  time: number;
  text: string;
  translation?: string;
}

const TIME_TAG = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;

/** Parses LRC text, supporting repeated time tags, `[offset:]` and enhanced `<mm:ss.xx>` word tags. */
export function parseLRC(source: string | undefined): LyricLine[] {
  if (!source) return [];
  let offset = 0;
  const lines: LyricLine[] = [];
  for (const raw of source.split(/\r?\n/)) {
    const offsetMatch = /^\s*\[offset:\s*([+-]?\d+)\s*\]/i.exec(raw);
    if (offsetMatch) {
      offset = parseInt(offsetMatch[1], 10) / 1000;
      continue;
    }
    const times: number[] = [];
    let lastIndex = 0;
    TIME_TAG.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TIME_TAG.exec(raw)) && match.index === lastIndex) {
      times.push(
        parseInt(match[1], 10) * 60 + parseFloat(match[2].replace(":", ".")),
      );
      lastIndex = TIME_TAG.lastIndex;
    }
    if (!times.length) continue;
    const text = raw
      .slice(lastIndex)
      .replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, "")
      .trim();
    for (const time of times)
      lines.push({ time: Math.max(0, time - offset), text });
  }
  lines.sort((a, b) => a.time - b.time);
  // Drop blank lines that only mark the end of the previous line, but keep a gap marker in between.
  return lines.filter((line, i) => line.text || (i > 0 && lines[i - 1].text));
}

/** Attaches translation lines whose timestamps match (within 50ms) the original lines. */
export function mergeTranslation(
  lines: LyricLine[],
  translation: string | undefined,
): LyricLine[] {
  const trans = parseLRC(translation).filter((l) => l.text && l.text !== "//");
  if (!trans.length) return lines;
  let j = 0;
  return lines.map((line) => {
    while (j < trans.length && trans[j].time < line.time - 0.05) j++;
    if (
      j < trans.length &&
      Math.abs(trans[j].time - line.time) <= 0.05 &&
      line.text
    ) {
      return { ...line, translation: trans[j].text };
    }
    return line;
  });
}

/** Index of the line active at `time`, or -1 before the first line. */
export function activeLineIndex(lines: LyricLine[], time: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let result = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= time + 0.05) {
      result = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return result;
}
