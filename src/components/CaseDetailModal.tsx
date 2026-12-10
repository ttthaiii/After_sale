import { useState } from 'react';
import { X, MapPin, Phone, Clock, HandHelping, Loader2, User, Building2, XCircle, Link2 } from 'lucide-react';
import { db } from '../lib/firebase';
import { doc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { useAuth } from '../context/AuthContext';
import { useWorkOrders } from '../context/WorkOrderContext';

interface CaseDetailModalProps {
    isOpen: boolean;
    onClose: () => void;
    caseItem: any | null;
    // When present, a foreman can triage the case straight from this detail view
    // (without claiming first). Each handler closes this modal and opens the matching
    // triage modal (Reject/Merge), which carries its own confirm step.
    onReject?: (c: any) => void;
    onMerge?: (c: any) => void;
}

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

// Phase 3B refinement — the foreman reviews the FULL case here before claiming. Claim
// is a deliberate two-step (รับงาน → ยืนยัน) in-app confirm (NOT window.confirm, which
// the app's browser pane blocks), so claiming never happens on a single stray tap.
const CaseDetailModal = ({ isOpen, onClose, caseItem, onReject, onMerge }: CaseDetailModalProps) => {
    const { user } = useAuth();
    const { projects } = useWorkOrders();
    const [confirming, setConfirming] = useState(false);
    const [claiming, setClaiming] = useState(false);
    const [preview, setPreview] = useState<string | null>(null);

    if (!isOpen || !caseItem) return null;

    const projectName = projects.find((p: any) => p.code === caseItem.projectCode || p.id === caseItem.projectCode)?.name || caseItem.projectCode;
    const isOpenStatus = caseItem.status === 'open';

    const handleClose = () => { setConfirming(false); setClaiming(false); setPreview(null); onClose(); };

    const doClaim = async () => {
        if (!user) return;
        setClaiming(true);
        try {
            await updateDoc(doc(db, 'customerCases', caseItem.id), {
                status: 'claimed',
                claimedByForemanId: user.id,
                claimedByForemanName: user.name || '',
                updatedAt: serverTimestamp(),
            });
            handleClose();
        } catch (err) {
            console.error('Claim failed:', err);
            setClaiming(false);
        }
    };

    // Triage straight from the detail view — hand the case up to the bucket, which
    // closes this modal and opens the Reject/Merge modal (its own confirm lives there).
    const goReject = () => { setConfirming(false); setPreview(null); onReject?.(caseItem); };
    const goMerge = () => { setConfirming(false); setPreview(null); onMerge?.(caseItem); };

    const Row = ({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#475569', fontSize: '0.88rem' }}>
            <span style={{ color: '#94a3b8', display: 'flex' }}>{icon}</span>{children}
        </div>
    );

    return (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200, padding: '16px' }}>
            <div style={{ background: '#fff', borderRadius: '20px', width: '480px', maxWidth: '100%', maxHeight: '90vh', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 50px rgba(0,0,0,0.18)', overflow: 'hidden' }}>
                <div style={{ padding: '18px 20px', background: '#0f8a6a', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800 }}>รายละเอียดเคส</h3>
                    <button type="button" onClick={handleClose} aria-label="ปิด" style={{ background: 'rgba(255,255,255,0.18)', border: 'none', color: '#fff', borderRadius: '8px', padding: '6px', cursor: 'pointer', display: 'flex' }}><X size={18} /></button>
                </div>

                <div style={{ padding: '20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    <div>
                        <div style={{ fontWeight: 800, color: '#0f172a', fontSize: '1.1rem', lineHeight: 1.3 }}>{caseItem.caseName}</div>
                        <div style={{ marginTop: '4px' }}>
                            <span style={{ background: isOpenStatus ? '#fef3c7' : '#dbeafe', color: isOpenStatus ? '#92400e' : '#1e40af', fontWeight: 700, fontSize: '0.72rem', padding: '3px 10px', borderRadius: '20px' }}>
                                {isOpenStatus ? 'รอรับเรื่อง' : 'รับเรื่องแล้ว'}
                            </span>
                        </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <Row icon={<User size={15} />}>{caseItem.customerName || 'ลูกค้า'}</Row>
                        <Row icon={<Building2 size={15} />}>{projectName}</Row>
                        {caseItem.location && <Row icon={<MapPin size={15} />}>{caseItem.location}</Row>}
                        {caseItem.contactPhone && <Row icon={<Phone size={15} />}>{caseItem.contactPhone}</Row>}
                        {caseItem.createdAt && <Row icon={<Clock size={15} />}>แจ้งเมื่อ {formatDate(caseItem.createdAt)}</Row>}
                    </div>

                    {caseItem.details && (
                        <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px 14px' }}>
                            <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#64748b', marginBottom: '4px' }}>รายละเอียด</div>
                            <div style={{ color: '#334155', fontSize: '0.9rem', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{caseItem.details}</div>
                        </div>
                    )}

                    {Array.isArray(caseItem.photos) && caseItem.photos.length > 0 && (
                        <div>
                            <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#64748b', marginBottom: '6px' }}>รูปที่ลูกค้าแนบ ({caseItem.photos.length})</div>
                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                {caseItem.photos.map((url: string) => (
                                    <img key={url} src={url} onClick={() => setPreview(url)} title="กดดูรูปใหญ่" style={{ width: '84px', height: '84px', objectFit: 'cover', borderRadius: '10px', border: '1px solid #e2e8f0', cursor: 'zoom-in' }} />
                                ))}
                            </div>
                        </div>
                    )}

                    {!isOpenStatus && caseItem.claimedByForemanName && (
                        <div style={{ color: '#1e40af', fontWeight: 700, fontSize: '0.85rem' }}>รับโดย {caseItem.claimedByForemanName}</div>
                    )}
                </div>

                {/* Actions — only for cases still waiting. Claim is a two-step in-app confirm;
                    รีเจค / ผสาน hand off to their own modals, each with its own confirm step. */}
                {isOpenStatus && (
                    <div style={{ padding: '14px 20px', borderTop: '1px solid #f1f5f9' }}>
                        {confirming ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                <div style={{ textAlign: 'center', color: '#0f172a', fontWeight: 700, fontSize: '0.9rem' }}>ยืนยันรับงานเคสนี้?</div>
                                <div style={{ display: 'flex', gap: '10px' }}>
                                    <button type="button" onClick={() => setConfirming(false)} disabled={claiming} style={{ flex: 1, background: '#fff', color: '#64748b', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '11px', fontWeight: 700, cursor: 'pointer' }}>ย้อนกลับ</button>
                                    <button type="button" onClick={doClaim} disabled={claiming} style={{ flex: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', background: claiming ? '#94d3c1' : '#0f8a6a', color: '#fff', border: 'none', borderRadius: '12px', padding: '11px', fontWeight: 800, cursor: claiming ? 'not-allowed' : 'pointer' }}>
                                        {claiming ? <Loader2 size={16} className="animate-spin" /> : <HandHelping size={16} />} ยืนยันรับงาน
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                                <button
                                    type="button"
                                    onClick={() => setConfirming(true)}
                                    style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', background: '#0f8a6a', color: '#fff', border: 'none', borderRadius: '12px', padding: '12px', fontWeight: 800, fontSize: '0.95rem', cursor: 'pointer' }}
                                >
                                    <HandHelping size={18} /> รับงานนี้
                                </button>

                                {(onReject || onMerge) && (
                                    <>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', color: '#94a3b8', fontSize: '0.72rem', fontWeight: 600 }}>
                                            <span style={{ flex: 1, height: '1px', background: '#e2e8f0' }} />
                                            หรือจัดการเคสนี้เลย
                                            <span style={{ flex: 1, height: '1px', background: '#e2e8f0' }} />
                                        </div>
                                        <div style={{ display: 'flex', gap: '10px' }}>
                                            {onReject && (
                                                <button type="button" onClick={goReject} style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '7px', background: '#fff', color: '#dc2626', border: '1px solid #fecaca', borderRadius: '12px', padding: '11px', fontWeight: 700, fontSize: '0.9rem', cursor: 'pointer' }}>
                                                    <XCircle size={16} /> รีเจค
                                                </button>
                                            )}
                                            {onMerge && (
                                                <button type="button" onClick={goMerge} style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '7px', background: '#fff', color: '#7c3aed', border: '1px solid #ddd6fe', borderRadius: '12px', padding: '11px', fontWeight: 700, fontSize: '0.9rem', cursor: 'pointer' }}>
                                                    <Link2 size={16} /> ผสาน
                                                </button>
                                            )}
                                        </div>
                                    </>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </div>

            {preview && (
                <div onClick={() => setPreview(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1400, padding: '20px', cursor: 'zoom-out' }}>
                    <img src={preview} style={{ maxWidth: '92vw', maxHeight: '92vh', objectFit: 'contain', borderRadius: '10px' }} />
                </div>
            )}
        </div>
    );
};

export default CaseDetailModal;
