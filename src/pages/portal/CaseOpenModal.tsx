import { useEffect, useRef, useState } from 'react';
import { X, Loader2, Send, MapPin, Phone, Camera, Trash2 } from 'lucide-react';
import { db, storage } from '../../lib/firebase';
import { collection, addDoc, doc, getDoc, serverTimestamp, updateDoc, arrayUnion } from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { compressImage } from '../../utils/imageCompression';
import { useAuth } from '../../context/AuthContext';
import { useWorkOrders } from '../../context/WorkOrderContext';
import { useAlert } from '../../context/AlertContext';

interface CaseOpenModalProps {
    isOpen: boolean;
    onClose: () => void;
    editCase?: any | null; // when set, the form edits + RESUBMITs this existing case (Phase 4)
}

// Phase 2 — the customer's stripped case-open form. Modeled on ForemanReportModal
// but cut down: only the case name is required. Adds a few low-burden fields that
// save the foreman a round-trip (location/unit, callback phone, photos). Writes a
// brand-new doc into the `customerCases` collection (never touches `workOrders`).
// Phase 4 — with `editCase` it instead edits that doc and reopens it (รีเจค → ส่งใหม่).
const CaseOpenModal = ({ isOpen, onClose, editCase }: CaseOpenModalProps) => {
    const { user } = useAuth();
    const { projects } = useWorkOrders();
    const showAlert = useAlert();
    const fileInputRef = useRef<HTMLInputElement>(null);

    const customerProjectCodes: string[] = user?.assignedProjects || [];
    const [caseName, setCaseName] = useState('');
    const [location, setLocation] = useState('');
    const [contactPhone, setContactPhone] = useState('');
    const [details, setDetails] = useState('');
    const [photos, setPhotos] = useState<string[]>([]);
    // Default to the sole project; if the customer has several, they pick one.
    const [projectCode, setProjectCode] = useState(
        customerProjectCodes.length === 1 ? customerProjectCodes[0] : ''
    );
    const [uploading, setUploading] = useState(false);
    const [submitting, setSubmitting] = useState(false);

    // Prefill the form from the case being resubmitted whenever the modal opens for it.
    useEffect(() => {
        if (!isOpen || !editCase) return;
        setCaseName(editCase.caseName || '');
        setLocation(editCase.location || '');
        setContactPhone(editCase.contactPhone || '');
        setDetails(editCase.details || '');
        setPhotos(Array.isArray(editCase.photos) ? editCase.photos : []);
        setProjectCode(editCase.projectCode || (customerProjectCodes.length === 1 ? customerProjectCodes[0] : ''));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, editCase?.id]);

    if (!isOpen) return null;

    const projectName = (code: string) =>
        projects.find((p: any) => p.code === code || p.id === code)?.name || code;

    const resetAndClose = () => {
        setCaseName('');
        setLocation('');
        setContactPhone('');
        setDetails('');
        setPhotos([]);
        setProjectCode(customerProjectCodes.length === 1 ? customerProjectCodes[0] : '');
        onClose();
    };

    const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files || []);
        if (files.length === 0) return;
        setUploading(true);
        try {
            const urls: string[] = [];
            for (const file of files) {
                const ext = file.name.split('.').pop() || 'jpg';
                const path = `customer_cases/${user?.id || 'anon'}/${Date.now()}_${urls.length}.${ext}`;
                const compressed = await compressImage(file, 1000, 0.7);
                const snap = await uploadBytes(ref(storage, path), compressed, {
                    cacheControl: 'public, max-age=31536000',
                    contentType: compressed.type || 'image/jpeg',
                });
                urls.push(await getDownloadURL(snap.ref));
            }
            setPhotos((prev) => [...prev, ...urls]);
        } catch (err) {
            console.error('Photo upload failed:', err);
            await showAlert('อัปโหลดรูปไม่สำเร็จ กรุณาลองใหม่');
        } finally {
            setUploading(false);
            if (fileInputRef.current) fileInputRef.current.value = '';
        }
    };

    const removePhoto = (url: string) => setPhotos((prev) => prev.filter((p) => p !== url));

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!user) return;
        const trimmedName = caseName.trim();
        if (!trimmedName) {
            await showAlert('กรุณาระบุชื่อเคส');
            return;
        }
        if (!projectCode) {
            await showAlert('กรุณาเลือกโครงการ');
            return;
        }

        setSubmitting(true);
        try {
            if (editCase) {
                // ส่งใหม่ (resubmit): update the SAME doc, reopen it to the bucket, and
                // keep the thread + a revision marker so the negotiation history stays intact.
                await updateDoc(doc(db, 'customerCases', editCase.id), {
                    caseName: trimmedName,
                    location: location.trim() || '',
                    contactPhone: contactPhone.trim() || '',
                    details: details.trim() || '',
                    photos,
                    projectCode,
                    status: 'open',
                    claimedByForemanId: '',
                    claimedByForemanName: '',
                    resolvedByForemanId: '',
                    resolvedByForemanName: '',
                    updatedAt: serverTimestamp(),
                    messages: arrayUnion({ by: 'customer', text: 'ลูกค้าแก้ไขและส่งเรื่องใหม่', at: new Date().toISOString() }),
                    revisions: arrayUnion({ at: new Date().toISOString(), action: 'resubmit', caseName: trimmedName }),
                });
                resetAndClose();
                return;
            }

            // Pull the customer's responsible foremen fresh from their own user doc
            // (auto-from-project + admin-added support) so the case carries who to route to.
            let responsibleForemanIds: string[] = [];
            try {
                const snap = await getDoc(doc(db, 'users', user.id));
                if (snap.exists()) responsibleForemanIds = snap.data().responsibleForemanIds || [];
            } catch {
                // Non-fatal: the case is still valid without the denormalized list.
            }

            await addDoc(collection(db, 'customerCases'), {
                caseName: trimmedName,
                location: location.trim() || '',
                contactPhone: contactPhone.trim() || '',
                details: details.trim() || '',
                photos,
                projectCode,
                customerId: user.id,
                customerName: user.name || '',
                responsibleForemanIds,
                status: 'open',
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
            });

            resetAndClose();
        } catch (err) {
            console.error('Failed to save case:', err);
            await showAlert('บันทึกไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
        } finally {
            setSubmitting(false);
        }
    };

    const labelStyle: React.CSSProperties = { display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' };
    const inputStyle: React.CSSProperties = { width: '100%', padding: '11px 14px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.95rem', boxSizing: 'border-box' };

    return (
        <div style={{
            position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.55)',
            backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center',
            justifyContent: 'center', zIndex: 1100, padding: '16px'
        }}>
            <div style={{
                background: '#fff', borderRadius: '20px', width: '460px', maxWidth: '100%',
                maxHeight: '90vh', display: 'flex', flexDirection: 'column',
                boxShadow: '0 20px 50px rgba(0,0,0,0.18)', overflow: 'hidden'
            }}>
                {/* Header */}
                <div style={{
                    padding: '18px 20px', background: '#0f8a6a', color: '#fff',
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between'
                }}>
                    <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800 }}>{editCase ? 'แก้ไขและส่งใหม่' : 'เปิดเคสใหม่'}</h3>
                    <button
                        type="button"
                        onClick={resetAndClose}
                        aria-label="ปิด"
                        style={{ background: 'rgba(255,255,255,0.18)', border: 'none', color: '#fff', borderRadius: '8px', padding: '6px', cursor: 'pointer', display: 'flex' }}
                    >
                        <X size={18} />
                    </button>
                </div>

                {/* Body */}
                <form onSubmit={handleSubmit} style={{ padding: '20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <div>
                        <label style={labelStyle}>
                            ชื่อเคส <span style={{ color: '#dc2626' }}>*</span>
                        </label>
                        <input
                            type="text"
                            value={caseName}
                            onChange={(e) => setCaseName(e.target.value)}
                            placeholder="เช่น แอร์ห้องนอนไม่เย็น"
                            autoFocus
                            style={inputStyle}
                        />
                    </div>

                    <div>
                        <label style={labelStyle}>โครงการ</label>
                        {customerProjectCodes.length <= 1 ? (
                            <div style={{ ...inputStyle, background: '#f1f5f9', color: '#334155' }}>
                                {projectCode ? projectName(projectCode) : 'ยังไม่ได้ผูกโครงการ'}
                            </div>
                        ) : (
                            <select
                                value={projectCode}
                                onChange={(e) => setProjectCode(e.target.value)}
                                style={{ ...inputStyle, background: '#fff' }}
                            >
                                <option value="">— เลือกโครงการ —</option>
                                {customerProjectCodes.map((code) => (
                                    <option key={code} value={code}>{projectName(code)}</option>
                                ))}
                            </select>
                        )}
                    </div>

                    <div>
                        <label style={labelStyle}>
                            <MapPin size={13} style={{ verticalAlign: '-2px', marginRight: '4px' }} />
                            ตำแหน่ง/ยูนิต <span style={{ color: '#94a3b8', fontWeight: 500 }}>(ไม่บังคับ)</span>
                        </label>
                        <input
                            type="text"
                            value={location}
                            onChange={(e) => setLocation(e.target.value)}
                            placeholder="เช่น ห้อง 12/345 หรือ ชั้น 3 ล็อบบี้"
                            style={inputStyle}
                        />
                    </div>

                    <div>
                        <label style={labelStyle}>
                            <Phone size={13} style={{ verticalAlign: '-2px', marginRight: '4px' }} />
                            เบอร์ติดต่อกลับ <span style={{ color: '#94a3b8', fontWeight: 500 }}>(ไม่บังคับ)</span>
                        </label>
                        <input
                            type="tel"
                            value={contactPhone}
                            onChange={(e) => setContactPhone(e.target.value)}
                            placeholder="08x-xxx-xxxx"
                            style={inputStyle}
                        />
                    </div>

                    <div>
                        <label style={labelStyle}>
                            รายละเอียด <span style={{ color: '#94a3b8', fontWeight: 500 }}>(ไม่บังคับ)</span>
                        </label>
                        <textarea
                            value={details}
                            onChange={(e) => setDetails(e.target.value)}
                            placeholder="อธิบายปัญหาหรือสิ่งที่ต้องการแจ้งเพิ่มเติม..."
                            rows={3}
                            style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }}
                        />
                    </div>

                    <div>
                        <label style={labelStyle}>
                            <Camera size={13} style={{ verticalAlign: '-2px', marginRight: '4px' }} />
                            แนบรูปปัญหา <span style={{ color: '#94a3b8', fontWeight: 500 }}>(ไม่บังคับ)</span>
                        </label>
                        <input type="file" ref={fileInputRef} accept="image/*" multiple style={{ display: 'none' }} onChange={handlePhotoChange} />
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
                            {photos.map((url) => (
                                <div key={url} style={{ position: 'relative', width: '72px', height: '72px', borderRadius: '10px', overflow: 'hidden', border: '1px solid #e2e8f0' }}>
                                    <img src={url} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                    <button
                                        type="button"
                                        onClick={() => removePhoto(url)}
                                        aria-label="ลบรูป"
                                        style={{ position: 'absolute', top: '3px', right: '3px', background: 'rgba(15,23,42,0.6)', border: 'none', color: '#fff', borderRadius: '6px', padding: '3px', cursor: 'pointer', display: 'flex' }}
                                    >
                                        <Trash2 size={13} />
                                    </button>
                                </div>
                            ))}
                            <button
                                type="button"
                                onClick={() => !uploading && fileInputRef.current?.click()}
                                disabled={uploading}
                                style={{
                                    width: '72px', height: '72px', borderRadius: '10px', border: '2px dashed #cbd5e1',
                                    background: '#f8fafc', color: '#0f8a6a', cursor: uploading ? 'not-allowed' : 'pointer',
                                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '3px'
                                }}
                            >
                                {uploading ? <Loader2 size={18} className="animate-spin" /> : <><Camera size={18} /><span style={{ fontSize: '0.62rem', fontWeight: 700 }}>เพิ่มรูป</span></>}
                            </button>
                        </div>
                    </div>

                    <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '4px' }}>
                        <button
                            type="button"
                            onClick={resetAndClose}
                            disabled={submitting}
                            style={{ padding: '10px 18px', borderRadius: '10px', border: '1px solid #e2e8f0', background: '#fff', color: '#64748b', fontWeight: 700, cursor: 'pointer' }}
                        >
                            ยกเลิก
                        </button>
                        <button
                            type="submit"
                            disabled={submitting || uploading}
                            style={{
                                padding: '10px 20px', borderRadius: '10px', border: 'none',
                                background: (submitting || uploading) ? '#94d3c1' : '#0f8a6a', color: '#fff', fontWeight: 700,
                                cursor: (submitting || uploading) ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', gap: '8px',
                                boxShadow: '0 4px 12px rgba(15, 138, 106, 0.3)'
                            }}
                        >
                            {submitting ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
                            {submitting ? 'กำลังส่ง...' : (editCase ? 'ส่งใหม่' : 'ส่งเรื่อง')}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export default CaseOpenModal;
