import React, { useMemo } from 'react';
import { pdfPage } from '../lib/pdfPage';
import type { ViewerFile } from '../lib/viewer';

// Browser version. The browser's own PDF viewer shows the page at its printed size,
// which is tiny for a receipt, and phone browsers have no viewer inside a page. So the
// PDF is drawn to fill the width. Tapping it zooms in.
export function PdfView({ file }: { file: ViewerFile }) {
  const page = useMemo(() => {
    const data = /^data:[^,]*;base64,(.*)$/s.exec(file.uri)?.[1];
    return pdfPage(data ? { data } : { url: file.uri }, { tapToZoom: true });
  }, [file.uri]);
  return <iframe srcDoc={page} title={file.title} style={{ flex: 1, width: '100%', height: '100%', border: 0, backgroundColor: '#15171A' }} />;
}
