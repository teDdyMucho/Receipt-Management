// A small web page that draws a PDF with pdf.js, every page as wide as the screen
// (up to 900 pixels, so a receipt is not enormous on a computer).
// Used where the built-in viewer is missing or shows the page too small: the Android
// app and browsers. (An iPhone shows a PDF well by itself.)

const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174';

/** Where the PDF comes from: an address, or the file itself as base64. */
export type PdfSource = { url: string } | { data: string };

interface Options {
  /** Tap the page to make it larger, and again to go back. For browsers, where pinching does not zoom a frame. */
  tapToZoom?: boolean;
}

export function pdfPage(source: PdfSource, { tapToZoom = false }: Options = {}): string {
  // "<" is escaped so nothing in the source can end the script.
  const src = JSON.stringify(source).replace(/</g, '\\u003c');
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5">
<style>
html,body{margin:0;min-height:100%;background:#15171A}
body{display:flex;flex-direction:column;justify-content:safe center;min-height:100vh}
canvas{display:block;width:100%;max-width:900px;height:auto;margin:0 auto 8px;flex:none${tapToZoom ? ';cursor:zoom-in' : ''}}
.large canvas{width:min(220%,1800px);max-width:none;margin-left:0;cursor:zoom-out}
p{color:#fff;font:16px sans-serif;padding:24px;text-align:center}
</style></head><body><p id="note">Loading...</p>
<script src="${PDFJS}/pdf.min.js"></script>
<script>
(async function () {
  var note = document.getElementById('note');
  try {
    pdfjsLib.GlobalWorkerOptions.workerSrc = '${PDFJS}/pdf.worker.min.js';
    var src = ${src};
    var doc = await pdfjsLib.getDocument(src.data ? { data: atob(src.data) } : { url: src.url }).promise;
    for (var i = 1; i <= doc.numPages; i++) {
      var page = await doc.getPage(i);
      // About 1600 pixels wide whatever size the page says it is, so small pages stay sharp.
      var viewport = page.getViewport({ scale: Math.min(8, 1600 / page.getViewport({ scale: 1 }).width) });
      var canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: viewport }).promise;
      note.remove();
      document.body.appendChild(canvas);
    }
  } catch (e) {
    if (note.isConnected) note.textContent = 'This PDF could not be shown here. Use the open button at the top.';
  }
  ${tapToZoom ? "document.body.addEventListener('click', function (e) { if (e.target.tagName === 'CANVAS') document.body.classList.toggle('large'); });" : ''}
})();
</script></body></html>`;
}
