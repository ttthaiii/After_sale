import { useEffect, useState } from 'react';
import { Inbox, MapPin, Phone, Clock, Eye, CheckCircle2, XCircle, ArrowUpRight, Link2, History, ChevronDown, ChevronUp, FileText } from 'lucide-react';
import { db } from '../lib/firebase';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { useAuth } from '../context/AuthContext';
import { useWorkOrders } from '../context/WorkOrderContext';
import RejectCaseModal from './RejectCaseModal';
import MergeCaseModal from './MergeCaseModal';
import ForemanReportModal from './ForemanReportModal';
import CaseDetailModal from './CaseDetailModal';

// Phase 3A + 3B — the foreman-facing intake bucket. Customer-opened cases routed to
// this foreman (their id in responsibleForemanIds) surface here, SEPARATE from the
// workOrders drafts/tracking below. A foreman can "รับงาน" (claim) an open case, then
// triage it 3 ways: รีเจค (preset reason) / ต่อยอด (open a real WO) / ผสาน (attach a
// read-only reference to an existing WO). All three run through the shared resolveCase
// primitive. Renders nothing when the foreman has no active customer cases.
//
// Self-contained (own Firestore subscription) so Entry.tsx only needs a one-line mount.

const toDate = (ts: any): Date | null => {
    if (!ts) return null;
    if (typeof ts.toDate === 'function') return ts.toDate();
    if (ts.seconds) return new Date(ts.seconds * 1000);
    const d = new Date(ts);
    return isNaN(d.getTime()) ? null : d;
};

const formatDate = (ts: any): string => {
    const d = toDate(ts);
    if (!d) return '';
    return d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' }) +
        ' ' + d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
};

const CustomerCaseBucket = () => {
    const { user } = useAuth();
    const { projects } = useWorkOrders();
    const [cases, setCases] = useState<any[]>([]);
    const [history, setHistory] = useState<any[]>([]);
    const [showHistory, setShowHistory] = useState(false);
    const [detailTarget, setDetailTarget] = useState<any | null>(null);
    const [rejectTarget, setRejectTarget] = useState<any | null>(null);
    const [mergeTarget, setMergeTarget] = useState<any | null>(null);
    const [escalateTarget, setEscalateTarget] = useState<any | null>(null);

    const projectName = (code: string) =>
        projects.find((p: any) => p.code === code || p.id === code)?.name || code;

    const myProjectsKey = (user?.assignedProjects || []).join(',');
    useEffect(() => {
        if (!user?.id) return;
        const myProjects: string[] = user.assignedProjects || [];

        // Routing = LIVE by the foreman's CURRENT projects, so a foreman added to a
        // project later immediately sees that project's existing cases — PLUS a frozen
        // match on responsibleForemanIds, so a cross-project "support" foreman assigned
        // at case-open time still sees it even if that project isn't in their list.
        // Each condition is a single-field query (no composite index); results from all
        // subscriptions are merged + de-duped by doc id. projectCode uses `in` (max 10),
        // so projects are chunked into groups of 10.
        const buckets: Record<string, any[]> = {};
        const recompute = () => {
            const byId = new Map<string, any>();
            Object.values(buckets).forEach((arr) => arr.forEach((c) => byId.set(c.id, c)));
            const all = Array.from(byId.values());
            // Active queue. 'drafting' = a seeded Draft WO exists but isn't submitted yet; it
            // stays here (read-only pointer) so the foreman remembers to finish it in the draft zone.
            const active = all.filter((c: any) => c.status === 'open' || c.status === 'claimed' || c.status === 'drafting');
            active.sort((a: any, b: any) => (toDate(b.createdAt)?.getTime() || 0) - (toDate(a.createdAt)?.getTime() || 0));
            setCases(active);
            // History = cases THIS foreman resolved (what I did with cases I took).
            const mine = all.filter((c: any) => ['rejected', 'merged', 'escalated', 'closed'].includes(c.status) && c.resolvedByForemanId === user.id);
            mine.sort((a: any, b: any) => (toDate(b.resolvedAt || b.updatedAt)?.getTime() || 0) - (toDate(a.resolvedAt || a.updatedAt)?.getTime() || 0));
            setHistory(mine);
        };

        const unsubs: Array<() => void> = [];
        const onErr = (e: any) => console.error('Failed to load customer cases:', e);

        for (let i = 0; i < myProjects.length; i += 10) {
            const chunk = myProjects.slice(i, i + 10);
            const key = `proj${i}`;
            const q = query(collection(db, 'customerCases'), where('projectCode', 'in', chunk));
            unsubs.push(onSnapshot(q, (snap) => { buckets[key] = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })); recompute(); }, onErr));
        }

        const qResp = query(collection(db, 'customerCases'), where('responsibleForemanIds', 'array-contains', user.id));
        unsubs.push(onSnapshot(qResp, (snap) => { buckets['resp'] = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })); recompute(); }, onErr));

        return () => unsubs.forEach((u) => u());
    }, [user?.id, myProjectsKey]);

    // Only foremen have an intake bucket; stay invisible when there's nothing to act on
    // and no history to reference.
    if (user?.role !== 'Foreman' || (cases.length === 0 && history.length === 0)) return null;

    const HIST_META: Record<string, { label: string; color: string; bg: string }> = {
        rejected: { label: 'รีเจค', color: '#991b1b', bg: '#fee2e2' },
        merged: { label: 'ผสาน', color: '#6b21a8', bg: '#f3e8ff' },
        escalated: { label: 'ต่อยอด', color: '#3730a3', bg: '#e0e7ff' },
        closed: { label: 'ปิด', color: '#475569', bg: '#e2e8f0' },
    };
    const histCounts: Record<string, number> = { rejected: 0, merged: 0, escalated: 0, closed: 0 };
    history.forEach((h) => { if (histCounts[h.status] !== undefined) histCounts[h.status]++; });

    const actionBtn: React.CSSProperties = {
        display: 'inline-flex', alignItems: 'center', gap: '5px', border: '1px solid #e2e8f0',
        background: '#fff', borderRadius: '9px', padding: '7px 12px', fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer',
    };

    return (
        <section style={{ marginBottom: '1.5rem' }}>
            {cases.length > 0 && (<>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '0.75rem' }}>
                <div style={{ background: '#e4f5ee', color: '#0a6650', padding: '8px', borderRadius: '10px', display: 'flex' }}>
                    <Inbox size={18} />
                </div>
                <h2 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, color: '#111827' }}>เปิดใบงานจากลูกค้า</h2>
                <span style={{ background: '#0f8a6a', color: '#fff', fontWeight: 700, fontSize: '0.72rem', padding: '2px 9px', borderRadius: '20px' }}>
                    {cases.length}
                </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {cases.map((c) => {
                    const isDrafting = c.status === 'drafting';
                    const isClaimed = c.status === 'claimed';
                    const accent = isDrafting ? '#6366f1' : isClaimed ? '#3b82f6' : '#f59e0b';
                    const badge = isDrafting
                        ? { bg: '#e0e7ff', color: '#3730a3', label: 'กำลังจัดทำใบงาน' }
                        : isClaimed
                            ? { bg: '#dbeafe', color: '#1e40af', label: 'รับเรื่องแล้ว' }
                            : { bg: '#fef3c7', color: '#92400e', label: 'รอรับเรื่อง' };
                    return (
                        <div key={c.id} style={{
                            background: '#fff', borderRadius: '14px', border: '1px solid #e2e8f0',
                            borderLeft: `4px solid ${accent}`, padding: '1rem 1.1rem'
                        }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                                <div>
                                    <div style={{ fontWeight: 800, color: '#0f172a', fontSize: '1rem', lineHeight: 1.3 }}>{c.caseName}</div>
                                    <div style={{ color: '#64748b', fontSize: '0.8rem', marginTop: '2px' }}>
                                        โดย {c.customerName || 'ลูกค้า'} · {projectName(c.projectCode)}
                                    </div>
                                </div>
                                <span style={{
                                    flexShrink: 0, fontWeight: 700, fontSize: '0.72rem', padding: '4px 10px', borderRadius: '20px',
                                    background: badge.bg, color: badge.color, whiteSpace: 'nowrap'
                                }}>
                                    {badge.label}
                                </span>
                            </div>

                            {c.details && (
                                <div style={{ color: '#475569', fontSize: '0.85rem', marginTop: '0.5rem', lineHeight: 1.45 }}>{c.details}</div>
                            )}

                            {Array.isArray(c.photos) && c.photos.length > 0 && (
                                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '0.6rem' }}>
                                    {c.photos.map((url: string) => (
                                        <img key={url} src={url} style={{ width: '60px', height: '60px', objectFit: 'cover', borderRadius: '8px', border: '1px solid #e2e8f0' }} />
                                    ))}
                                </div>
                            )}

                            <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap', marginTop: '0.65rem', color: '#94a3b8', fontSize: '0.78rem' }}>
                                {c.location && <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><MapPin size={13} /> {c.location}</span>}
                                {c.contactPhone && <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><Phone size={13} /> {c.contactPhone}</span>}
                                {c.createdAt && <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><Clock size={13} /> {formatDate(c.createdAt)}</span>}
                            </div>

                            {isDrafting ? (
                                // A seeded Draft WO exists — the foreman finishes & submits it in the
                                // "แบบร่างจากลูกค้า" zone below. No triage buttons here (avoids double action).
                                <div style={{ marginTop: '0.85rem', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', borderTop: '1px dashed #e2e8f0', paddingTop: '0.75rem', color: '#4338ca', fontWeight: 700, fontSize: '0.82rem' }}>
                                    <FileText size={15} />
                                    สร้างแบบร่างใบงานแล้ว{c.linkedWorkOrderId ? ` (${c.linkedWorkOrderId})` : ''} — ไปกรอกต่อ/ส่งที่โซน “แบบร่างจากลูกค้า” ด้านล่าง
                                </div>
                            ) : !isClaimed ? (
                                <div style={{ marginTop: '0.85rem', display: 'flex', justifyContent: 'flex-end' }}>
                                    <button
                                        onClick={() => setDetailTarget(c)}
                                        style={{
                                            display: 'inline-flex', alignItems: 'center', gap: '6px',
                                            background: '#0f8a6a', color: '#fff', border: 'none',
                                            borderRadius: '10px', padding: '8px 16px', fontWeight: 700, fontSize: '0.85rem',
                                            cursor: 'pointer'
                                        }}
                                    >
                                        <Eye size={16} /> ดูรายละเอียด / รับงาน
                                    </button>
                                </div>
                            ) : (
                                <div style={{ marginTop: '0.85rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', borderTop: '1px dashed #e2e8f0', paddingTop: '0.75rem' }}>
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: '#1e40af', fontWeight: 700, fontSize: '0.82rem' }}>
                                        <CheckCircle2 size={15} /> รับโดย {c.claimedByForemanName || 'คุณ'}
                                    </span>
                                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                        <button onClick={() => setRejectTarget(c)} style={{ ...actionBtn, color: '#dc2626', borderColor: '#fecaca' }}><XCircle size={14} /> รีเจค</button>
                                        <button onClick={() => setEscalateTarget(c)} style={{ ...actionBtn, color: '#0a6650', borderColor: '#bbf7d0' }}><ArrowUpRight size={14} /> ต่อยอด</button>
                                        <button onClick={() => setMergeTarget(c)} style={{ ...actionBtn, color: '#7c3aed', borderColor: '#ddd6fe' }}><Link2 size={14} /> ผสาน</button>
                                    </div>
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
            </>)}

            {/* #3 — history of customer cases THIS foreman resolved, for reference. */}
            {history.length > 0 && (
                <div style={{ marginTop: cases.length > 0 ? '1.25rem' : 0 }}>
                    <button
                        onClick={() => setShowHistory((v) => !v)}
                        style={{ width: '100%', display: 'flex', alignItems: 'center', gap: '10px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '0.7rem 1rem', cursor: 'pointer', textAlign: 'left' }}
                    >
                        <History size={16} color="#64748b" />
                        <span style={{ fontWeight: 800, color: '#334155', fontSize: '0.92rem' }}>ประวัติเคสลูกค้า</span>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            {(['rejected', 'merged', 'escalated', 'closed'] as const).map((s) => histCounts[s] > 0 && (
                                <span key={s} style={{ background: HIST_META[s].bg, color: HIST_META[s].color, fontWeight: 700, fontSize: '0.7rem', padding: '2px 9px', borderRadius: '12px' }}>{HIST_META[s].label} {histCounts[s]}</span>
                            ))}
                        </div>
                        <span style={{ marginLeft: 'auto', color: '#94a3b8', display: 'flex' }}>{showHistory ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</span>
                    </button>
                    {showHistory && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '10px' }}>
                            {history.map((h) => {
                                const m = HIST_META[h.status] || HIST_META.closed;
                                return (
                                    <div key={h.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '0.6rem 0.9rem' }}>
                                        <div style={{ minWidth: 0 }}>
                                            <div style={{ fontWeight: 700, color: '#0f172a', fontSize: '0.88rem' }}>{h.caseName}</div>
                                            <div style={{ color: '#94a3b8', fontSize: '0.74rem' }}>{projectName(h.projectCode)}{h.location ? ` · ${h.location}` : ''} · {formatDate(h.resolvedAt || h.updatedAt)}</div>
                                        </div>
                                        <span style={{ flexShrink: 0, background: m.bg, color: m.color, fontWeight: 700, fontSize: '0.72rem', padding: '3px 10px', borderRadius: '20px' }}>{m.label}</span>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            <CaseDetailModal
                isOpen={!!detailTarget}
                onClose={() => setDetailTarget(null)}
                caseItem={detailTarget}
                onReject={(c) => { setDetailTarget(null); setRejectTarget(c); }}
                onMerge={(c) => { setDetailTarget(null); setMergeTarget(c); }}
            />
            <RejectCaseModal isOpen={!!rejectTarget} onClose={() => setRejectTarget(null)} caseItem={rejectTarget} />
            <MergeCaseModal isOpen={!!mergeTarget} onClose={() => setMergeTarget(null)} caseItem={mergeTarget} />
            {/* ต่อยอด (Phase C): open a WO form SEEDED from the case. The modal itself tags the
                new WO with the case id and drives the case status — Save Draft parks it in the
                "แบบร่างจากลูกค้า" zone (case → 'drafting'); Submit sends it (case → 'escalated'). */}
            <ForemanReportModal
                isOpen={!!escalateTarget}
                onClose={() => setEscalateTarget(null)}
                initialWorkType="AfterSale"
                seedCase={escalateTarget}
            />
        </section>
    );
};

export default CustomerCaseBucket;
