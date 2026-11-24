import { db } from '../lib/firebase';
import { doc, updateDoc, arrayUnion, serverTimestamp, deleteField } from 'firebase/firestore';

// Phase 3B — the ONE shared primitive behind all three foreman triage actions
// (reject / escalate / merge): resolve a customer case to a new status AND push a
// customer-facing message into its tracking thread, in a single write. Keeping this
// in one place means the customer loop (Phase 4) reads a consistent `messages` log
// and `status` no matter which action produced it.
//
// Note: serverTimestamp() cannot live inside an array element, so the message's own
// `at` uses an ISO string; the doc's `updatedAt` still uses the server clock.

// 'drafting' = the foreman chose "ต่อยอด" and a seeded Draft WO now exists, but it has NOT
// been submitted for approval yet. An intermediate state so the customer is told the team is
// preparing the work order — NOT the premature "เปิดใบงานแล้ว" — until the WO is actually sent.
export type CaseStatus = 'open' | 'claimed' | 'drafting' | 'rejected' | 'escalated' | 'merged' | 'closed';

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

// "ต่อยอด" (Phase C): a seeded Draft WO now exists for this case, but is NOT yet submitted.
// Move the case to the intermediate 'drafting' state and remember the WO id. Deliberately
// does NOT set resolvedBy/resolvedAt (the case isn't resolved — it's still in progress) and
// sends NO customer message, so re-saving the draft is idempotent and never spams the thread.
// The 'drafting' status label itself tells the customer the team is preparing the work order.
export const markCaseDrafting = async ({ caseId, woId, foremanId, foremanName }: { caseId: string; woId: string; foremanId?: string; foremanName?: string }) => {
    await updateDoc(doc(db, 'customerCases', caseId), {
        status: 'drafting',
        linkedWorkOrderId: woId,
        draftingByForemanId: foremanId || '',
        draftingByForemanName: foremanName || '',
        updatedAt: serverTimestamp(),
    });
};

// The seeded Draft WO was deleted before being submitted — return the case to 'claimed' so the
// foreman can triage it again, and clear the dangling draft link. No customer message: from the
// customer's side nothing visible changed (they only ever saw "กำลังจัดทำใบงาน").
export const revertCaseFromDraft = async (caseId: string) => {
    await updateDoc(doc(db, 'customerCases', caseId), {
        status: 'claimed',
        linkedWorkOrderId: deleteField(),
        updatedAt: serverTimestamp(),
    });
};
