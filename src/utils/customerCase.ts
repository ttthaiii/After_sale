import { db } from '../lib/firebase';
import { doc, updateDoc, arrayUnion, serverTimestamp } from 'firebase/firestore';

// Phase 3B — the ONE shared primitive behind all three foreman triage actions
// (reject / escalate / merge): resolve a customer case to a new status AND push a
// customer-facing message into its tracking thread, in a single write. Keeping this
// in one place means the customer loop (Phase 4) reads a consistent `messages` log
// and `status` no matter which action produced it.
//
// Note: serverTimestamp() cannot live inside an array element, so the message's own
// `at` uses an ISO string; the doc's `updatedAt` still uses the server clock.

export type CaseStatus = 'open' | 'claimed' | 'rejected' | 'escalated' | 'merged' | 'closed';

interface ResolveCaseArgs {
    caseId: string;
    status: CaseStatus;
    customerMessage: string;          // what the customer sees (softened)
    foremanId?: string;
    foremanName?: string;
    extra?: Record<string, any>;      // action-specific fields (rejectReason / linkedWorkOrderId / evidenceSnapshot)
}

export const resolveCase = async ({ caseId, status, customerMessage, foremanId, foremanName, extra }: ResolveCaseArgs) => {
    await updateDoc(doc(db, 'customerCases', caseId), {
        status,
        resolvedByForemanId: foremanId || '',
        resolvedByForemanName: foremanName || '',
        resolvedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        messages: arrayUnion({
            by: 'foreman',
            foremanName: foremanName || '',
            text: customerMessage,
            at: new Date().toISOString(),
        }),
        ...(extra || {}),
    });
};
