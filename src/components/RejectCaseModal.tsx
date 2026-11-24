import { useState } from 'react';
import { X, Loader2, XCircle } from 'lucide-react';
import { REJECT_REASONS, getRejectReason } from '../constants/rejectReasons';
import { resolveCase } from '../utils/customerCase';
import { useAuth } from '../context/AuthContext';

interface RejectCaseModalProps {
    isOpen: boolean;
    onClose: () => void;
    caseItem: any | null;
}

// Phase 3B — reject a customer case with a preset reason. The foreman picks a blunt
// internal reason; the customer sees the softened version (+ any extra note). Not
// terminal — the customer can later accept or resubmit (Phase 4).
const RejectCaseModal = ({ isOpen, onClose, caseItem }: RejectCaseModalProps) => {
    const { user } = useAuth();
    const [code, setCode] = useState('');
    const [note, setNote] = useState('');
    const [submitting, setSubmitting] = useState(false);

    if (!isOpen || !caseItem) return null;

    const selected = getRejectReason(code);
    const customerPreview = selected
        ? (note.trim() ? `${selected.customerText}\n\nหมายเหตุเพิ่มเติม: ${note.trim()}` : selected.customerText)
        : '';

    const handleReject = async () => {
        if (!selected) return;
        setSubmitting(true);
        try {
            await resolveCase({
                caseId: caseItem.id,
                status: 'rejected',
                customerMessage: customerPreview,
                foremanId: user?.id,
                foremanName: user?.name,
                extra: {
                    rejectReason: {
                        code: selected.code,
                        foremanText: selected.foremanText,
                        customerText: selected.customerText,
                        note: note.trim() || '',
                    },
                },
            });
            setCode('');
            setNote('');
            onClose();
        } catch (err) {
            console.error('Reject failed:', err);
        } finally {
            setSubmitting(false);
        }
    };

    const labelStyle: React.CSSProperties = { display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '8px' };

    return (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200, padding: '16px' }}>
            <div style={{ background: '#fff', borderRadius: '20px', width: '480px', maxWidth: '100%', maxHeight: '90vh', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 50px rgba(0,0,0,0.18)', overflow: 'hidden' }}>
                <div style={{ padding: '18px 20px', background: '#dc2626', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}><XCircle size={18} /> รีเจคเคส</h3>
                    <button type="button" onClick={onClose} aria-label="ปิด" style={{ background: 'rgba(255,255,255,0.18)', border: 'none', color: '#fff', borderRadius: '8px', padding: '6px', cursor: 'pointer', display: 'flex' }}><X size={18} /></button>
                </div>

                <div style={{ padding: '20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <div style={{ background: '#f8fafc', borderRadius: '10px', padding: '10px 14px', fontSize: '0.88rem', color: '#334155', border: '1px solid #e2e8f0' }}>
                        เคส: <b>{caseItem.caseName}</b>
                    </div>

                    <div>
                        <label style={labelStyle}>เลือกเหตุผล (โฟร์แมนเห็น)</label>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            {REJECT_REASONS.map((r) => (
                                <label key={r.code} style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer', padding: '10px 12px', borderRadius: '10px', border: `1px solid ${code === r.code ? '#dc2626' : '#e2e8f0'}`, background: code === r.code ? '#fef2f2' : '#fff' }}>
                                    <input type="radio" name="reject-reason" checked={code === r.code} onChange={() => setCode(r.code)} style={{ marginTop: '3px', accentColor: '#dc2626' }} />
                                    <span style={{ fontSize: '0.9rem', color: '#0f172a', fontWeight: 600 }}>{r.label}</span>
                                </label>
                            ))}
                        </div>
                    </div>

                    <div>
                        <label style={labelStyle}>หมายเหตุเพิ่มเติม <span style={{ color: '#94a3b8', fontWeight: 500 }}>(ไม่บังคับ)</span></label>
                        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="รายละเอียดเพิ่มเติมถึงลูกค้า..." style={{ width: '100%', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.92rem', boxSizing: 'border-box', resize: 'vertical', fontFamily: 'inherit' }} />
                    </div>

                    {selected && (
                        <div>
                            <label style={{ ...labelStyle, color: '#0a6650' }}>ข้อความที่ลูกค้าจะได้รับ</label>
                            <div style={{ background: '#e4f5ee', borderRadius: '10px', padding: '12px 14px', fontSize: '0.88rem', color: '#134e3a', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{customerPreview}</div>
                        </div>
                    )}
                </div>

                <div style={{ padding: '14px 20px', borderTop: '1px solid #f1f5f9', display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                    <button type="button" onClick={onClose} disabled={submitting} style={{ padding: '10px 18px', borderRadius: '10px', border: '1px solid #e2e8f0', background: '#fff', color: '#64748b', fontWeight: 700, cursor: 'pointer' }}>ยกเลิก</button>
                    <button type="button" onClick={handleReject} disabled={!selected || submitting} style={{ padding: '10px 20px', borderRadius: '10px', border: 'none', background: (!selected || submitting) ? '#fca5a5' : '#dc2626', color: '#fff', fontWeight: 700, cursor: (!selected || submitting) ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        {submitting ? <Loader2 size={16} className="animate-spin" /> : <XCircle size={16} />}
                        {submitting ? 'กำลังส่ง...' : 'ยืนยันรีเจค'}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default RejectCaseModal;
