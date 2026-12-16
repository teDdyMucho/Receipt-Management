import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { readReceiptBase64 } from '../lib/files';
import { pdfPage } from '../lib/pdfPage';
import type { ViewerFile } from '../lib/viewer';

// Phone version (PdfView.web.tsx is the browser one).
// iPhone: the system web view shows a PDF by itself.
// Android: the system web view cannot, so the pages are drawn with pdf.js.

export function PdfView({ file }: { file: ViewerFile }) {
  // Android only: the page that draws the PDF. A file on the phone is put in it as base64.
  const [page, setPage] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    let cancelled = false;
    void (async () => {
      const base64 = file.localPath ? await readReceiptBase64(file.localPath) : null;
      if (!cancelled) setPage(pdfPage(base64 ? { data: base64 } : { url: file.uri }));
    })();
    return () => {
      cancelled = true;
    };
  }, [file]);

  if (Platform.OS === 'ios') {
    return <WebView source={{ uri: file.uri }} originWhitelist={['*']} allowFileAccess allowingReadAccessToURL={file.uri} style={styles.view} />;
  }
  if (!page) {
    return (
      <View style={styles.waiting}>
        <ActivityIndicator color="#FFFFFF" />
      </View>
    );
  }
  return (
    <WebView
      source={{ html: page, baseUrl: 'https://localhost' }}
      originWhitelist={['*']}
      style={styles.view}
    />
  );
}

const styles = StyleSheet.create({
  view: { flex: 1, backgroundColor: '#15171A' },
  waiting: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
