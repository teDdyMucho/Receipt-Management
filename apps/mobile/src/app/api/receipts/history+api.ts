import { route } from '../../../server/http';
import { historyPage } from '../../../server/listReceipts';
import { requireSession } from '../../../server/session';

// GET /api/receipts/history[?type=TYPE][&person=KEY][&search=TEXT][&cursor=NEXT] -> { receipts, total, next }
// Newest first, 100 at a time.
// /api/receipts/list stays for app versions that do not know this route.
export const GET = route(async (request) => {
  const user = await requireSession(request);
  const query = new URL(request.url).searchParams;
  return historyPage(user, {
    type: query.get('type'),
    person: query.get('person'),
    search: query.get('search'),
    cursor: query.get('cursor'),
  });
});
