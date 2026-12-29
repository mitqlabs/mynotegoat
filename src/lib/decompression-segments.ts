/** Display order only: every office option is returned exactly as configured. */
export function groupDecompressionSegments(segments: readonly string[]): {
  cervical: string[];
  lumbar: string[];
  other: string[];
} {
  const cervicalFlat: string[] = [];
  const cervical: string[] = [];
  const lumbarFlat: string[] = [];
  const lumbar: string[] = [];
  const other: string[] = [];

  for (const segment of segments) {
    const value = segment.trim();
    if (/^cervical\s*\(flat\)$/i.test(value)) cervicalFlat.push(segment);
    else if (/^lumbar\s*\(flat\)$/i.test(value)) lumbarFlat.push(segment);
    else if (/^(?:C1\s*[-–—]\s*C2|C2\s*[-–—]\s*C3|C3\s*[-–—]\s*C4|C4\s*[-–—]\s*C5|C5\s*[-–—]\s*C6|C6\s*[-–—]\s*C7|C7\s*[-–—]\s*T1)$/i.test(value))
      cervical.push(segment);
    else if (/^(?:L1\s*[-–—]\s*L2|L2\s*[-–—]\s*L3|L3\s*[-–—]\s*L4|L4\s*[-–—]\s*L5|L5\s*[-–—]\s*S1)$/i.test(value))
      lumbar.push(segment);
    else other.push(segment);
  }

  return {
    cervical: [...cervicalFlat, ...cervical],
    lumbar: [...lumbarFlat, ...lumbar],
    other,
  };
}

export function orderDecompressionSegments(segments: readonly string[]): string[] {
  const groups = groupDecompressionSegments(segments);
  return [...groups.cervical, ...groups.lumbar, ...groups.other];
}

export function isDecompressionSegmentQuestion(macroName: string, label: string): boolean {
  return /decompress/i.test(macroName) && /target(?:ed)?\s*segment|\bsegment\b|disc\s*level/i.test(label);
}
