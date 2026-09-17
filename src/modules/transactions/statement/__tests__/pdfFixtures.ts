/**
 * Synthetic PDF fixtures for Task 2 tests.
 *
 * All fixtures are generated PROGRAMMATICALLY at test time — no real bank
 * statements, account numbers, or real passwords are committed. The encrypted
 * fixture uses a throwaway, test-only password constant.
 */

import crypto from 'crypto';

/** Test-only password for the synthetic encrypted PDF. NOT a real credential. */
export const TEST_PDF_PASSWORD = 'test123';

/** A valid, unprotected, text-based PDF (single page, one text run). */
export function makeTextPdf(text = 'Hello 123'): Buffer {
  const content = Buffer.from(`BT /F1 18 Tf 20 100 Td (${text}) Tj ET`, 'latin1');
  const parts: Buffer[] = [];
  const add = (s: string | Buffer): void => {
    parts.push(Buffer.isBuffer(s) ? s : Buffer.from(s, 'latin1'));
  };
  add('%PDF-1.4\n');
  add('1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n');
  add('2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n');
  add(
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n'
  );
  add(`4 0 obj<</Length ${content.length}>>stream\n`);
  add(content);
  add('\nendstream endobj\n');
  add('5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n');
  add('trailer<</Root 1 0 R>>\n%%EOF');
  return Buffer.concat(parts);
}

/** A valid PDF page with NO text content (simulates a scanned/image-only page). */
export function makeScannedPdf(): Buffer {
  const parts: Buffer[] = [];
  const add = (s: string): void => {
    parts.push(Buffer.from(s, 'latin1'));
  };
  add('%PDF-1.4\n');
  add('1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n');
  add('2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n');
  // Page with an empty content stream → zero text items.
  add('3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R>>endobj\n');
  add('4 0 obj<</Length 0>>stream\n\nendstream endobj\n');
  add('trailer<</Root 1 0 R>>\n%%EOF');
  return Buffer.concat(parts);
}

/** Bytes that start with %PDF- but are otherwise garbage → malformed PDF. */
export function makeMalformedPdf(): Buffer {
  return Buffer.from('%PDF-1.4\nthis is not a real pdf body\n%%EOF', 'latin1');
}

/** A non-PDF file (e.g. an .xlsx-looking payload) — wrong magic bytes. */
export function makeNonPdf(): Buffer {
  return Buffer.from('PK\u0003\u0004 not a pdf at all', 'latin1');
}

// --- Encrypted PDF (RC4, V1/R2) with a known test password ---

const PAD = Buffer.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

function rc4(key: Buffer, data: Buffer): Buffer {
  const s: number[] = [];
  for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  let a = 0;
  let b = 0;
  for (let k = 0; k < data.length; k++) {
    a = (a + 1) & 255;
    b = (b + s[a]) & 255;
    [s[a], s[b]] = [s[b], s[a]];
    out[k] = data[k] ^ s[(s[a] + s[b]) & 255];
  }
  return out;
}

function padPass(p: string): Buffer {
  return Buffer.concat([Buffer.from(p, 'latin1'), PAD]).subarray(0, 32);
}

/**
 * Build a minimal RC4-encrypted PDF whose user password is TEST_PDF_PASSWORD.
 * pdf.js reports PasswordException(code 1) without a password, code 2 with a
 * wrong password, and opens (1 text item) with the correct one.
 */
export function makeEncryptedPdf(): Buffer {
  const fileId = crypto.randomBytes(16);
  const P = -44;

  const ownerKey = crypto.createHash('md5').update(padPass(TEST_PDF_PASSWORD)).digest();
  const O = rc4(ownerKey.subarray(0, 5), padPass(TEST_PDF_PASSWORD));

  const pBuf = Buffer.alloc(4);
  pBuf.writeInt32LE(P, 0);
  const keyMd5 = crypto
    .createHash('md5')
    .update(padPass(TEST_PDF_PASSWORD))
    .update(O)
    .update(pBuf)
    .update(fileId)
    .digest();
  const encKey = keyMd5.subarray(0, 5);
  const U = rc4(encKey, PAD);

  const objKey = (num: number, gen: number): Buffer => {
    const b = Buffer.concat([
      encKey,
      Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255]),
    ]);
    return crypto
      .createHash('md5')
      .update(b)
      .digest()
      .subarray(0, Math.min(encKey.length + 5, 16));
  };

  const content = Buffer.from('BT /F1 18 Tf 20 100 Td (Hello 123) Tj ET', 'latin1');
  const encContent = rc4(objKey(4, 0), content);
  const hex = (b: Buffer): string => b.toString('hex').toUpperCase();

  const parts: Buffer[] = [];
  const add = (s: string | Buffer): void => {
    parts.push(Buffer.isBuffer(s) ? s : Buffer.from(s, 'latin1'));
  };
  add('%PDF-1.4\n');
  add('1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n');
  add('2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n');
  add(
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n'
  );
  add(`4 0 obj<</Length ${encContent.length}>>stream\n`);
  add(encContent);
  add('\nendstream endobj\n');
  add('5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n');
  add(`6 0 obj<</Filter/Standard/V 1/R 2/O <${hex(O)}>/U <${hex(U)}>/P ${P}>>endobj\n`);
  add(`trailer<</Root 1 0 R/Encrypt 6 0 R/ID[<${hex(fileId)}><${hex(fileId)}>]>>\n%%EOF`);
  return Buffer.concat(parts);
}

// --- Fixtures added for Task 3 (generic extraction) ---

/** A positioned text run for the multi-line fixture. */
export interface TextRun {
  /** Text content. */
  text: string;
  /** X (left) in PDF units. */
  x: number;
  /** Y (baseline) in PDF units. */
  y: number;
  /** Font size (points). */
  size?: number;
}

/**
 * A single-page PDF with explicitly positioned text runs, so line-grouping and
 * left-to-right ordering can be asserted deterministically. Each run becomes its
 * own text item; runs sharing (approximately) the same Y should group into one
 * ExtractedLine.
 */
export function makePositionedPdf(runs: TextRun[], mediaBox = [0, 0, 400, 800]): Buffer {
  const body = runs
    .map((r) => `BT /F1 ${r.size ?? 12} Tf ${r.x} ${r.y} Td (${escapePdfText(r.text)}) Tj ET`)
    .join('\n');
  const content = Buffer.from(body, 'latin1');
  const parts: Buffer[] = [];
  const add = (s: string | Buffer): void => {
    parts.push(Buffer.isBuffer(s) ? s : Buffer.from(s, 'latin1'));
  };
  add('%PDF-1.4\n');
  add('1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n');
  add('2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n');
  add(
    `3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[${mediaBox.join(
      ' '
    )}]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n`
  );
  add(`4 0 obj<</Length ${content.length}>>stream\n`);
  add(content);
  add('\nendstream endobj\n');
  add('5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n');
  add('trailer<</Root 1 0 R>>\n%%EOF');
  return Buffer.concat(parts);
}

/** Escape parentheses/backslashes for a PDF literal string. */
function escapePdfText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * A multi-page PDF where page N contains the text `Page N line`. Used to assert
 * page-count and page-boundary preservation.
 */
export function makeMultiPagePdf(pageCount: number): Buffer {
  const parts: Buffer[] = [];
  const add = (s: string | Buffer): void => {
    parts.push(Buffer.isBuffer(s) ? s : Buffer.from(s, 'latin1'));
  };
  add('%PDF-1.4\n');
  add('1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n');

  // Object numbering: catalog=1, pages=2, then per page: page obj + content obj,
  // and a single shared font object at the end.
  const pageObjNums: number[] = [];
  let objNum = 3;
  const pageChunks: Buffer[] = [];
  for (let i = 0; i < pageCount; i++) {
    const pageObj = objNum++;
    const contentObj = objNum++;
    pageObjNums.push(pageObj);
    const stream = `BT /F1 14 Tf 40 700 Td (Page ${i + 1} line) Tj ET`;
    pageChunks.push(
      Buffer.from(
        `${pageObj} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 800]/Contents ${contentObj} 0 R/Resources<</Font<</F1 ${'FONT'} 0 R>>>>>>endobj\n` +
          `${contentObj} 0 obj<</Length ${stream.length}>>stream\n${stream}\nendstream endobj\n`,
        'latin1'
      )
    );
  }
  const fontObj = objNum++;
  // Patch the placeholder font ref.
  const kids = pageObjNums.map((n) => `${n} 0 R`).join(' ');
  add(`2 0 obj<</Type/Pages/Kids[${kids}]/Count ${pageCount}>>endobj\n`);
  for (const chunk of pageChunks) {
    add(chunk.toString('latin1').replace(/\/F1 FONT 0 R/g, `/F1 ${fontObj} 0 R`));
  }
  add(`${fontObj} 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n`);
  add('trailer<</Root 1 0 R>>\n%%EOF');
  return Buffer.concat(parts);
}
