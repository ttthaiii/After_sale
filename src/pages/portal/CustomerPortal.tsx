import { useEffect, useState } from 'react';
import { FolderOpen, Plus, Loader2 } from 'lucide-react';
import { db } from '../../lib/firebase';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { useAuth } from '../../context/AuthContext';
import { useWorkOrders } from '../../context/WorkOrderContext';
import CaseOpenModal from './CaseOpenModal';

// Status → Thai label + colors. Only 'open' is produced in Phase 2; the rest are
// declared now so the list is ready for the foreman-triage states in later phases.
const STATUS_META: Record<string, { label: string; bg: string; color: string }> = {
    open: { label: 'รอรับเรื่อง', bg: '#fef9c3', color: '#854d0e' },
    claimed: { label: 'รับเรื่องแล้ว', bg: '#dbeafe', color: '#1e40af' },
    rejected: { label: 'ตีกลับ', bg: '#fee2e2', color: '#991b1b' },
    escalated: { label: 'เปิดใบงานแล้ว', bg: '#e0e7ff', color: '#3730a3' },
    merged: { label: 'แนบกับงานเดิม', bg: '#f3e8ff', color: '#6b21a8' },
    closed: { label: 'ปิดเคส', bg: '#e2e8f0', color: '#475569' },
};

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

const CustomerPortal = () => {
    const { user } = useAuth();
    const { projects } = useWorkOrders();
    const [cases, setCases] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [modalOpen, setModalOpen] = useState(false);

    const projectName = (code: string) =>
        projects.find((p: any) => p.code === code || p.id === code)?.name || code;

    useEffect(() => {
        if (!user?.id) return;
        setLoading(true);
        // Only this customer's own cases. Sorted client-side to avoid needing a
        // Firestore composite index (where + orderBy on different fields).
        const q = query(collection(db, 'customerCases'), where('customerId', '==', user.id));
        const unsub = onSnapshot(
            q,
            (snap) => {
                const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
                rows.sort((a: any, b: any) => (toDate(b.createdAt)?.getTime() || 0) - (toDate(a.createdAt)?.getTime() || 0));
                setCases(rows);
                setLoading(false);
            },
            (err) => {
                console.error('Failed to load cases:', err);
                setLoading(false);
            }
        );
        return () => unsub();
    }, [user?.id]);

    return (
        <div>
            {/* Open a new case */}
            <button
                onClick={() => setModalOpen(true)}
                style={{
                    width: '100%', background: '#0f8a6a', color: '#fff', border: 'none',
                    borderRadius: '14px', padding: '0.95rem 1.2rem', fontWeight: 800, fontSize: '0.98rem',
                    cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                    gap: '8px', boxShadow: '0 6px 16px rgba(15, 138, 106, 0.28)', marginBottom: '1.25rem'
                }}
            >
                <Plus size={18} /> เปิดเคสใหม่
            </button>

            <div style={{ fontWeight: 800, color: '#0f172a', fontSize: '1rem', marginBottom: '0.75rem' }}>เคสของฉัน</div>

            {loading ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '2.5rem', color: '#0f8a6a' }}>
                    <Loader2 size={28} className="animate-spin" />
                </div>
            ) : cases.length === 0 ? (
                <div style={{
                    background: '#fff', borderRadius: '16px', border: '1px solid #e2e8f0',
                    padding: '2.5rem 1.5rem', textAlign: 'center'
                }}>
                    <div style={{ color: '#94a3b8', marginBottom: '0.75rem', display: 'flex', justifyContent: 'center' }}>
                        <FolderOpen size={40} />
                    </div>
                    <div style={{ fontWeight: 700, color: '#0f172a', fontSize: '1.05rem' }}>ยังไม่มีเคส</div>
                    <div style={{ color: '#64748b', fontSize: '0.9rem', marginTop: '0.35rem' }}>
                        กด "เปิดเคสใหม่" เพื่อแจ้งเรื่องถึงทีมช่าง
                    </div>
                </div>
            ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {cases.map((c) => {
                        const meta = STATUS_META[c.status] || STATUS_META.open;
                        return (
                            <div key={c.id} style={{
                                background: '#fff', borderRadius: '14px', border: '1px solid #e2e8f0',
                                padding: '1rem 1.1rem'
                            }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                                    <div style={{ fontWeight: 700, color: '#0f172a', fontSize: '0.98rem', lineHeight: 1.35 }}>{c.caseName}</div>
                                    <span style={{
                                        flexShrink: 0, background: meta.bg, color: meta.color, fontWeight: 700,
                                        fontSize: '0.72rem', padding: '4px 10px', borderRadius: '20px', whiteSpace: 'nowrap'
                                    }}>
                                        {meta.label}
                                    </span>
                                </div>
                                {c.details && (
                                    <div style={{ color: '#64748b', fontSize: '0.85rem', marginTop: '0.4rem', lineHeight: 1.45 }}>{c.details}</div>
                                )}
                                {Array.isArray(c.photos) && c.photos.length > 0 && (
                                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '0.6rem' }}>
                                        {c.photos.map((url: string) => (
                                            <img key={url} src={url} style={{ width: '56px', height: '56px', objectFit: 'cover', borderRadius: '8px', border: '1px solid #e2e8f0' }} />
                                        ))}
                                    </div>
                                )}
                                <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '0.6rem', color: '#94a3b8', fontSize: '0.76rem' }}>
                                    <span>🏢 {projectName(c.projectCode)}</span>
                                    {c.location && <span>📍 {c.location}</span>}
                                    {c.contactPhone && <span>📞 {c.contactPhone}</span>}
                                    {c.createdAt && <span>🕐 {formatDate(c.createdAt)}</span>}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            <CaseOpenModal isOpen={modalOpen} onClose={() => setModalOpen(false)} />
        </div>
    );
};

export default CustomerPortal;
