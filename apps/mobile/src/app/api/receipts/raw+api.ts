import { HttpError } from '../../../server/http';
import { rawFile } from '../../../server/receiptFile';

// GET /api/receipts/raw?id=&until=&key=  -> the PDF or photo itself.
// Opened by a browser or PDF viewer, which cannot send the app key or a session:
// the signed link from /api/receipts/file is what proves the right to see it.
export async function GET(request: Request): Promise<Response> {
  try {
    return await rawFile(request);
  } catch (e) {
    if (e instanceof HttpError) return Response.json({ error: e.message, code: e.code }, { status: e.status });
    console.error('[raw] unexpected error', e);
    return Response.json({ error: 'Something went wrong on the server.', code: 'server_error' }, { status: 500 });
  }
}
