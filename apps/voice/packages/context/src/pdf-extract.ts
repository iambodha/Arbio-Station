import { createRequire } from 'node:module';
import path from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { ContextRepositoryError } from './errors.js';
import { MAX_EXTRACTED_TEXT_CHARS, MAX_PDF_BYTES, MAX_PDF_PAGES } from './model.js';
import { collapseWhitespace, countLettersAndDigits } from './text-utils.js';

const require = createRequire(import.meta.url);
const pdfJsPackageRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
const PDFJS_CMAP_PATH = `${path.join(pdfJsPackageRoot, 'cmaps')}/`;
const PDFJS_STANDARD_FONT_PATH = `${path.join(pdfJsPackageRoot, 'standard_fonts')}/`;
const PDFJS_WASM_PATH = `${path.join(pdfJsPackageRoot, 'wasm')}/`;

export interface ExtractedPdfPage {
  page: number;
  text: string;
  extraction: 'text' | 'ocr-required';
  warnings: string[];
}

export interface PdfTextExtraction {
  pages: ExtractedPdfPage[];
  pageCount: number;
  warnings: string[];
}

function assertPdfShape(bytes: Uint8Array): void {
  if (bytes.byteLength === 0) {
    throw new ContextRepositoryError('PDF_MALFORMED', 'PDF input is empty.');
  }
  if (bytes.byteLength > MAX_PDF_BYTES) {
    throw new ContextRepositoryError('PDF_TOO_LARGE', 'PDF input exceeds the 10 MiB limit.', { inputBytes: bytes.byteLength });
  }
  const prefixLength = Math.min(1024, bytes.byteLength);
  const prefix = Buffer.from(bytes.buffer, bytes.byteOffset, prefixLength).toString('latin1');
  if (!prefix.includes('%PDF-')) {
    throw new ContextRepositoryError('PDF_MALFORMED', 'Input does not contain a PDF header and is rejected safely.');
  }
}

function extractTextItems(items: readonly unknown[]): string {
  const lines: string[] = [];
  let current = '';
  for (const item of items) {
    if (typeof item !== 'object' || item === null || !('str' in item)) continue;
    const piece = (item as { str?: unknown; hasEOL?: unknown }).str;
    if (typeof piece !== 'string' || piece.length === 0) continue;
    current += current.length > 0 && !current.endsWith(' ') && !piece.startsWith(' ') ? ` ${piece}` : piece;
    if ((item as { hasEOL?: unknown }).hasEOL === true) {
      lines.push(current);
      current = '';
    }
  }
  if (current.length > 0) lines.push(current);
  return collapseWhitespace(lines.join('\n'));
}

function classifyPage(page: number, text: string): ExtractedPdfPage {
  const warnings: string[] = [];
  const alphaNumericCount = countLettersAndDigits(text);
  const replacementCharacters = (text.match(/�/g) ?? []).length;
  if (replacementCharacters > 0) {
    warnings.push('replacement-characters-present');
  }
  if (alphaNumericCount < 8) {
    warnings.push('empty-or-image-only-page-ocr-required');
    return { page, text, extraction: 'ocr-required', warnings };
  }
  if (replacementCharacters / Math.max(1, alphaNumericCount) > 0.02) {
    warnings.push('possible-garbled-text-review-required');
  }
  return { page, text, extraction: 'text', warnings };
}

function mapPdfError(error: unknown): ContextRepositoryError {
  const name = typeof error === 'object' && error !== null && 'name' in error ? String((error as { name?: unknown }).name) : '';
  if (name.includes('Password')) {
    return new ContextRepositoryError('PDF_PASSWORD_PROTECTED', 'Password-protected PDFs are not supported by the reviewed text-ingestion path.');
  }
  if (error instanceof ContextRepositoryError) return error;
  return new ContextRepositoryError('PDF_MALFORMED', 'PDF text extraction failed; the file was not indexed or approved.');
}

/**
 * Extracts text with pdfjs-dist only. It deliberately does not render pages,
 * invoke OCR, infer images or synthesise missing text.
 */
export async function extractPdfText(bytes: Uint8Array): Promise<PdfTextExtraction> {
  assertPdfShape(bytes);
  // pdf.js may transfer and neuter the supplied buffer. Always pass a private copy.
  const data = new Uint8Array(bytes.byteLength);
  data.set(bytes);

  const loadingTask = getDocument({
    data,
    cMapUrl: PDFJS_CMAP_PATH,
    cMapPacked: true,
    standardFontDataUrl: PDFJS_STANDARD_FONT_PATH,
    wasmUrl: PDFJS_WASM_PATH,
    disableFontFace: true,
    useSystemFonts: false,
    useWasm: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    maxImageSize: 0,
    enableXfa: false,
    stopAtErrors: false
  });

  let pdf: Awaited<typeof loadingTask.promise> | undefined;
  try {
    pdf = await loadingTask.promise;
    if (pdf.numPages < 1) {
      throw new ContextRepositoryError('PDF_MALFORMED', 'PDF contains no pages and was rejected rather than indexed as empty evidence.');
    }
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new ContextRepositoryError('PDF_TOO_MANY_PAGES', 'PDF exceeds the 100 page limit.', { pageCount: pdf.numPages });
    }

    const pages: ExtractedPdfPage[] = [];
    const warnings = new Set<string>();
    let totalCharacters = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const extracted = extractTextItems(content.items as readonly unknown[]);
      if (extracted.length > 100_000) {
        throw new ContextRepositoryError('PDF_TEXT_TOO_LARGE', 'One PDF page exceeds the bounded extracted-text size and was rejected.');
      }
      totalCharacters += extracted.length;
      if (totalCharacters > MAX_EXTRACTED_TEXT_CHARS) {
        throw new ContextRepositoryError('PDF_TEXT_TOO_LARGE', 'Extracted text exceeds the bounded indexing size and was rejected.');
      }
      const classified = classifyPage(pageNumber, extracted);
      for (const warning of classified.warnings) warnings.add(`page-${pageNumber}:${warning}`);
      pages.push(classified);
      page.cleanup();
    }
    return { pages, pageCount: pdf.numPages, warnings: [...warnings] };
  } catch (error) {
    throw mapPdfError(error);
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}
