import { useState, useEffect, useRef } from 'react';
import { Upload, User, Building, HardHat, Eye, EyeOff, Loader2 } from 'lucide-react';
import { Staff, Project, Contractor } from '../types';
import { storage } from '../lib/firebase';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { compressImage } from '../utils/imageCompression';
import LoadingOverlay from './LoadingOverlay';
import { useAlert } from '../context/AlertContext';
import { ModalCloseButton } from './ui/ModalCloseButton';

interface MasterDataModalProps {
    isOpen: boolean;
    onClose: () => void;
    type: 'Staff' | 'Contractors' | 'Projects';
    initialData?: Staff | Project | Contractor | null;
    projects?: Project[]; // New: Pass projects for selection
    staff?: Staff[]; // New: foreman list, for customer responsible-foreman binding
    onSave: (data: any) => void;
}

const MasterDataModal = ({ isOpen, onClose, type, initialData, projects = [], staff = [], onSave }: MasterDataModalProps) => {
    const showAlert = useAlert();
    const [formData, setFormData] = useState<any>({});
    const [showStaffPassword, setShowStaffPassword] = useState(false);
    const [isUploading, setIsUploading] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (initialData) {
            const data = { ...initialData } as any;
            // ✅ Auto-fill Employee ID from password if employeeId is missing (Transition support)
            if (type === 'Staff' && !data.employeeId && data.password) {
                data.employeeId = data.password;
            }
            // ✅ Pre-fill password with employeeId if plain-text password is not saved yet
            if (type === 'Staff' && !data.password && data.employeeId) {
                data.password = data.employeeId;
            }
            setFormData(data);
        } else {
            // Default empty state based on type
            if (type === 'Staff') setFormData({ name: '', role: 'Foreman', phone: '', affiliation: '', profileImage: '', assignedProjects: '', employeeId: '' });
            else if (type === 'Projects') setFormData({ name: '', code: '', affiliation: '', imageUrl: '' });
            else setFormData({ name: '', specialty: '', phone: '' });
        }
    }, [initialData, type, isOpen]);

    if (!isOpen) return null;

    const handleChange = (field: string, value: any) => {
        setFormData((prev: any) => ({ ...prev, [field]: value }));
    };

    const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        setIsUploading(true);
        try {
            const fileExt = file.name.split('.').pop() || 'jpg';
            const fileName = `${type.toLowerCase()}_${Date.now()}.${fileExt}`;
            const subPath = type === 'Staff' ? (formData.username || 'new_staff') : type === 'Projects' ? (formData.code || 'new_project') : 'contractors';
            const storagePath = `master_data/${type.toLowerCase()}s/${subPath}/${fileName}`;
            const storageRef = ref(storage, storagePath);

            // 1. บีบอัดรูปภาพ (ลดขนาดไฟล์เพื่อประหยัดเงินและแบนด์วิดท์)
            const compressedFile = await compressImage(file, 800, 0.7);

            // 2. ตั้งค่า Cache Control (ลดจำนวน Request และประหยัดแบนด์วิดท์)
            const metadata = {
                cacheControl: 'public, max-age=31536000', // จำรูปไว้ 1 ปี
                contentType: compressedFile.type || 'image/jpeg',
            };

            const snapshot = await uploadBytes(storageRef, compressedFile, metadata);
            const downloadURL = await getDownloadURL(snapshot.ref);

            if (type === 'Staff') handleChange('profileImage', downloadURL);
            if (type === 'Projects') handleChange('imageUrl', downloadURL);
        } catch (error) {
            console.error('Upload failed:', error);
            await showAlert('อัปโหลดรูปภาพไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
        } finally {
            setIsUploading(false);
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setIsSubmitting(true);
        try {
            const dataToSave = { ...formData };
            
            // For new staff, if password is not set, default it to the employeeId
            if (type === 'Staff' && !dataToSave.password && dataToSave.employeeId) {
                dataToSave.password = dataToSave.employeeId;
            }

            await onSave(dataToSave);
            onClose();
        } catch (error) {
            console.error('Save failed:', error);
            await showAlert('เกิดข้อผิดพลาดในการบันทึกข้อมูล');
        } finally {
            setIsSubmitting(false);
        }
    };

    // Customer-only: responsible foreman binding — auto from the linked project,
    // plus optional support foremen. Reuses the staff list from AdminMasterData.
    const foremanStaff = (staff as any[]).filter((s) => s.role === 'Foreman' && s.isActive !== false);
    const foremanName = (id: string) => foremanStaff.find((f) => f.id === id)?.name || id;
    const selectedProjectCodes: string[] = formData.assignedProjects || [];
    const autoForemanIdsFor = (code: string) =>
        foremanStaff.filter((f) => (f.assignedProjects || []).includes(code)).map((f) => f.id);
    // Auto-foremen = union of every selected project's responsible foremen.
    const autoForemanIds = Array.from(new Set(selectedProjectCodes.flatMap((c) => autoForemanIdsFor(c))));
    const responsibleForemanIds: string[] = formData.responsibleForemanIds || [];
    // Re-pick the customer's projects: rebuild auto-foremen from the new project set
    // while preserving manually-added support foremen (those not auto for the old set).
    const setCustomerProjects = (newCodes: string[]) => {
        setFormData((prev: any) => {
            const prevCodes: string[] = prev.assignedProjects || [];
            const prevAuto = new Set(prevCodes.flatMap((c: string) => autoForemanIdsFor(c)));
            const newAuto = newCodes.flatMap((c: string) => autoForemanIdsFor(c));
            const prevResp: string[] = prev.responsibleForemanIds || [];
            const support = prevResp.filter((id: string) => !prevAuto.has(id));
            return {
                ...prev,
                assignedProjects: newCodes,
                responsibleForemanIds: Array.from(new Set([...newAuto, ...support]))
            };
        });
    };
    const toggleCustomerProject = (code: string, checked: boolean) => {
        const prevCodes: string[] = formData.assignedProjects || [];
        setCustomerProjects(checked ? [...prevCodes, code] : prevCodes.filter((c) => c !== code));
    };
    const removeForeman = (id: string) =>
        handleChange('responsibleForemanIds', responsibleForemanIds.filter((x) => x !== id));
    const addSupportForeman = (id: string) => {
        if (id && !responsibleForemanIds.includes(id)) handleChange('responsibleForemanIds', [...responsibleForemanIds, id]);
    };

    return (
        <div style={{
            position: 'fixed', top: 0, left: 0, width: '100%', height: '100%',
            background: 'rgba(15, 23, 42, 0.6)', backdropFilter: 'blur(4px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100
        }}>
            <LoadingOverlay isVisible={isSubmitting} />
            <div style={{
                background: '#fff', borderRadius: '24px', width: '500px', maxWidth: '90%',
                maxHeight: '90vh', display: 'flex', flexDirection: 'column',
                boxShadow: '0 20px 50px rgba(0,0,0,0.1)', overflow: 'hidden',
                animation: 'scaleIn 0.2s ease-out'
            }}>
                {/* Header */}
                <div style={{
                    padding: '20px 24px', borderBottom: '1px solid #f1f5f9',
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                    background: '#f8fafc', flexShrink: 0
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        <div style={{
                            background: '#eef2ff', color: '#4f46e5', padding: '10px', borderRadius: '12px',
                            display: 'flex', alignItems: 'center', justifyContent: 'center'
                        }}>
                            {type === 'Staff' ? <User size={20} /> : type === 'Projects' ? <Building size={20} /> : <HardHat size={20} />}
                        </div>
                        <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: '#0f172a' }}>
                            {initialData ? 'แก้ไขข้อมูล' : 'เพิ่มข้อมูล'} {type === 'Staff' ? 'เจ้าหน้าที่' : type === 'Projects' ? 'โครงการ' : 'ผู้รับเหมา'}
                        </h3>
                    </div>
                    <ModalCloseButton onClick={onClose} size={24} />
                </div>

                {/* Body */}
                <form onSubmit={handleSubmit} style={{ padding: '24px', overflowY: 'auto', flex: 1 }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>

                        {/* Image Preview (For Staff & Projects) */}
                        {(type === 'Staff' || type === 'Projects') && (
                            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '10px' }}>
                                <input
                                    type="file"
                                    ref={fileInputRef}
                                    style={{ display: 'none' }}
                                    accept="image/*"
                                    onChange={handleFileChange}
                                />
                                <div
                                    onClick={() => !isUploading && fileInputRef.current?.click()}
                                    style={{
                                        width: '100px', height: '100px', borderRadius: type === 'Staff' ? '50%' : '16px',
                                        background: '#f1f5f9', border: '2px dashed #cbd5e1',
                                        display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
                                        position: 'relative', cursor: isUploading ? 'not-allowed' : 'pointer',
                                        transition: 'all 0.2s',
                                        opacity: isUploading ? 0.7 : 1
                                    }}
                                >
                                    {isUploading ? (
                                        <Loader2 className="animate-spin" size={24} color="#4f46e5" />
                                    ) : (type === 'Staff' ? formData.profileImage : formData.imageUrl) ? (
                                        <img
                                            src={type === 'Staff' ? formData.profileImage : formData.imageUrl}
                                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                            onError={(e) => e.currentTarget.style.display = 'none'}
                                        />
                                    ) : (
                                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }}>
                                            <Upload size={24} color="#4f46e5" />
                                            <span style={{ fontSize: '0.65rem', color: '#4f46e5', fontWeight: 700 }}>อัปโหลด</span>
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}

                        {/* Common Fields */}
                        <div className="form-group">
                            <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>ชื่อ (Name)</label>
                            <input
                                type="text"
                                value={formData.name || ''}
                                onChange={(e) => handleChange('name', e.target.value)}
                                style={{ 
                                    width: '100%', padding: '10px 14px', borderRadius: '10px', 
                                    border: '1px solid #e2e8f0', fontSize: '0.95rem', boxSizing: 'border-box',
                                    background: type === 'Projects' ? '#f1f5f9' : '#fff',
                                    cursor: type === 'Projects' ? 'not-allowed' : 'text'
                                }}
                                placeholder="ระบุชื่อ..."
                                required
                                disabled={type === 'Projects'}
                            />
                        </div>

                        {/* Staff Specific */}
                        {type === 'Staff' && (
                            <>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                                    <div className="form-group">
                                        <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>ไอดีเข้าระบบ (Username)</label>
                                        <input
                                            type="text"
                                            value={formData.username || ''}
                                            onChange={(e) => handleChange('username', e.target.value)}
                                            style={{ width: '100%', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.95rem', boxSizing: 'border-box' }}
                                            placeholder="User..."
                                        />
                                    </div>
                                    <div className="form-group">
                                        <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>รหัสพนักงาน (Employee ID)</label>
                                        <input
                                            type="text"
                                            value={formData.employeeId || ''}
                                            onChange={(e) => handleChange('employeeId', e.target.value)}
                                            style={{ 
                                                width: '100%', 
                                                padding: '10px 14px', 
                                                borderRadius: '10px', 
                                                border: '1px solid #e2e8f0', 
                                                fontSize: '0.95rem', 
                                                boxSizing: 'border-box',
                                                background: initialData ? '#f1f5f9' : '#fff',
                                                color: initialData ? '#64748b' : '#0f172a',
                                                cursor: initialData ? 'not-allowed' : 'text'
                                            }}
                                            disabled={!!initialData}
                                            placeholder="เช่น 101527"
                                            required
                                        />
                                    </div>
                                </div>
                                <div className="form-group">
                                    <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>รหัสผ่าน (Password)</label>
                                    <div style={{ position: 'relative' }}>
                                        <input
                                            type={showStaffPassword ? 'text' : 'password'}
                                            value={formData.password || ''}
                                            onChange={(e) => handleChange('password', e.target.value)}
                                            style={{ width: '100%', padding: '10px 42px 10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.95rem', boxSizing: 'border-box' }}
                                            placeholder="รหัสผ่าน (Password)"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => setShowStaffPassword(!showStaffPassword)}
                                            style={{
                                                position: 'absolute',
                                                right: '10px',
                                                top: '50%',
                                                transform: 'translateY(-50%)',
                                                background: 'none',
                                                border: 'none',
                                                cursor: 'pointer',
                                                color: '#94a3b8',
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                padding: '4px'
                                            }}
                                        >
                                            {showStaffPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                        </button>
                                    </div>
                                </div>
                                <div className="form-group">
                                    <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>ตำแหน่ง (Role)</label>
                                    <select
                                        value={formData.role || 'Foreman'}
                                        onChange={(e) => handleChange('role', e.target.value)}
                                        style={{ width: '100%', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.95rem', boxSizing: 'border-box' }}
                                    >
                                        <option value="Foreman">Foreman (ผู้ควบคุมงาน)</option>
                                        <option value="Admin">Admin (ผู้ดูแลระบบ)</option>
                                        <option value="Manager">Manager (ผู้จัดการ)</option>
                                        <option value="Approver">Approver (ผู้อนุมัติ)</option>
                                        <option value="Customer">ลูกค้า (Customer)</option>
                                    </select>
                                </div>
                                {formData.role !== 'Customer' ? (
                                <div className="form-group">
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                                        <label style={{ fontSize: '0.85rem', fontWeight: 700, color: '#4b5563', margin: 0 }}>
                                            โครงการที่รับผิดชอบ (Assigned Projects)
                                        </label>
                                        <div style={{ display: 'flex', gap: '12px' }}>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const allCodes = projects.map(p => p.code);
                                                    handleChange('assignedProjects', allCodes);
                                                }}
                                                style={{ background: 'none', border: 'none', color: '#4f46e5', fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer', padding: 0 }}
                                            >
                                                เลือกทั้งหมด
                                            </button>
                                            <div style={{ width: '1px', height: '12px', background: '#e2e8f0' }}></div>
                                            <button
                                                type="button"
                                                onClick={() => handleChange('assignedProjects', [])}
                                                style={{ background: 'none', border: 'none', color: '#64748b', fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer', padding: 0 }}
                                            >
                                                ล้างทั้งหมด
                                            </button>
                                        </div>
                                    </div>
                                    <div style={{
                                        background: '#f8fafc', padding: '16px', borderRadius: '12px', border: '1px solid #e2e8f0',
                                        maxHeight: '160px', overflowY: 'auto', display: 'grid', gridTemplateColumns: '1fr', gap: '8px'
                                    }}>
                                        {projects.map(p => (
                                            <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontSize: '0.9rem', color: '#334155', padding: '4px 0' }}>
                                                <input
                                                    type="checkbox"
                                                    checked={(formData.assignedProjects || []).includes(p.code)}
                                                    onChange={(e) => {
                                                        const current = formData.assignedProjects || [];
                                                        if (e.target.checked) handleChange('assignedProjects', [...current, p.code]);
                                                        else handleChange('assignedProjects', current.filter((id: string) => id !== p.code));
                                                    }}
                                                    style={{ width: '18px', height: '18px', cursor: 'pointer' }}
                                                />
                                                <span style={{ fontWeight: 700, background: '#e0e7ff', color: '#4338ca', padding: '2px 8px', borderRadius: '6px', fontSize: '0.75rem', fontFamily: 'monospace' }}>{p.id}</span>
                                                {p.name}
                                            </label>
                                        ))}
                                        {projects.length === 0 && <span style={{ color: '#94a3b8', fontSize: '0.85rem', textAlign: 'center' }}>ไม่มีข้อมูลโครงการ</span>}
                                    </div>
                                </div>
                                ) : (
                                <>
                                    {/* Customer: linked projects (multi-select) → auto responsible foremen + optional support */}
                                    <div className="form-group">
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                                            <label style={{ fontSize: '0.85rem', fontWeight: 700, color: '#475569', margin: 0 }}>
                                                โครงการของลูกค้า (เลือกได้หลายโครงการ)
                                            </label>
                                            <div style={{ display: 'flex', gap: '12px' }}>
                                                <button
                                                    type="button"
                                                    onClick={() => setCustomerProjects(projects.map(p => p.code))}
                                                    style={{ background: 'none', border: 'none', color: '#0f8a6a', fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer', padding: 0 }}
                                                >
                                                    เลือกทั้งหมด
                                                </button>
                                                <div style={{ width: '1px', height: '12px', background: '#e2e8f0' }}></div>
                                                <button
                                                    type="button"
                                                    onClick={() => setCustomerProjects([])}
                                                    style={{ background: 'none', border: 'none', color: '#64748b', fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer', padding: 0 }}
                                                >
                                                    ล้างทั้งหมด
                                                </button>
                                            </div>
                                        </div>
                                        <div style={{
                                            background: '#f8fafc', padding: '16px', borderRadius: '12px', border: '1px solid #e2e8f0',
                                            maxHeight: '160px', overflowY: 'auto', display: 'grid', gridTemplateColumns: '1fr', gap: '8px'
                                        }}>
                                            {projects.map(p => (
                                                <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontSize: '0.9rem', color: '#334155', padding: '4px 0' }}>
                                                    <input
                                                        type="checkbox"
                                                        checked={selectedProjectCodes.includes(p.code)}
                                                        onChange={(e) => toggleCustomerProject(p.code, e.target.checked)}
                                                        style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#0f8a6a' }}
                                                    />
                                                    <span style={{ fontWeight: 700, background: '#e4f5ee', color: '#0a6650', padding: '2px 8px', borderRadius: '6px', fontSize: '0.75rem', fontFamily: 'monospace' }}>{p.id}</span>
                                                    {p.name}
                                                </label>
                                            ))}
                                            {projects.length === 0 && <span style={{ color: '#94a3b8', fontSize: '0.85rem', textAlign: 'center' }}>ไม่มีข้อมูลโครงการ</span>}
                                        </div>
                                    </div>

                                    <div className="form-group">
                                        <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                                            โฟร์แมนผู้รับผิดชอบ <span style={{ color: '#0f8a6a', fontWeight: 700 }}>(อัตโนมัติจากโครงการ)</span>
                                        </label>
                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                                            {responsibleForemanIds.filter(id => autoForemanIds.includes(id)).map(id => (
                                                <span key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', background: '#e4f5ee', color: '#0a6650', padding: '4px 10px', borderRadius: '20px', fontSize: '0.85rem', fontWeight: 600 }}>
                                                    {foremanName(id)}
                                                    <button type="button" onClick={() => removeForeman(id)} style={{ background: 'none', border: 'none', color: '#0a6650', cursor: 'pointer', fontWeight: 700, padding: 0, lineHeight: 1 }}>✕</button>
                                                </span>
                                            ))}
                                            {selectedProjectCodes.length === 0 && <span style={{ color: '#94a3b8', fontSize: '0.85rem' }}>เลือกโครงการเพื่อดึงโฟร์แมนผู้รับผิดชอบ</span>}
                                            {selectedProjectCodes.length > 0 && responsibleForemanIds.filter(id => autoForemanIds.includes(id)).length === 0 && (
                                                <span style={{ color: '#94a3b8', fontSize: '0.85rem' }}>โครงการที่เลือกยังไม่มีโฟร์แมนผู้รับผิดชอบ</span>
                                            )}
                                        </div>
                                    </div>

                                    <div className="form-group">
                                        <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>
                                            โฟร์แมนซัพพอร์ต <span style={{ color: '#64748b', fontWeight: 500 }}>(ออปชั่น)</span>
                                        </label>
                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                                            {responsibleForemanIds.filter(id => !autoForemanIds.includes(id)).map(id => (
                                                <span key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', background: '#eef2ff', color: '#4338ca', padding: '4px 10px', borderRadius: '20px', fontSize: '0.85rem', fontWeight: 600 }}>
                                                    {foremanName(id)}
                                                    <button type="button" onClick={() => removeForeman(id)} style={{ background: 'none', border: 'none', color: '#4338ca', cursor: 'pointer', fontWeight: 700, padding: 0, lineHeight: 1 }}>✕</button>
                                                </span>
                                            ))}
                                        </div>
                                        <select
                                            value=""
                                            onChange={(e) => { addSupportForeman(e.target.value); }}
                                            style={{ width: '100%', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.95rem', boxSizing: 'border-box' }}
                                        >
                                            <option value="">+ เพิ่มโฟร์แมนซัพพอร์ต...</option>
                                            {foremanStaff.filter((f) => !responsibleForemanIds.includes(f.id)).map((f) => (
                                                <option key={f.id} value={f.id}>{f.name}</option>
                                            ))}
                                        </select>
                                        <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '6px' }}>เพิ่มคนช่วยดูแลลูกค้ารายนี้โดยเฉพาะ (ไม่บังคับ)</div>
                                    </div>
                                </>
                                )}

                                <div className="form-group">
                                    <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>รูปโปรไฟล์ (Image URL)</label>
                                    <input
                                        type="text"
                                        value={formData.profileImage || ''}
                                        onChange={(e) => handleChange('profileImage', e.target.value)}
                                        style={{ width: '100%', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.95rem', boxSizing: 'border-box' }}
                                        placeholder="https://..."
                                    />
                                </div>
                            </>
                        )}

                        {/* Project Specific */}
                        {type === 'Projects' && (
                            <>
                                <div className="form-group">
                                    <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>ID / Code</label>
                                    <input
                                        type="text"
                                        value={formData.projectCode ? `${formData.code} / ${formData.projectCode}` : (formData.code || '')}
                                        style={{ 
                                            width: '100%', padding: '10px 14px', borderRadius: '10px', 
                                            border: '1px solid #e2e8f0', fontSize: '0.95rem', boxSizing: 'border-box',
                                            background: '#f1f5f9', cursor: 'not-allowed'
                                        }}
                                        placeholder="e.g. PRJ-001"
                                        disabled
                                    />
                                </div>
                                
                                <div className="form-group">
                                    <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>รูปโครงการ (Image URL)</label>
                                    <input
                                        type="text"
                                        value={formData.imageUrl || ''}
                                        onChange={(e) => handleChange('imageUrl', e.target.value)}
                                        style={{ width: '100%', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.95rem', boxSizing: 'border-box' }}
                                        placeholder="https://..."
                                    />
                                </div>
                            </>
                        )}

                        {/* Contractor Specific */}
                        {type === 'Contractors' && (
                            <div className="form-group">
                                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>ความเชี่ยวชาญ (Specialty)</label>
                                <input
                                    type="text"
                                    value={formData.specialty || ''}
                                    onChange={(e) => handleChange('specialty', e.target.value)}
                                    style={{ width: '100%', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.95rem', boxSizing: 'border-box' }}
                                    placeholder="เช่น งานไฟฟ้า, งานประปา"
                                />
                            </div>
                        )}

                        {/* Contact Specific */}
                        {(type === 'Staff' || type === 'Contractors') && (
                            <div className="form-group">
                                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#475569', marginBottom: '6px' }}>เบอร์โทร (Phone)</label>
                                <input
                                    type="text"
                                    value={formData.phone || ''}
                                    onChange={(e) => handleChange('phone', e.target.value)}
                                    style={{ width: '100%', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0', fontSize: '0.95rem', boxSizing: 'border-box' }}
                                    placeholder="08x-xxx-xxxx"
                                />
                            </div>
                        )}

                    </div>

                    <div style={{ marginTop: '32px', display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
                        <button
                            type="button"
                            onClick={onClose}
                            style={{
                                padding: '10px 20px', borderRadius: '12px', border: '1px solid #e2e8f0', background: '#fff',
                                color: '#64748b', fontWeight: 700, cursor: 'pointer'
                            }}
                        >
                            ยกเลิก
                        </button>
                        <button
                            type="submit"
                            style={{
                                padding: '10px 24px', borderRadius: '12px', border: 'none', background: '#4f46e5',
                                color: '#fff', fontWeight: 700, cursor: 'pointer', boxShadow: '0 4px 12px rgba(79, 70, 229, 0.3)'
                            }}
                        >
                            บันทึก
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export default MasterDataModal;
