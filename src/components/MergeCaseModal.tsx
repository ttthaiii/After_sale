import { useMemo, useState } from 'react';
import { X, Loader2, Link2, Search, Image as ImageIcon } from 'lucide-react';
import { resolveCase } from '../utils/customerCase';
import { useAuth } from '../context/AuthContext';
import { useWorkOrders } from '../context/WorkOrderContext';

interface MergeCaseModalProps {
    isOpen: boolean;
    onClose: () => void;
    caseItem: any | null;
}

// Phase 3B — "ผสาน": close the customer case by attaching a READ-ONLY reference to
// an existing work order ("done already in WO X"). It only writes to the case doc
// (status 'merged' + linkedWorkOrderId + a light evidence snapshot) and NEVER touches
// or reopens the work order (R4 / draft-progress-invariant). The full evidence pull
// (progress/photos/handover) for the customer view arrives in Phase 4.
const MergeCaseModal = ({ isOpen, onClose, caseItem }: MergeCaseModalProps) => {
    const { user } = useAuth();
    const { workOrders, projects } = useWorkOrders();
    const [search, setSearch] = useState('');
    const [fStatus, setFStatus] = useState('');
    const [fCategory, setFCategory] = useState('');
    const [fDateFrom, setFDateFrom] = useState('');
    const [fDateTo, setFDateTo] = useState('');
    const [preview, setPreview] = useState<string | null>(null);
    const [selectedId, setSelectedId] = useState('');
    const [submitting, setSubmitting] = useState(false);

    // The case's project, so WOs in the same project float to the top for easy comparison.
    const caseProjectName = caseItem
        ? (projects.find((p: any) => p.code === caseItem.projectCode || p.id === caseItem.projectCode)?.name || '')
        : '';
    const woTime = (wo: any) => new Date(wo.lastUpdate || wo.submittedAt || wo.createdAt || 0).getTime();
    const woCategories = (wo: any): string[] => (wo.categories || []).map((c: any) => c?.name).filter(Boolean);
    // Best-effort thumbnail: first photo found anywhere in the WO's tasks (images or
    // progress history). Many WOs have none → caller shows a placeholder.
    const getWoThumbnail = (wo: any): string | null => {
        for (const cat of (wo.categories || [])) {
            for (const t of (cat.tasks || [])) {
                const img = (Array.isArray(t.images) ? t.images : []).find((x: any) => typeof x === 'string' && x);
                if (img) return img;
                for (const h of (t.history || [])) {
                    const pool = Array.isArray(h.photos) ? h.photos : (Array.isArray(h.photos?.site) ? h.photos.site : []);
                    const p = pool.find((x: any) => typeof x === 'string' && x);
                    if (p) return p;
                }
            }
        }
        return null;
    };

    const statusOptions = useMemo(() => Array.from(new Set(workOrders.map((w: any) => w.status).filter(Boolean))), [workOrders]);
    const categoryOptions = useMemo(() => Array.from(new Set(workOrders.flatMap((w: any) => woCategories(w)))).sort(), [workOrders]);

    const matches = useMemo(() => {
        const q = search.trim().toLowerCase();
        return workOrders
            .filter((wo: any) => {
                if (fStatus && wo.status !== fStatus) return false;
                if (fCategory && !woCategories(wo).includes(fCategory)) return false;
                if (fDateFrom && woTime(wo) < new Date(fDateFrom + 'T00:00:00').getTime()) return false;
                if (fDateTo && woTime(wo) > new Date(fDateTo + 'T23:59:59').getTime()) return false;
                if (!q) return true;
                return (wo.locationName || '').toLowerCase().includes(q)
                    || (wo.id || '').toLowerCase().includes(q)
                    || (wo.workOrderCode || '').toLowerCase().includes(q)
                    || (wo.reporterName || '').toLowerCase().includes(q);
            })
            .sort((a: any, b: any) => {
                const aSame = caseProjectName && a.projectName === caseProjectName ? 1 : 0;
                const bSame = caseProjectName && b.projectName === caseProjectName ? 1 : 0;
                if (aSame !== bSame) return bSame - aSame; // same-project first
                return woTime(b) - woTime(a);              // then most recent
            })
            .slice(0, 60);
    }, [workOrders, search, caseProjectName, fStatus, fCategory, fDateFrom, fDateTo]);

    if (!isOpen || !caseItem) return null;

    const selected = workOrders.find((wo: any) => wo.id === selectedId);

    const handleMerge = async () => {
        if (!selected) return;
        setSubmitting(true);
        try {
            const code = (selected as any).workOrderCode || selected.id;
            await resolveCase({
                caseId: caseItem.id,
                status: 'merged',
                customerMessage: `เรื่องที่แจ้งได้ถูกดำเนินการร่วมกับงานที่มีอยู่แล้วครับ (อ้างอิงใบงาน ${code}) ทีมช่างกำลังดูแลให้อยู่ครับ`,
                foremanId: user?.id,
                foremanName: user?.name,
                extra: {
                    linkedWorkOrderId: selected.id,
                    // Read-only snapshot for the customer view (Phase 4 enriches this).
                    evidenceSnapshot: {
                        workOrderId: selected.id,
                        workOrderCode: code,
                        locationName: (selected as any).locationName || '',
                        status: (selected as any).status || '',
                        capturedAt: new Date().toISOString(),
                    },
                },
            });
            setSelectedId('');
            setSearch('');
            onClose();
        } catch (err) {
            console.error('Merge failed:', err);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200, padding: '16px' }}>
            <div style={{ background: '#fff', borderRadius: '20px', width: '520px', maxWidth: '100%', maxHeight: '90vh', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 50px rgba(0,0,0,0.18)', overflow: 'hidden' }}>
                <div style={{ padding: '18px 20px', background: '#7c3aed', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}><Link2 size={18} /> ผสานกับใบงานที่มีอยู่</h3>
                    <button type="button" onClick={onClose} aria-label="ปิด" style={{ background: 'rgba(255,255,255,0.18)', border: 'none', color: '#fff', borderRadius: '8px', padding: '6px', cursor: 'pointer', display: 'flex' }}><X size={18} /></button>
                </div>

                <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: '12px', overflow: 'hidden' }}>
                    <div style={{ background: '#f8fafc', borderRadius: '10px', padding: '10px 14px', fontSize: '0.88rem', color: '#334155', border: '1px solid #e2e8f0' }}>
                        เคส: <b>{caseItem.caseName}</b> <span style={{ color: '#7c3aed', fontWeight: 600 }}>· แนบอ้างอิงอย่างเดียว ไม่แก้ไขใบงานเดิม</span>
                    </div>

                    <div style={{ position: 'relative' }}>
                        <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="ค้นหาใบงาน (ตำแหน่ง / รหัส / ผู้แจ้ง)" style={{ width: '100%', padding: '10px 14px 10px 36px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.92rem', boxSizing: 'border-box' }} />
                    </div>

                    <div style={{ display: 'flex', gap: '8px' }}>
                        <select value={fStatus} onChange={(e) => setFStatus(e.target.value)} style={{ flex: 1, padding: '8px 10px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.8rem', background: '#fff', color: fStatus ? '#0f172a' : '#64748b' }}>
                            <option value="">สถานะ: ทั้งหมด</option>
                            {statusOptions.map((s) => <option key={s} value={s}>{s}</option>)}
                        </select>
                        <select value={fCategory} onChange={(e) => setFCategory(e.target.value)} style={{ flex: 1, padding: '8px 10px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.8rem', background: '#fff', color: fCategory ? '#0f172a' : '#64748b' }}>
                            <option value="">หมวดงาน: ทั้งหมด</option>
                            {categoryOptions.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                    </div>

                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <span style={{ color: '#64748b', fontSize: '0.78rem', flexShrink: 0 }}>ช่วงวันที่</span>
                        <input type="date" value={fDateFrom} onChange={(e) => setFDateFrom(e.target.value)} style={{ flex: 1, minWidth: 0, padding: '7px 9px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.78rem', color: '#0f172a' }} />
                        <span style={{ color: '#94a3b8', fontSize: '0.78rem' }}>–</span>
                        <input type="date" value={fDateTo} onChange={(e) => setFDateTo(e.target.value)} style={{ flex: 1, minWidth: 0, padding: '7px 9px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.78rem', color: '#0f172a' }} />
                        {(fDateFrom || fDateTo) && (
                            <button type="button" onClick={() => { setFDateFrom(''); setFDateTo(''); }} style={{ flexShrink: 0, background: 'none', border: 'none', color: '#7c3aed', fontWeight: 700, fontSize: '0.76rem', cursor: 'pointer', padding: '2px 4px' }}>ล้าง</button>
                        )}
                    </div>

                    <div style={{ overflowY: 'auto', maxHeight: '340px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        {matches.length === 0 && <div style={{ color: '#94a3b8', fontSize: '0.88rem', textAlign: 'center', padding: '1.5rem' }}>ไม่พบใบงาน</div>}
                        {matches.map((wo: any) => {
                            const isSame = !!caseProjectName && wo.projectName === caseProjectName;
                            const raw = wo.lastUpdate || wo.submittedAt || wo.createdAt;
                            const d = raw ? new Date(raw) : null;
                            const dateStr = d && !isNaN(d.getTime()) ? d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' }) : '';
                            const prog = typeof wo.overallProgress === 'number' ? Math.round(wo.overallProgress) : null;
                            const thumb = getWoThumbnail(wo);
                            const cats = woCategories(wo);
                            return (
                                <label key={wo.id} style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', cursor: 'pointer', padding: '10px 12px', borderRadius: '10px', border: `1px solid ${selectedId === wo.id ? '#7c3aed' : '#e2e8f0'}`, background: selectedId === wo.id ? '#f5f3ff' : '#fff' }}>
                                    <input type="radio" name="merge-wo" checked={selectedId === wo.id} onChange={() => setSelectedId(wo.id)} style={{ accentColor: '#7c3aed', marginTop: '3px' }} />
                                    {thumb ? (
                                        <img src={thumb} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setPreview(thumb); }} title="กดดูรูปใหญ่" style={{ width: '46px', height: '46px', objectFit: 'cover', borderRadius: '8px', flexShrink: 0, border: '1px solid #e2e8f0', cursor: 'zoom-in' }} />
                                    ) : (
                                        <div style={{ width: '46px', height: '46px', borderRadius: '8px', background: '#f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, color: '#cbd5e1' }}><ImageIcon size={18} /></div>
                                    )}
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                            <span style={{ fontWeight: 700, color: '#0f172a', fontSize: '0.9rem' }}>{wo.locationName || '(ไม่ระบุตำแหน่ง)'}</span>
                                            {isSame && <span style={{ background: '#ede9fe', color: '#6d28d9', fontSize: '0.66rem', fontWeight: 700, padding: '1px 7px', borderRadius: '10px' }}>โครงการเดียวกัน</span>}
                                        </div>
                                        <div style={{ color: '#64748b', fontSize: '0.76rem', fontFamily: 'monospace', marginTop: '2px' }}>{wo.workOrderCode || wo.id} · {wo.status}</div>
                                        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', color: '#94a3b8', fontSize: '0.72rem', marginTop: '3px' }}>
                                            {wo.projectName && <span>🏢 {wo.projectName}</span>}
                                            {cats[0] && <span>🔧 {cats.slice(0, 2).join(', ')}{cats.length > 2 ? '…' : ''}</span>}
                                            {dateStr && <span>📅 {dateStr}</span>}
                                            {wo.reporterName && <span>👤 {wo.reporterName}</span>}
                                            {prog !== null && <span>📊 {prog}%{typeof wo.completedTasks === 'number' && typeof wo.totalTasks === 'number' ? ` (${wo.completedTasks}/${wo.totalTasks})` : ''}</span>}
                                        </div>
                                    </div>
                                </label>
                            );
                        })}
                    </div>
                </div>

                <div style={{ padding: '14px 20px', borderTop: '1px solid #f1f5f9', display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                    <button type="button" onClick={onClose} disabled={submitting} style={{ padding: '10px 18px', borderRadius: '10px', border: '1px solid #e2e8f0', background: '#fff', color: '#64748b', fontWeight: 700, cursor: 'pointer' }}>ยกเลิก</button>
                    <button type="button" onClick={handleMerge} disabled={!selected || submitting} style={{ padding: '10px 20px', borderRadius: '10px', border: 'none', background: (!selected || submitting) ? '#c4b5fd' : '#7c3aed', color: '#fff', fontWeight: 700, cursor: (!selected || submitting) ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        {submitting ? <Loader2 size={16} className="animate-spin" /> : <Link2 size={16} />}
                        {submitting ? 'กำลังผสาน...' : 'ยืนยันผสาน'}
                    </button>
                </div>
            </div>

            {preview && (
                <div onClick={() => setPreview(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1400, padding: '20px', cursor: 'zoom-out' }}>
                    <img src={preview} style={{ maxWidth: '92vw', maxHeight: '92vh', objectFit: 'contain', borderRadius: '10px' }} />
                </div>
            )}
        </div>
    );
};

export default MergeCaseModal;
