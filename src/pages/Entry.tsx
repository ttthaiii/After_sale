import { useState, useMemo, useEffect } from 'react';
import { 
    Plus, 
    Wrench, 
    FileText, 
    Package, 
    Clock, 
    Search, 
    Edit, 
    Trash2, 
    AlertCircle,
    CheckCircle2,
    XCircle,
    ClipboardCheck,
    Info,
    ChevronDown,
    ChevronUp,
    Send
} from 'lucide-react';
import { useWorkOrders } from '../context/WorkOrderContext';
import { useAuth } from '../context/AuthContext';
import { useAlert } from '../context/AlertContext';
import ForemanReportModal from '../components/ForemanReportModal';
import CustomerCaseBucket from '../components/CustomerCaseBucket';
import { WorkOrder, WorkOrderType } from '../types';
import { useLocation, useNavigate } from 'react-router-dom';
import { formatDate, formatDateTime } from '../utils/date';
import { isWorkOrderComplete } from '../utils/workOrderComplete';
import DraftFilterBar from '../components/DraftFilterBar';
import { draftTimeBucket, daysUntil, type DraftBucket } from '../utils/draftSchedule';
import { revertCaseFromDraft } from '../utils/customerCase';
import { useIsMobile } from '../hooks/useIsMobile';
import { gridCols } from '../components/ui/responsiveGrid';
import { ts } from '../components/ui/responsiveText';

const Entry = () => {
    const { user } = useAuth();
    const showAlert = useAlert();
    const { workOrders, deleteWorkOrder } = useWorkOrders();
    const location = useLocation();
    const navigate = useNavigate();
    const isMobile = useIsMobile();

    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
    const [selectedType, setSelectedType] = useState<WorkOrderType>('AfterSale');
    const [selectedOrder, setSelectedOrder] = useState<WorkOrder | null>(null);
    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const [submitPreviewMode, setSubmitPreviewMode] = useState(false); // "ส่งงาน" opens the edit modal straight on its submit preview
    const [searchQuery, setSearchQuery] = useState('');
    // Draft plan filters — independent per zone (After-Sale / Pre-Handover).
    const [asDraftFilter, setAsDraftFilter] = useState<DraftBucket | 'all'>('all');
    const [phDraftFilter, setPhDraftFilter] = useState<DraftBucket | 'all'>('all');
    const [highlightedId, setHighlightedId] = useState<string | null>(null);
    const [modalAlert, setModalAlert] = useState<{
        isOpen: boolean;
        title: string;
        message: string;
        type: 'success' | 'info' | 'warning' | 'error';
    } | null>(null);

    // ✅ Deep Link: Handle status checking & auto-open edit modal (Case B)
    useEffect(() => {
        const params = new URLSearchParams(location.search);
        const workOrderId = params.get('id');

        if (workOrderId && workOrders.length > 0) {
            const wo = workOrders.find(w => w.id === workOrderId);
            if (wo) {
                if (wo.status === 'Rejected' || wo.status === 'Draft') {
                    setHighlightedId(workOrderId);
                    handleEditDraftOrEvaluating(wo);
                    
                    // Scroll to the element if possible (using ID or a slight delay)
                    setTimeout(() => {
                        const el = document.getElementById(`wo-card-${workOrderId}`);
                        if (el) {
                            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }
                    }, 100);

                    // Clear highlight after 5 seconds
                    setTimeout(() => setHighlightedId(null), 5000);
                } else {
                    const statusThaiMap: Record<string, string> = {
                        'Evaluating': 'อยู่ระหว่างให้แอดมินประเมิน',
                        'Assigned': 'ได้รับอนุมัติและพร้อมทำงานแล้ว',
                        'Partially Approved': 'อนุมัติบางส่วนและเริ่มงานแล้ว',
                        'In Progress': 'กำลังดำเนินการก่อสร้าง/ซ่อมแซม',
                        'For Checking': 'งานเสร็จ รอออก QR',
                        'pending_delivery': 'รอลูกค้าประเมิน',
                        'customer_reject': 'ลูกค้าส่งกลับแก้ไข',
                        'Complete': 'เสร็จสิ้นเรียบร้อยแล้ว',
                        'Cancelled': 'ถูกยกเลิกแล้ว'
                    };
                    
                    setModalAlert({
                        isOpen: true,
                        title: 'ขั้นตอนการทำงานเปลี่ยนไปแล้ว',
                        message: `ใบสั่งงานนี้ได้รับการดำเนินการส่งแก้ไขและเปลี่ยนขั้นตอนไปแล้ว (สถานะปัจจุบัน: ${statusThaiMap[wo.status] || wo.status}) จึงไม่สามารถเข้าสู่หน้าจอแก้ไขได้อีก`,
                        type: 'info'
                    });
                }

                // Clear the ID from URL
                const newParams = new URLSearchParams(location.search);
                newParams.delete('id');
                const newSearch = newParams.toString();
                navigate({ search: newSearch ? `?${newSearch}` : '' }, { replace: true });
            }
        }
    }, [location.search, workOrders, navigate]);

    // Highlight-only deep link (?highlight=) — scroll to card + glow, no modal/popup
    useEffect(() => {
        const params = new URLSearchParams(location.search);
        const highlightId = params.get('highlight');
        if (highlightId && workOrders.length > 0) {
            const wo = workOrders.find(w => w.id === highlightId);
            if (wo) {
                setHighlightedId(highlightId);
                setTimeout(() => {
                    const el = document.getElementById(`wo-card-${highlightId}`);
                    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }, 150);
                setTimeout(() => setHighlightedId(null), 4000);
            }
            const newParams = new URLSearchParams(location.search);
            newParams.delete('highlight');
            const newSearch = newParams.toString();
            navigate({ search: newSearch ? `?${newSearch}` : '' }, { replace: true });
        }
    }, [location.search, workOrders, navigate]);

    const handleCreateNew = (type: WorkOrderType) => {
        setSelectedType(type);
        setSelectedOrder(null);
        setIsCreateModalOpen(true);
    };

    // Deleting a draft. When it was seeded from a customer case ("ต่อยอด"), return that case to
    // 'claimed' first so the foreman can triage it again — otherwise it would be stuck in the
    // intermediate 'drafting' state pointing at a WO that no longer exists.
    const handleDeleteDraft = async (wo: WorkOrder) => {
        if (!window.confirm('ต้องการลบแบบร่างนี้?')) return;
        if (wo.sourceCustomerCaseId) {
            try { await revertCaseFromDraft(wo.sourceCustomerCaseId); }
            catch (e) { console.error('Failed to revert customer case on draft delete:', e); }
        }
        await deleteWorkOrder(wo.id);
    };

    const handleEditDraftOrEvaluating = async (order: WorkOrder) => {
        // Eval-lock: while an admin has this WO open for review, FM cannot edit until a decision (reject).
        if (order.evalLocked === true) {
            await showAlert('แอดมินกำลังตรวจสอบใบสั่งงานนี้อยู่ — แก้ไขไม่ได้จนกว่าแอดมินจะตีกลับงาน (reject)');
            return;
        }
        setSelectedOrder(order);
        setSelectedType(order.type);
        setIsEditModalOpen(true);
    };

    // "ส่งงาน" on a complete draft: open the same ForemanReportModal but land straight on its
    // submit preview, so the foreman eyeballs the whole work order before it goes to admin.
    // Confirm there runs the real submit (status + submittedAt + nested task statuses).
    const handleSubmitWork = async (order: WorkOrder) => {
        if (order.evalLocked === true) {
            await showAlert('แอดมินกำลังตรวจสอบใบสั่งงานนี้อยู่ — ส่งงานไม่ได้');
            return;
        }
        setSelectedOrder(order);
        setSelectedType(order.type);
        setSubmitPreviewMode(true);
        setIsEditModalOpen(true);
    };

    // Live reference to selectedOrder — updates when subcollections load (avoids frozen snapshot bug)
    const liveSelectedOrder = useMemo(() => {
        if (!selectedOrder) return null;
        return workOrders.find(wo => wo.id === selectedOrder.id) || selectedOrder;
    }, [selectedOrder, workOrders]);

    // Filter logic: Only Draft and Evaluating (รอประเมิน)
    const filteredDrafts = useMemo(() => {
        return workOrders.filter(wo => 
            wo.status === 'Draft' && 
            (user?.role === 'Admin' || wo.reporterId === user?.id) &&
            (searchQuery === '' || (wo.locationName || '').toLowerCase().includes(searchQuery.toLowerCase()) || (wo.id || '').toLowerCase().includes(searchQuery.toLowerCase()))
        ).sort((a, b) => {
            // Urgency-first (Phase 2): dated plans ascending — every past (overdue) date sorts
            // before every future one, so overdue + soonest float to the top; undated drafts last.
            const ad = a.appointmentDate || '';
            const bd = b.appointmentDate || '';
            if (ad && bd) return ad.localeCompare(bd);
            if (ad) return -1;
            if (bd) return 1;
            return 0;
        });
    }, [workOrders, user, searchQuery]);

    const filteredTracking = useMemo(() => {
        return workOrders
            .filter(wo => 
                // Route by TASK (Option A): show WOs in evaluation, plus any WO holding a Rejected task
                // (admin-rejected — FM must fix+resubmit or acknowledge), even inside a Partially Approved WO.
                // taskArchived = FM already cancelled that task — it's resolved, don't keep the WO stuck here.
                (wo.status === 'Evaluating' || (wo.categories || []).some(c => (c.tasks || []).some(t => t.status === 'Rejected' && !t.taskArchived))) &&
                !wo.isArchived &&
                (user?.role === 'Admin' || wo.reporterId === user?.id) &&
                (searchQuery === '' || (wo.locationName || '').toLowerCase().includes(searchQuery.toLowerCase()) || (wo.id || '').toLowerCase().includes(searchQuery.toLowerCase()))
            )
            .sort((a, b) => {
                const dateA = new Date(a.submittedAt || a.createdAt).getTime();
                const dateB = new Date(b.submittedAt || b.createdAt).getTime();
                return dateB - dateA; // Descending: Newest first
            });
    }, [workOrders, user, searchQuery]);

    // Customer-intake drafts (Phase C): seeded from a customer case via "ต่อยอด". They get
    // their OWN clearly-separated zone and are kept OUT of the normal internal-draft zones so
    // the foreman always sees which work started from a customer request.
    const customerDrafts = filteredDrafts.filter(wo => !!wo.sourceCustomerCaseId);

    // Split by type (internal drafts only — customer-seeded drafts live in their own zone).
    const afterSaleDrafts = filteredDrafts.filter(wo => wo.type === 'AfterSale' && !wo.sourceCustomerCaseId);
    const preHandoverDrafts = filteredDrafts.filter(wo => wo.type === 'PreHandover' && !wo.sourceCustomerCaseId);
    const afterSaleTracking = filteredTracking.filter(wo => wo.type === 'AfterSale');
    const preHandoverTracking = filteredTracking.filter(wo => wo.type === 'PreHandover');

    // Apply the per-zone time filter (single source: draftTimeBucket).
    const visibleAfterSaleDrafts = afterSaleDrafts.filter(wo =>
        asDraftFilter === 'all' || draftTimeBucket(wo.appointmentDate) === asDraftFilter);
    const visiblePreHandoverDrafts = preHandoverDrafts.filter(wo =>
        phDraftFilter === 'all' || draftTimeBucket(wo.appointmentDate) === phDraftFilter);

    const StatusBadge = ({ status }: { status: string }) => {
        const styles: Record<string, { bg: string, text: string, label: string, icon: any }> = {
            'Evaluating': { bg: '#eff6ff', text: '#3b82f6', label: 'รอประเมิน', icon: <Search size={12} /> },
            'Assigned': { bg: '#f0fdf4', text: '#22c55e', label: 'มอบหมายแล้ว', icon: <CheckCircle2 size={12} /> },
            'Partially Approved': { bg: '#fff7ed', text: '#f97316', label: 'อนุมัติบางส่วน', icon: <CheckCircle2 size={12} /> },
            'In Progress': { bg: '#f5f3ff', text: '#8b5cf6', label: 'กำลังดำเนินการ', icon: <Wrench size={12} /> },
            'For Checking': { bg: '#ecfeff', text: '#0891b2', label: 'รอออก QR', icon: <CheckCircle2 size={12} /> },
            'pending_delivery': { bg: '#fefce8', text: '#ca8a04', label: 'รอลูกค้าประเมิน', icon: <Clock size={12} /> },
            'customer_reject': { bg: '#fef2f2', text: '#dc2626', label: 'ลูกค้าปฏิเสธ', icon: <XCircle size={12} /> },
            'Complete': { bg: '#f0fdf4', text: '#16a34a', label: 'เสร็จสิ้น', icon: <CheckCircle2 size={12} /> },
            'Rejected': { bg: '#fef2f2', text: '#ef4444', label: 'ปฏิเสธ', icon: <XCircle size={12} /> },
        };

        const style = styles[status] || { bg: '#f3f4f6', text: '#6b7280', label: status, icon: <Clock size={12} /> };

        return (
            <span style={{ 
                display: 'inline-flex', 
                alignItems: 'center', 
                gap: '4px',
                padding: '4px 10px', 
                borderRadius: '99px', 
                fontSize: '0.75rem', 
                fontWeight: 600, 
                backgroundColor: style.bg, 
                color: style.text,
                boxShadow: `inset 0 0 0 1px ${style.text}20`
            }}>
                {style.icon}
                {style.label}
            </span>
        );
    };

    const ActionCard = ({ title, subtitle, icon: Icon, color, onClick }: any) => (
        <button
            onClick={onClick}
            style={{
                background: '#ffffff',
                border: '1px solid #e5e7eb',
                borderRadius: '24px',
                padding: isMobile ? '14px 16px' : '24px 32px',
                textAlign: 'left',
                display: 'flex',
                alignItems: 'center',
                gap: isMobile ? '12px' : '24px',
                cursor: 'pointer',
                transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
                width: '100%',
                boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05)',
                position: 'relative',
                overflow: 'hidden'
            }}
            onMouseOver={(e) => {
                e.currentTarget.style.transform = 'translateY(-4px)';
                e.currentTarget.style.boxShadow = '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)';
                e.currentTarget.style.borderColor = color;
            }}
            onMouseOut={(e) => {
                e.currentTarget.style.transform = 'translateY(0)';
                e.currentTarget.style.boxShadow = '0 4px 6px -1px rgba(0, 0, 0, 0.05)';
                e.currentTarget.style.borderColor = '#e5e7eb';
            }}
        >
            <div style={{
                background: `linear-gradient(135deg, ${color}20 0%, ${color}10 100%)`,
                width: isMobile ? '44px' : '60px',
                height: isMobile ? '44px' : '60px',
                borderRadius: isMobile ? '12px' : '16px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: color,
                flexShrink: 0
            }}>
                <Icon size={isMobile ? 22 : 28} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
                <h3 style={{ margin: 0, fontSize: ts(isMobile, 'h2', '1.15rem'), fontWeight: 700, color: '#111827' }}>{title}</h3>
                <p style={{ margin: '2px 0 0 0', fontSize: ts(isMobile, 'label', '0.85rem'), color: '#6b7280', fontWeight: 500, whiteSpace: isMobile ? 'nowrap' : undefined, overflow: isMobile ? 'hidden' : undefined, textOverflow: isMobile ? 'ellipsis' : undefined }}>{subtitle}</p>
            </div>
            <div style={isMobile ? { flexShrink: 0, width: '40px', height: '40px', borderRadius: '50%', background: color, color: '#ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center' } : { color: '#9ca3af' }}>
                <Plus size={20} />
            </div>
        </button>
    );

    const SectionHeader = ({ title, count, color }: any) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px' }}>
            <div style={{ width: '3px', height: '16px', background: color, borderRadius: '4px' }} />
            <h2 style={{ margin: 0, fontSize: ts(isMobile, 'h3', '1rem'), fontWeight: 700, color: '#111827' }}>{title}</h2>
            {count > 0 && (
                <span style={{ 
                    background: `${color}15`, 
                    color: color, 
                    padding: '2px 8px', 
                    borderRadius: '8px', 
                    fontSize: '0.7rem', 
                    fontWeight: 800 
                }}>
                    {count}
                </span>
            )}
        </div>
    );

    const WorkOrderCard = ({ wo, isDraft }: { wo: WorkOrder, isDraft: boolean }) => {
        // Once admin has decided ANY task (evaluation started), whole-WO edit + cancel are locked (Step 1b).
        // A cancelled (taskArchived) Rejected task is already resolved — it shouldn't hold this lock on its own.
        const hasDecidedTask = (wo.categories || []).some(c => (c.tasks || []).some(t =>
            ['Assigned', 'In Progress', 'For Checking', 'pending_delivery', 'Complete'].includes(t.status) ||
            (t.status === 'Rejected' && !t.taskArchived)));
        const rejectionReason = wo.status === 'Rejected' ? wo.categories
            .flatMap(c => c.tasks)
            .find(t => t.status === 'Rejected' && t.rootCause && !t.taskArchived)?.rootCause : null;
        // Mobile: collapse the status timeline + action buttons behind a toggle so the
        // card matches the compact mockup by default (progressive disclosure). Desktop
        // is unaffected — showDetails is always true when !isMobile.
        const [expanded, setExpanded] = useState(false);
        const showDetails = !isMobile || expanded;

        // Future-work-plan: a draft whose expected date is already past = a slipped plan.
        // Overdue classification is single-sourced in utils/draftSchedule (same rule the
        // filter bar uses), so the card badge and the summary counts can never disagree.
        const isOverdue = isDraft && draftTimeBucket(wo.appointmentDate) === 'overdue';
        const daysOverdue = isOverdue ? -daysUntil(wo.appointmentDate!) : 0;

        return (
            <div
                id={`wo-card-${wo.id}`}
                style={{
                    background: highlightedId === wo.id ? '#fffbeb' : '#ffffff',
                    border: highlightedId === wo.id ? '2px solid #f59e0b' : '1px solid #f3f4f6',
                    borderRadius: isMobile ? '16px' : '20px',
                    padding: isMobile ? '12px 14px' : '16px 20px',
                    marginBottom: isMobile ? '10px' : '12px',
                    display: 'flex',
                    flexDirection: 'row',
                    flexWrap: isMobile ? 'wrap' : undefined,
                    alignItems: 'flex-start', // Top-aligned
                    gap: isMobile ? '10px 12px' : '16px',
                    transition: 'all 0.4s cubic-bezier(0.4, 0, 0.2, 1)',
                    boxShadow: highlightedId === wo.id ? '0 10px 15px -3px rgba(245, 158, 11, 0.2)' : '0 1px 2px 0 rgba(0, 0, 0, 0.05)',
                    cursor: 'pointer',
                    minHeight: isMobile ? 'auto' : '100px', // Uniform height
                    position: 'relative',
                    transform: highlightedId === wo.id ? 'scale(1.02)' : 'translateY(0)',
                    zIndex: highlightedId === wo.id ? 10 : 1
                }}
                onMouseOver={(e) => {
                    e.currentTarget.style.borderColor = '#e5e7eb';
                    e.currentTarget.style.boxShadow = '0 4px 6px -1px rgba(0, 0, 0, 0.05)';
                    e.currentTarget.style.transform = 'translateY(-1px)';
                }}
                onMouseOut={(e) => {
                    e.currentTarget.style.borderColor = '#f3f4f6';
                    e.currentTarget.style.boxShadow = '0 1px 2px 0 rgba(0, 0, 0, 0.05)';
                    e.currentTarget.style.transform = 'translateY(0)';
                }}
                onClick={() => handleEditDraftOrEvaluating(wo)}
            >
                {/* Icon Column */}
                <div style={{
                    width: isMobile ? '40px' : '48px',
                    height: isMobile ? '40px' : '48px',
                    background: '#f8fafc',
                    borderRadius: isMobile ? '12px' : '14px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: wo.type === 'AfterSale' ? '#6366f1' : '#10b981',
                    flexShrink: 0,
                    marginTop: '2px'
                }}>
                    <Package size={isMobile ? 20 : 22} />
                </div>

                {/* Content Column */}
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                        <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#94a3b8', letterSpacing: '0.02em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{wo.id}</span>
                    </div>
                    
                    <h4 style={{ 
                        margin: 0, 
                        fontSize: '0.95rem', 
                        fontWeight: 800, 
                        color: '#1e293b',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis'
                    }}>
                        {wo.locationName}
                    </h4>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginTop: '4px' }}>
                        <span style={{ fontSize: '0.75rem', color: '#64748b', fontWeight: 500 }}>
                            {formatDateTime(wo.submittedAt || wo.createdAt)}
                        </span>
                        {!isDraft && <StatusBadge status={wo.status} />}
                        {isDraft && wo.appointmentDate && (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.75rem', fontWeight: 700, color: isOverdue ? '#ef4444' : '#0891b2' }}>
                                <Clock size={12} /> คาดการณ์: {formatDate(wo.appointmentDate)}
                            </span>
                        )}
                        {isOverdue && (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '1px 10px', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '100px', fontSize: '0.72rem', color: '#ef4444', fontWeight: 800 }}>
                                <AlertCircle size={12} /> เลยกำหนด {daysOverdue} วัน
                            </span>
                        )}
                        
                        {/* Rejection Reason - Following Status */}
                        {rejectionReason && (
                            <span style={{ 
                                padding: '2px 10px', 
                                background: '#fff1f2', 
                                border: '1px solid #fecaca',
                                borderRadius: '100px',
                                fontSize: '0.75rem', 
                                color: '#991b1b', 
                                fontWeight: 600,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px'
                            }}>
                                <AlertCircle size={12} /> {rejectionReason}
                            </span>
                        )}
                    </div>

                    {/* Mobile: toggle + (when the draft is complete) the "ส่งงาน" button, side by side.
                        The toggle reveals the full timeline + action buttons; "ส่งงาน" is surfaced here
                        even while collapsed so the primary "ready to send" action isn't buried (desktop
                        shows it in the action column). "ส่งงาน" is gated !expanded so it never duplicates
                        the one in the expanded action block below. */}
                    {isMobile && (
                        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginTop: '6px' }}>
                            <button
                                onClick={(e) => { e.stopPropagation(); setExpanded(v => !v); }}
                                style={{ padding: '4px 10px', display: 'flex', alignItems: 'center', gap: '4px', background: '#f1f5f9', color: '#475569', border: '1px solid #e2e8f0', borderRadius: '8px', fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer' }}
                            >
                                {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                {expanded ? 'ซ่อนรายละเอียด' : 'ดูรายละเอียด'}
                            </button>
                            {!expanded && isDraft && isWorkOrderComplete(wo) && wo.evalLocked !== true && !hasDecidedTask && (
                                <button
                                    onClick={(e) => { e.stopPropagation(); handleSubmitWork(wo); }}
                                    title="ส่งงานให้แอดมินประเมิน"
                                    style={{ padding: '4px 12px', display: 'flex', alignItems: 'center', gap: '6px', background: '#16a34a', color: '#fff', border: '1px solid #15803d', borderRadius: '8px', fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer' }}
                                >
                                    <Send size={14} /> ส่งงาน
                                </button>
                            )}
                        </div>
                    )}

                    {/* ✅ Status Progress Timeline */}
                    {!isDraft && showDetails && (
                        <div style={{
                            marginTop: '12px',
                            padding: '12px',
                            background: '#f8fafc',
                            borderRadius: '12px',
                            display: 'flex',
                            flexDirection: isMobile ? 'column' : 'row',
                            alignItems: isMobile ? 'flex-start' : 'center',
                            gap: '8px'
                        }}>
                            {/* Step 1: Submitted */}
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <div style={{ width: '18px', height: '18px', borderRadius: '50%', background: '#22c55e', color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                    <CheckCircle2 size={12} />
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                    <span style={{ fontSize: '0.65rem', fontWeight: 800, color: '#1e293b', whiteSpace: 'nowrap' }}>ส่งแล้ว</span>
                                    <span style={{ fontSize: '0.6rem', color: '#64748b' }}>{formatDate(wo.createdAt)}</span>
                                </div>
                            </div>

                            <div style={{ flex: 1, height: '2px', background: wo.adminReviewedAt ? '#22c55e' : '#e2e8f0', display: isMobile ? 'none' : 'block' }} />

                            {/* Step 2: Admin Reviewed */}
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <div style={{ 
                                    width: '18px', height: '18px', borderRadius: '50%', 
                                    background: wo.adminReviewedAt ? '#22c55e' : '#f1f5f9', 
                                    color: wo.adminReviewedAt ? 'white' : '#94a3b8',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    border: wo.adminReviewedAt ? 'none' : '1px solid #e2e8f0'
                                }}>
                                    {wo.adminReviewedAt ? <CheckCircle2 size={12} /> : <div style={{ width: '4px', height: '4px', borderRadius: '50%', background: '#94a3b8' }} />}
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                    <span style={{ fontSize: '0.65rem', fontWeight: 800, color: wo.adminReviewedAt ? '#1e293b' : '#94a3b8', whiteSpace: 'nowrap' }}>แอดมินเปิดดู</span>
                                    {wo.adminReviewedAt && <span style={{ fontSize: '0.6rem', color: '#64748b' }}>{formatDate(wo.adminReviewedAt)}</span>}
                                </div>
                            </div>

                            <div style={{ flex: 1, height: '2px', background: (wo.status !== 'Evaluating' && wo.status !== 'Draft') ? '#22c55e' : '#e2e8f0', display: isMobile ? 'none' : 'block' }} />

                            {/* Step 3: Result */}
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <div style={{ 
                                    width: '18px', height: '18px', borderRadius: '50%', 
                                    background: (wo.status !== 'Evaluating' && wo.status !== 'Draft') ? (wo.status === 'Rejected' ? '#ef4444' : '#22c55e') : '#f1f5f9', 
                                    color: 'white',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    border: (wo.status !== 'Evaluating' && wo.status !== 'Draft') ? 'none' : '1px solid #e2e8f0'
                                }}>
                                    {(wo.status !== 'Evaluating' && wo.status !== 'Draft') ? (wo.status === 'Rejected' ? <XCircle size={12} /> : <CheckCircle2 size={12} />) : <div style={{ width: '4px', height: '4px', borderRadius: '50%', background: '#94a3b8' }} />}
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                    <span style={{ fontSize: '0.65rem', fontWeight: 800, color: (wo.status !== 'Evaluating' && wo.status !== 'Draft') ? '#1e293b' : '#94a3b8', whiteSpace: 'nowrap' }}>
                                        {wo.status === 'Evaluating' ? 'กำลังประเมิน' : (wo.status === 'Rejected' ? 'ปฏิเสธ' : 'ประเมินแล้ว')}
                                    </span>
                                </div>
                            </div>
                        </div>
                    )}
                </div>

                {/* Actions Column - Vertical Arrangement (full-width row on mobile, below icon+content) */}
                {showDetails && (
                <div style={{ display: 'flex', flexDirection: isMobile ? 'row' : 'column', flexWrap: 'wrap', gap: '6px', justifyContent: isMobile ? 'flex-start' : 'center', alignSelf: 'stretch', flexBasis: isMobile ? '100%' : undefined }}>
                    {/* "ส่งงาน" (submit) FIRST — top of the column on desktop: shows ONLY when the draft
                        is complete (a "green light" that it's ready). Same rule as the in-form Submit
                        (utils/workOrderComplete.isWorkOrderComplete) — single source. */}
                    {isDraft && isWorkOrderComplete(wo) && wo.evalLocked !== true && !hasDecidedTask && (
                    <button
                        onClick={(e) => { e.stopPropagation(); handleSubmitWork(wo); }}
                        title="ส่งงานให้แอดมินประเมิน"
                        style={{
                            padding: '6px 12px',
                            color: '#fff',
                            background: '#16a34a',
                            border: '1px solid #15803d',
                            borderRadius: '8px',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '6px',
                            fontSize: '0.75rem',
                            fontWeight: 700,
                            transition: 'all 0.15s',
                            minWidth: isMobile ? 'auto' : '94px'
                        }}
                        onMouseOver={(e) => { e.currentTarget.style.background = '#15803d'; }}
                        onMouseOut={(e) => { e.currentTarget.style.background = '#16a34a'; }}
                    >
                        <Send size={14} />
                        ส่งงาน
                    </button>
                    )}
                    {wo.evalLocked === true && (
                        <div style={{ fontSize: '0.65rem', fontWeight: 800, color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '6px 8px', textAlign: 'center', minWidth: '94px', lineHeight: 1.3 }}>
                            🔒 แอดมินกำลังตรวจสอบ
                        </div>
                    )}
                    {!hasDecidedTask && wo.evalLocked !== true && (
                    <button
                        onClick={(e) => { e.stopPropagation(); handleEditDraftOrEvaluating(wo); }}
                        title={wo.status === 'Rejected' ? 'แก้ไขใหม่' : 'แก้ไข'}
                        style={{ 
                            padding: '6px 12px', 
                            color: '#4f46e5', 
                            background: '#eff6ff', 
                            border: '1px solid #dbeafe', 
                            borderRadius: '8px', 
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '6px',
                            fontSize: '0.75rem',
                            fontWeight: 700,
                            transition: 'all 0.15s',
                            minWidth: isMobile ? 'auto' : '94px'
                        }}
                        onMouseOver={(e) => { e.currentTarget.style.background = '#dbeafe'; }}
                        onMouseOut={(e) => { e.currentTarget.style.background = '#eff6ff'; }}
                    >
                        <Edit size={14} />
                        {wo.status === 'Rejected' ? 'แก้ไขใหม่' : 'แก้ไข'}
                    </button>
                    )}

                    {isDraft && (
                        <button
                            onClick={(e) => { e.stopPropagation(); handleDeleteDraft(wo); }}
                            style={{ 
                                padding: '6px 12px', 
                                color: '#ef4444', 
                                background: '#fef2f2', 
                                border: '1px solid #fee2e2', 
                                borderRadius: '8px', 
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '6px',
                                fontSize: '0.75rem',
                                fontWeight: 700,
                                transition: 'all 0.15s',
                                minWidth: isMobile ? 'auto' : '94px'
                            }}
                            onMouseOver={(e) => { e.currentTarget.style.background = '#fee2e2'; }}
                            onMouseOut={(e) => { e.currentTarget.style.background = '#fef2f2'; }}
                        >
                            <Trash2 size={14} />
                            ลบแบบร่าง
                        </button>
                    )}
                    
                    {wo.status === 'Evaluating' && !hasDecidedTask && wo.evalLocked !== true && (
                        <button
                            onClick={(e) => { e.stopPropagation(); if(window.confirm('ยืนยันการยกเลิกใบงานนี้?')) deleteWorkOrder(wo.id); }}
                            style={{ 
                                padding: '6px 12px', 
                                color: '#ef4444', 
                                background: '#fff1f2', 
                                border: '1px solid #fee2e2', 
                                borderRadius: '8px', 
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '6px',
                                fontSize: '0.75rem',
                                fontWeight: 700,
                                transition: 'all 0.15s',
                                minWidth: isMobile ? 'auto' : '94px'
                            }}
                            onMouseOver={(e) => { e.currentTarget.style.background = '#fee2e2'; }}
                            onMouseOut={(e) => { e.currentTarget.style.background = '#fff1f2'; }}
                        >
                            <XCircle size={14} />
                            ยกเลิก
                        </button>
                    )}
                </div>
                )}
            </div>
        );
    };

    const ScrollableZone = ({ children, emptyIcon: EmptyIcon, emptyText }: any) => (
        <div style={{ 
            height: '280px', 
            overflowY: 'auto', 
            paddingRight: '8px',
            scrollbarWidth: 'thin',
            scrollbarColor: '#e5e7eb transparent'
        }}>
            {children.length > 0 ? children : (
                <div style={{ 
                    height: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: '#f9fafb',
                    border: '1px dashed #e5e7eb',
                    borderRadius: '24px',
                    color: '#9ca3af'
                }}>
                    <EmptyIcon size={40} style={{ marginBottom: '12px', opacity: 0.5 }} />
                    <p style={{ margin: 0, fontSize: '0.85rem', fontWeight: 500 }}>{emptyText}</p>
                </div>
            )}
        </div>
    );

    return (
        <div style={{
            padding: isMobile ? '16px' : '40px',
            maxWidth: '1600px',
            margin: '0 auto',
            fontFamily: "'Plus Jakarta Sans', 'Sarabun', sans-serif"
        }}>
            {/* Header Area */}
            <div style={{ marginBottom: isMobile ? '24px' : '40px', display: 'flex', flexDirection: isMobile ? 'column' : 'row', gap: isMobile ? '16px' : '0', justifyContent: 'space-between', alignItems: isMobile ? 'stretch' : 'flex-end' }}>
                <div>
                    <h1 style={{ margin: 0, fontSize: ts(isMobile, 'display', '2.25rem'), fontWeight: 800, color: '#111827', letterSpacing: '-0.025em' }}>
                        ใบงานและติดตามผล
                    </h1>
                    <p style={{ margin: '8px 0 0 0', fontSize: ts(isMobile, 'body', '1rem'), color: '#6b7280', fontWeight: 500 }}>
                        ศุนย์รวมการจัดการใบงานและติดตามสถานะประเมิน
                    </p>
                </div>
                
                <div style={{ display: 'flex', gap: '12px', width: isMobile ? '100%' : undefined }}>
                    <div style={{ position: 'relative', width: isMobile ? '100%' : undefined }}>
                        <Search style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#9ca3af' }} size={18} />
                        <input
                            type="text"
                            placeholder="ค้นหาเลขที่หรือสถานที่..."
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            style={{
                                padding: '12px 16px 12px 40px',
                                border: '1px solid #e5e7eb',
                                borderRadius: '12px',
                                width: isMobile ? '100%' : '320px',
                                outline: 'none',
                                fontSize: '0.9rem',
                                background: '#f9fafb',
                                transition: 'all 0.2s'
                            }}
                        />
                    </div>
                </div>
            </div>

            {/* Top Action Cards */}
            <div style={{ display: 'grid', gridTemplateColumns: gridCols(isMobile, '1fr 1fr'), gap: isMobile ? '16px' : '24px', marginBottom: isMobile ? '28px' : '48px' }}>
                <ActionCard 
                    title="แจ้งซ่อมทั่วไป"
                    subtitle="งานซ่อมบำรุงและดูแลหลังการขาย (After Sale)"
                    icon={Wrench}
                    color="#6366f1"
                    onClick={() => handleCreateNew('AfterSale')}
                />
                <ActionCard 
                    title="ตรวจรับห้อง"
                    subtitle="การตรวจรับมอบคุณภาพก่อนส่งมอบ (Pre-handover)"
                    icon={ClipboardCheck}
                    color="#10b981"
                    onClick={() => handleCreateNew('PreHandover')}
                />
            </div>

            {/* Customer-opened cases routed to this foreman (Phase 3) — above the
                internal drafts/tracking grid. Renders nothing when there are none. */}
            <CustomerCaseBucket />

            {/* Customer-intake drafts (Phase C): WOs seeded from a customer case via "ต่อยอด",
                in their OWN zone — a clear "งานลูกค้า" staging area, distinct from internal drafts.
                The foreman opens one to finish & submit it; submitting flips the case to escalated. */}
            {customerDrafts.length > 0 && (
                <div style={{ background: '#f5f3ff', borderRadius: '24px', border: '1px solid #ddd6fe', padding: isMobile ? '14px' : '24px', marginBottom: '20px', boxShadow: '0 2px 4px rgba(0,0,0,0.02)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
                        <div style={{ background: '#7c3aed15', color: '#7c3aed', width: '32px', height: '32px', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <Package size={18} />
                        </div>
                        <h2 style={{ margin: 0, fontSize: ts(isMobile, 'h2', '1rem'), fontWeight: 800, color: '#111827' }}>แบบร่างจากลูกค้า</h2>
                        <span style={{ background: '#7c3aed', color: '#fff', fontWeight: 700, fontSize: '0.72rem', padding: '2px 9px', borderRadius: '20px' }}>{customerDrafts.length}</span>
                        <span style={{ color: '#7c3aed', fontSize: '0.78rem', fontWeight: 600 }}>— ต่อยอดจากเคสที่ลูกค้าเปิดมา · กรอกให้ครบแล้วกด “ส่งงาน”</span>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: gridCols(isMobile, 'repeat(auto-fill, minmax(320px, 1fr))'), gap: '14px' }}>
                        {customerDrafts.map(wo => <WorkOrderCard key={wo.id} wo={wo} isDraft={true} />)}
                    </div>
                </div>
            )}

            {/* Dashboard Content: 4-Zone Grid */}
            <div style={{
                display: 'grid',
                gridTemplateColumns: gridCols(isMobile, '1fr 1fr'),
                gap: '20px' // Reduced gap as requested
            }}>
                
                {/* 1. After Sale Drafts */}
                <div style={{ background: '#ffffff', borderRadius: '24px', border: '1px solid #f3f4f6', padding: isMobile ? '12px' : '24px', boxShadow: '0 2px 4px rgba(0,0,0,0.02)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
                        <div style={{ 
                            background: '#6366f115', color: '#6366f1',
                            width: '32px', height: '32px', borderRadius: '10px',
                            display: 'flex', alignItems: 'center', justifyContent: 'center'
                        }}>
                            <Wrench size={18} />
                        </div>
                        <h2 style={{ margin: 0, fontSize: ts(isMobile, 'h2', '1rem'), fontWeight: 800, color: '#111827' }}>แบบร่างแจ้งซ่อมทั่วไป</h2>
                    </div>
                    {afterSaleDrafts.length > 0 && (
                        <DraftFilterBar
                            drafts={afterSaleDrafts}
                            value={asDraftFilter}
                            onChange={setAsDraftFilter}
                            accentColor="#6366f1"
                            isMobile={isMobile}
                        />
                    )}
                    <ScrollableZone emptyIcon={FileText} emptyText="ไม่มีแบบร่างในหมวดนี้">
                        {visibleAfterSaleDrafts.map(wo => <WorkOrderCard key={wo.id} wo={wo} isDraft={true} />)}
                    </ScrollableZone>
                </div>

                {/* 2. Pre-Handover Drafts */}
                <div style={{ background: '#ffffff', borderRadius: '24px', border: '1px solid #f3f4f6', padding: isMobile ? '12px' : '24px', boxShadow: '0 2px 4px rgba(0,0,0,0.02)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
                        <div style={{ 
                            background: '#10b98115', color: '#10b981',
                            width: '32px', height: '32px', borderRadius: '10px',
                            display: 'flex', alignItems: 'center', justifyContent: 'center'
                        }}>
                            <ClipboardCheck size={18} />
                        </div>
                        <h2 style={{ margin: 0, fontSize: ts(isMobile, 'h2', '1rem'), fontWeight: 800, color: '#111827' }}>แบบร่างตรวจรับห้อง</h2>
                    </div>
                    {preHandoverDrafts.length > 0 && (
                        <DraftFilterBar
                            drafts={preHandoverDrafts}
                            value={phDraftFilter}
                            onChange={setPhDraftFilter}
                            accentColor="#10b981"
                            isMobile={isMobile}
                        />
                    )}
                    <ScrollableZone emptyIcon={FileText} emptyText="ไม่มีแบบร่างในหมวดนี้">
                        {visiblePreHandoverDrafts.map(wo => <WorkOrderCard key={wo.id} wo={wo} isDraft={true} />)}
                    </ScrollableZone>
                </div>

                {/* 3. After Sale Tracking */}
                <div style={{ background: '#ffffff', borderRadius: '24px', border: '1px solid #f3f4f6', padding: isMobile ? '12px' : '24px', boxShadow: '0 2px 4px rgba(0,0,0,0.02)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
                        <div style={{ 
                            background: '#6366f115', color: '#6366f1',
                            width: '32px', height: '32px', borderRadius: '10px',
                            display: 'flex', alignItems: 'center', justifyContent: 'center'
                        }}>
                            <Clock size={18} />
                        </div>
                        <h2 style={{ margin: 0, fontSize: ts(isMobile, 'h2', '1rem'), fontWeight: 800, color: '#111827' }}>ติดตามการแจ้งซ่อม</h2>
                    </div>
                    <SectionHeader title="รายการรอประเมิน / แก้ไข" count={afterSaleTracking.length} color="#6366f1" />
                    <ScrollableZone emptyIcon={Clock} emptyText="ไม่มีงานที่รอประเมิน">
                        {afterSaleTracking.map(wo => <WorkOrderCard key={wo.id} wo={wo} isDraft={false} />)}
                    </ScrollableZone>
                </div>

                {/* 4. Pre-Handover Tracking */}
                <div style={{ background: '#ffffff', borderRadius: '24px', border: '1px solid #f3f4f6', padding: isMobile ? '12px' : '24px', boxShadow: '0 2px 4px rgba(0,0,0,0.02)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
                        <div style={{ 
                            background: '#10b98115', color: '#10b981',
                            width: '32px', height: '32px', borderRadius: '10px',
                            display: 'flex', alignItems: 'center', justifyContent: 'center'
                        }}>
                            <Clock size={18} />
                        </div>
                        <h2 style={{ margin: 0, fontSize: ts(isMobile, 'h2', '1rem'), fontWeight: 800, color: '#111827' }}>ติดตามการตรวจรับ</h2>
                    </div>
                    <SectionHeader title="รายการรอประเมิน / แก้ไข" count={preHandoverTracking.length} color="#10b981" />
                    <ScrollableZone emptyIcon={Clock} emptyText="ไม่มีงานที่รอประเมิน">
                        {preHandoverTracking.map(wo => <WorkOrderCard key={wo.id} wo={wo} isDraft={false} />)}
                    </ScrollableZone>
                </div>

            </div>

            {/* Modals */}
            <ForemanReportModal 
                isOpen={isCreateModalOpen} 
                onClose={() => setIsCreateModalOpen(false)} 
                initialWorkType={selectedType}
            />

            <ForemanReportModal
                isOpen={isEditModalOpen}
                onClose={() => { setIsEditModalOpen(false); setSubmitPreviewMode(false); }}
                editWorkOrder={liveSelectedOrder || undefined}
                startInSubmitPreview={submitPreviewMode}
            />

            {modalAlert && modalAlert.isOpen && (
                <div style={{
                    position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
                    backgroundColor: 'rgba(15, 23, 42, 0.4)', backdropFilter: 'blur(12px)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    zIndex: 2000, padding: '2rem', animation: 'fadeIn 0.3s ease'
                }}>
                    <div style={{
                        backgroundColor: 'rgba(255, 255, 255, 0.85)', backdropFilter: 'blur(20px)',
                        border: '1px solid rgba(255, 255, 255, 0.4)', borderRadius: '24px',
                        padding: '2.5rem', maxWidth: '480px', width: '100%', textAlign: 'center',
                        boxShadow: '0 20px 40px -15px rgba(0, 0, 0, 0.1)',
                        animation: 'scaleIn 0.3s cubic-bezier(0.34, 1.56, 0.64, 1)'
                    }}>
                        <div style={{
                            width: '64px', height: '64px', borderRadius: '20px',
                            background: modalAlert.type === 'success' 
                                ? 'linear-gradient(135deg, #10b981 0%, #059669 100%)' 
                                : modalAlert.type === 'warning'
                                    ? 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)'
                                    : modalAlert.type === 'error'
                                        ? 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)'
                                        : 'linear-gradient(135deg, #6366f1 0%, #4f46e5 100%)',
                            color: '#ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center',
                            margin: '0 auto 1.5rem auto', boxShadow: '0 8px 16px rgba(0,0,0,0.1)'
                        }}>
                            {modalAlert.type === 'success' ? <CheckCircle2 size={32} /> :
                             modalAlert.type === 'warning' ? <AlertCircle size={32} /> :
                             modalAlert.type === 'error' ? <XCircle size={32} /> : <Info size={32} />}
                        </div>
                        <h3 style={{ margin: '0 0 0.75rem 0', fontSize: '1.4rem', fontWeight: 800, color: '#0f172a' }}>{modalAlert.title}</h3>
                        <p style={{ margin: '0 0 2rem 0', fontSize: '0.95rem', color: '#475569', lineHeight: 1.6, fontWeight: 500 }}>{modalAlert.message}</p>
                        <button
                            onClick={() => setModalAlert(null)}
                            style={{
                                width: '100%', padding: '12px 24px', background: '#0f172a', color: '#ffffff',
                                border: 'none', borderRadius: '14px', fontSize: '0.95rem', fontWeight: 700,
                                cursor: 'pointer', transition: 'all 0.2s', boxShadow: '0 4px 12px rgba(15, 23, 42, 0.15)'
                            }}
                        >
                            ตกลง
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};

export default Entry;
