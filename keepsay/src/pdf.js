// A one-page PDF at true size: the picture, cut marks, and a note for whoever
// finds it. No library: a PDF this small is just a few lines of text and an image.
const squeeze = async (u8) => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
const latin = (s) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7e\xa0-\xff]/g, '?').replace(/[\\()]/g, '\\$&');

/** rgb: width*height*3 bytes. Sizes in inches. lines: printed small, under the cut marks. */
export async function makePDF({ rgb, width, height, inchesW, inchesH, page = [8.27, 11.69], lines = [] }) {
  const W = page[0] * 72, H = page[1] * 72, w = inchesW * 72, h = inchesH * 72, x = (W - w) / 2, y = Math.max(90, (H - h) / 2 + 20);
  const parts = [], at = [];
  let size = 0;
  const put = (d) => { const b = typeof d === 'string' ? Uint8Array.from(d, (c) => c.charCodeAt(0)) : d; parts.push(b); size += b.length; };
  const obj = (n, head, body) => { at[n] = size; put(`${n} 0 obj\n${head}\n`); if (body) { put('stream\n'); put(body); put('\nendstream\n'); } put('endobj\n'); };
  const image = await squeeze(rgb);
  let art = `q ${w} 0 0 ${h} ${x} ${y} cm /Im Do Q 0.4 w 0.6 G\n`;
  for (const [cx, dx] of [[x, -1], [x + w, 1]]) for (const [cy, dy] of [[y, -1], [y + h, 1]]) art += `${cx + dx * 4} ${cy} m ${cx + dx * 16} ${cy} l S ${cx} ${cy + dy * 4} m ${cx} ${cy + dy * 16} l S\n`;
  const wide = Math.floor((W - x - 40) / 4.5), rows = lines.flatMap((t) => t.match(new RegExp(`.{1,${wide}}(?:\\s|$)`, 'g')) || []);
  rows.forEach((t, i) => { art += `BT /F 9 Tf 0.25 g ${x} ${y - 32 - i * 13} Td (${latin(t)}) Tj ET\n`; });
  put('%PDF-1.4\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None >> >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W.toFixed(2)} ${H.toFixed(2)}] /Contents 4 0 R /Resources << /XObject << /Im 5 0 R >> /Font << /F 6 0 R >> >> >>`);
  const a = Uint8Array.from(art, (c) => c.charCodeAt(0));
  obj(4, `<< /Length ${a.length} >>`, a);
  obj(5, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Interpolate false /Filter /FlateDecode /Length ${image.length} >>`, image);
  obj(6, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const xref = size;
  put(`xref\n0 7\n0000000000 65535 f \n${[1, 2, 3, 4, 5, 6].map((n) => String(at[n]).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}
