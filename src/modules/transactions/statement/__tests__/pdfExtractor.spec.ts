/**
 * Task 3 — Generic PDF Text Extraction tests.
 *
 * Verifies the bank-agnostic extractor produces the Task 1 positioned-document
 * model (ExtractedDocument → ExtractedPage → ExtractedLine → ExtractedTextCell)
 * with correct page boundaries, coordinates, line grouping, and L→R ordering.
 *
 * All fixtures are synthetic (see pdfFixtures.ts); no real statements or
 * passwords are used. No bank interpretation is asserted here — this is generic
 * extraction only.
 */

import { extractDocument, DEFAULT_LINE_Y_TOLERANCE } from '../pipeline/pdfExtractor';
import {
  makeTextPdf,
  makeScannedPdf,
  makeMalformedPdf,
  makeEncryptedPdf,
  makePositionedPdf,
  makeMultiPagePdf,
  TEST_PDF_PASSWORD,
  TextRun,
} from './pdfFixtures';

const bytes = (b: Buffer): Uint8Array => new Uint8Array(b);

describe('Task 3 — generic PDF text extraction', () => {
  describe('single-page extraction', () => {
    it('extracts one page with positioned text cells', async () => {
      const result = await extractDocument(bytes(makeTextPdf('Hello 123')));
      expect(result.ok).toBe(true);
      if (result.ok) {
        const doc = result.document;
        expect(doc.pages).toHaveLength(1);
        expect(doc.pages[0].pageNumber).toBe(1);
        expect(doc.totalTextItems).toBeGreaterThan(0);
        expect(doc.isLikelyScanned).toBe(false);
      }
    });

    it('populates every cell with text, x, y, width, height', async () => {
      const result = await extractDocument(bytes(makeTextPdf('Coordinate check')));
      expect(result.ok).toBe(true);
      if (result.ok) {
        const cells = result.document.pages[0].lines.flatMap((l) => l.cells);
        expect(cells.length).toBeGreaterThan(0);
        for (const c of cells) {
          expect(typeof c.text).toBe('string');
          expect(c.text.length).toBeGreaterThan(0);
          expect(typeof c.x).toBe('number');
          expect(typeof c.y).toBe('number');
          expect(typeof c.width).toBe('number');
          expect(typeof c.height).toBe('number');
          expect(c.height).toBeGreaterThan(0);
        }
      }
    });
  });

  describe('multi-page extraction & page boundaries', () => {
    it('extracts all pages and preserves 1-based page numbers in order', async () => {
      const result = await extractDocument(bytes(makeMultiPagePdf(3)));
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.document.pages).toHaveLength(3);
        expect(result.document.pages.map((p) => p.pageNumber)).toEqual([1, 2, 3]);
        // Each page's content stays on its own page (boundary preserved).
        for (let i = 0; i < 3; i++) {
          const pageText = result.document.pages[i].lines.map((l) => l.text).join(' ');
          expect(pageText).toContain(`Page ${i + 1}`);
        }
      }
    });
  });

  describe('line grouping by Y', () => {
    const headerRow: TextRun[] = [
      { text: 'Date', x: 40, y: 700 },
      { text: 'Narration', x: 120, y: 700 },
      { text: 'Amount', x: 300, y: 700 },
    ];

    it('groups cells on approximately the same Y into a single line and orders L→R', async () => {
      // Same Y, deliberately provided out of left-to-right order.
      const runs: TextRun[] = [
        { text: 'Amount', x: 300, y: 700 },
        { text: 'Date', x: 40, y: 700 },
        { text: 'Narration', x: 120, y: 700 },
      ];
      const result = await extractDocument(bytes(makePositionedPdf(runs)));
      expect(result.ok).toBe(true);
      if (result.ok) {
        const line = result.document.pages[0].lines[0];
        // Cells sorted left-to-right by x regardless of input order.
        const xs = line.cells.map((c) => c.x);
        const sorted = [...xs].sort((a, b) => a - b);
        expect(xs).toEqual(sorted);
        // Reading order in the derived text follows x.
        expect(line.text.indexOf('Date')).toBeLessThan(line.text.indexOf('Narration'));
        expect(line.text.indexOf('Narration')).toBeLessThan(line.text.indexOf('Amount'));
      }
    });

    it('places clearly different Y positions on separate lines', async () => {
      const runs: TextRun[] = [
        ...headerRow,
        { text: 'row-one', x: 40, y: 680 },
        { text: 'row-two', x: 40, y: 660 },
      ];
      const result = await extractDocument(bytes(makePositionedPdf(runs)));
      expect(result.ok).toBe(true);
      if (result.ok) {
        const lines = result.document.pages[0].lines;
        expect(lines.length).toBeGreaterThanOrEqual(3);
        // Lines are ordered top-to-bottom (descending Y).
        for (let i = 1; i < lines.length; i++) {
          expect(lines[i - 1].y).toBeGreaterThanOrEqual(lines[i].y);
        }
      }
    });

    it('groups cells within the Y tolerance (sub-pixel jitter) into one line', async () => {
      const jitter = DEFAULT_LINE_Y_TOLERANCE / 2;
      const runs: TextRun[] = [
        { text: 'left', x: 40, y: 500 },
        { text: 'right', x: 200, y: 500 + jitter },
      ];
      const result = await extractDocument(bytes(makePositionedPdf(runs)));
      expect(result.ok).toBe(true);
      if (result.ok) {
        // Both cells within tolerance ⇒ a single line containing both.
        const lineWithBoth = result.document.pages[0].lines.find(
          (l) => l.text.includes('left') && l.text.includes('right')
        );
        expect(lineWithBoth).toBeDefined();
        expect(lineWithBoth?.cells.length).toBeGreaterThanOrEqual(2);
      }
    });

    it('handles multi-line content with varied spacing deterministically', async () => {
      const runs: TextRun[] = [
        { text: 'A', x: 40, y: 700 },
        { text: 'B', x: 40, y: 640 }, // large gap
        { text: 'C', x: 40, y: 620 }, // small gap
      ];
      const first = await extractDocument(bytes(makePositionedPdf(runs)));
      const second = await extractDocument(bytes(makePositionedPdf(runs)));
      expect(first.ok && second.ok).toBe(true);
      if (first.ok && second.ok) {
        const t1 = first.document.pages[0].lines.map((l) => l.text);
        const t2 = second.document.pages[0].lines.map((l) => l.text);
        expect(t1).toEqual(t2); // deterministic
        expect(t1.length).toBeGreaterThanOrEqual(3);
      }
    });

    it('preserves individual cells even after building line text', async () => {
      const runs: TextRun[] = [
        { text: 'X', x: 40, y: 700 },
        { text: 'Y', x: 120, y: 700 },
      ];
      const result = await extractDocument(bytes(makePositionedPdf(runs)));
      expect(result.ok).toBe(true);
      if (result.ok) {
        const line = result.document.pages[0].lines[0];
        // line.text is derived, but the underlying positioned cells remain.
        expect(line.cells.length).toBeGreaterThanOrEqual(2);
        expect(line.cells.every((c) => typeof c.x === 'number')).toBe(true);
      }
    });
  });

  describe('totalTextItems & scanned behavior', () => {
    it('counts total text items across the document', async () => {
      const result = await extractDocument(bytes(makeMultiPagePdf(2)));
      expect(result.ok).toBe(true);
      if (result.ok) {
        const cellCount = result.document.pages
          .flatMap((p) => p.lines)
          .flatMap((l) => l.cells).length;
        expect(result.document.totalTextItems).toBeGreaterThanOrEqual(cellCount);
        expect(result.document.totalTextItems).toBeGreaterThan(0);
      }
    });

    it('marks a text-less (scanned/image-only) PDF as isLikelyScanned with zero items', async () => {
      const result = await extractDocument(bytes(makeScannedPdf()));
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.document.totalTextItems).toBe(0);
        expect(result.document.isLikelyScanned).toBe(true);
        // Pages are still present (page boundaries preserved), just without text.
        expect(result.document.pages.length).toBeGreaterThanOrEqual(1);
      }
    });
  });

  describe('password-protected PDFs', () => {
    it('extracts an encrypted PDF when the correct password is supplied', async () => {
      const result = await extractDocument(bytes(makeEncryptedPdf()), TEST_PDF_PASSWORD);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.document.pages).toHaveLength(1);
        expect(result.document.totalTextItems).toBeGreaterThan(0);
      }
    });

    it('returns password_required when no password is supplied', async () => {
      const result = await extractDocument(bytes(makeEncryptedPdf()));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.outcome).toBe('password_required');
        expect(result.encrypted).toBe(true);
      }
    });

    it('returns password_incorrect when the wrong password is supplied', async () => {
      const result = await extractDocument(bytes(makeEncryptedPdf()), 'definitely-wrong');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.outcome).toBe('password_incorrect');
        expect(result.encrypted).toBe(true);
      }
    });
  });

  describe('malformed / error handling', () => {
    it('returns malformed for unreadable PDF bytes', async () => {
      const result = await extractDocument(bytes(makeMalformedPdf()));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.outcome).toBe('malformed');
      }
    });
  });

  describe('password confidentiality', () => {
    it('never writes the password to console during extraction', async () => {
      const spies = [
        jest.spyOn(console, 'log').mockImplementation(() => undefined),
        jest.spyOn(console, 'info').mockImplementation(() => undefined),
        jest.spyOn(console, 'warn').mockImplementation(() => undefined),
        jest.spyOn(console, 'error').mockImplementation(() => undefined),
      ];
      try {
        await extractDocument(bytes(makeEncryptedPdf()), TEST_PDF_PASSWORD);
        const output = spies
          .flatMap((s) => s.mock.calls)
          .flat()
          .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
          .join(' ');
        expect(output).not.toContain(TEST_PDF_PASSWORD);
      } finally {
        spies.forEach((s) => s.mockRestore());
      }
    });
  });
});
