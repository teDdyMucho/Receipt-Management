// Puts a photo on a PDF page. The office system keeps every receipt as a PDF, so a
// photo taken in the app is turned into one before it is saved. The photo itself is
// not changed: its bytes go into the PDF as they are.
// This file imports nothing, because scripts/move-app-receipts.mjs uses it too.

interface JpegInfo {
  width: number;
  height: number;
  colours: 1 | 3 | 4;
}

/** Reads the size from the JPEG's frame header. Null when it is not a JPEG we understand. */
export function jpegInfo(bytes: Uint8Array): JpegInfo | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    // Fill bytes and markers without a length.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }
    // SOF0-SOF15, without the three codes in that range that mean something else.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = bytes[at + 5]! * 256 + bytes[at + 6]!;
      const width = bytes[at + 7]! * 256 + bytes[at + 8]!;
      const colours = bytes[at + 9]!;
      return width > 0 && height > 0 && (colours === 1 || colours === 3 || colours === 4) ? { width, height, colours } : null;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    at += 2 + bytes[at + 2]! * 256 + bytes[at + 3]!;
  }
  return null;
}

/** A one-page PDF with the photo filling the page. Null when the photo cannot be read. */
export function jpegToPdf(jpeg: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const info = jpegInfo(jpeg);
  if (!info) return null;

  // The long side is as long as an A4 page (842 points).
  const scale = 842 / Math.max(info.width, info.height);
  const width = (info.width * scale).toFixed(2);
  const height = (info.height * scale).toFixed(2);
  const colourSpace = info.colours === 1 ? '/DeviceGray' : info.colours === 3 ? '/DeviceRGB' : '/DeviceCMYK /Decode [1 0 1 0 1 0 1 0]';
  const draw = `q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`;

  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  const add = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part;
    parts.push(bytes);
    size += bytes.length;
  };
  const object = (n: number, ...content: (string | Uint8Array)[]) => {
    offsets[n] = size;
    add(`${n} 0 obj\n`);
    content.forEach(add);
    add('\nendobj\n');
  };

  add('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  object(
    4,
    `<< /Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} /ColorSpace ${colourSpace} /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
    jpeg,
    '\nendstream',
  );
  object(5, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
  const table = size;
  add(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map((n) => `${String(offsets[n]).padStart(10, '0')} 00000 n \n`).join('')}`);
  add(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`);

  const pdf = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    pdf.set(part, at);
    at += part.length;
  }
  return pdf;
}
