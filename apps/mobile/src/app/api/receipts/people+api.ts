import { route } from '../../../server/http';
import { historyPeople } from '../../../server/listReceipts';
import { requireSession } from '../../../server/session';

// GET /api/receipts/people -> { people: [{ key, name, receipts }] }   (staff only)
// Everyone who has receipts, for the user filter of the History screen.
export const GET = route(async (request) => {
  await requireSession(request, 'staff');
  return historyPeople();
});
