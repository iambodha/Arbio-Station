function escapePdfText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)').replace(/[\r\n]+/g, ' ');
}

function contentStream(lines: readonly string[], fontSize: number): string {
  if (lines.length === 0) return '';
  return lines.map((line, index) => `BT /F1 ${fontSize} Tf 72 ${720 - index * 18} Td (${escapePdfText(line)}) Tj ET`).join('\n');
}

/**
 * Builds a small synthetic text PDF for parser tests. It is not a property
 * document and contains only caller-supplied dummy text.
 */
export function createSyntheticPdf(pageLines: readonly (readonly string[])[], fontSize = 12): Uint8Array {
  if (!Number.isFinite(fontSize) || fontSize <= 0 || fontSize > 100) {
    throw new Error('synthetic PDF font size must be a positive bounded number');
  }
  const pageCount = pageLines.length;
  const objectCount = 3 + pageCount * 2;
  const objects = new Array<string | undefined>(objectCount + 1);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  const pageIds = pageLines.map((_, index) => 4 + index * 2);
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

  pageLines.forEach((lines, index) => {
    const pageId = 4 + index * 2;
    const contentId = pageId + 1;
    const stream = contentStream(lines, fontSize);
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
  });

  let output = '%PDF-1.4\n';
  const offsets = new Array<number>(objectCount + 1).fill(0);
  for (let id = 1; id <= objectCount; id += 1) {
    const body = objects[id];
    if (body === undefined) throw new Error(`missing synthetic PDF object ${id}`);
    offsets[id] = Buffer.byteLength(output, 'latin1');
    output += `${id} 0 obj\n${body}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(output, 'latin1');
  output += `xref\n0 ${objectCount + 1}\n`;
  output += '0000000000 65535 f \n';
  for (let id = 1; id <= objectCount; id += 1) {
    output += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  output += `trailer\n<< /Size ${objectCount + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(output, 'latin1'));
}
