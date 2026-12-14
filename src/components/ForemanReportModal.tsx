import { useState, useEffect, useRef } from 'react';
import { X, Plus, Trash2, Save, Camera, ClipboardCheck, Wrench, ChevronDown, Loader2, FileText, Paperclip, Ban } from 'lucide-react';
import { useWorkOrders } from '../context/WorkOrderContext';
import { useAuth } from '../context/AuthContext';
import { useNotifications } from '../context/NotificationContext';
import { useAlert } from '../context/AlertContext';
import { db, storage } from '../lib/firebase';
import { collection, onSnapshot, query, where, getDocs, doc as fsDoc, getDoc } from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { compressImage } from '../utils/imageCompression';
import { markCaseDrafting, resolveCase } from '../utils/customerCase';
import { logService } from '../services/logService';
import { Project, WorkOrder, Category, WorkOrderType, MasterTask } from '../types';
import { deriveWoStatus } from '../utils/deriveWoStatus';
import { getSubmitBlockers, DECIDED_STATUSES } from '../utils/workOrderComplete';
import LoadingOverlay from './LoadingOverlay';
import CustomDateInput from './CustomDateInput';
import { useIsMobile } from '../hooks/useIsMobile';
import { gridCols } from './ui/responsiveGrid';
import { ModalCloseButton } from './ui/ModalCloseButton';

// Helper to get all categories for dropdown
// REGISTRY (superset) — every category name the system has EVER known, incl. legacy
// combined ones. Used ONLY by isCustomCategory so a legacy value on an old WO is never
// mistaken for a user-typed "custom" category. Order/positions here are irrelevant to
// display; the identity/ID mapping lives in WorkOrderContext.CATEGORIES_LIST.
const CATEGORIES_LIST = [
    'หมวดงานทั่วไป (General)',
    'งานโครงสร้าง',
    'งานปูนฉาบ/ผิวพื้นผนัง',        // legacy — merged into ฉาบ-สี-ฝ้า, kept for old WOs
    'งานกระเบื้อง/สุขภัณฑ์',        // legacy — split into กระเบื้อง + สุขภัณฑ์, kept for old WOs
    'งานไฟฟ้า',
    'งานระบบประปา/สุขาภิบาล',
    'งานสี/เคลือบผิว',              // legacy — merged into ฉาบ-สี-ฝ้า, kept for old WOs
    'งานฝ้าเพดาน',                  // legacy — merged into ฉาบ-สี-ฝ้า, kept for old WOs
    'งานบานประตู/หน้าต่าง',
    'งานอลูมิเนียม/มุ้งลวด',
    'งานเฟอร์นิเจอร์บิวท์อิน',
    'งานระบบปรับอากาศ (Air)',
    'งานระบบโทรศัพท์/อินเตอร์เน็ต',
    'งานระบบความปลอดภัย',
    'งานระบบแจ้งเหตุเพลิงใหม่',
    'งานพื้น/พื้นไม้ลามิเนต',
    'งานกระเบื้อง',                 // new (WorkOrderContext pos 17)
    'งานสุขภัณฑ์',                  // new (WorkOrderContext pos 18)
    'งานฉาบ-สี-ฝ้า (ตกแต่งผิว)',    // new (WorkOrderContext pos 19)
];

// DISPLAY list — the curated picklist a foreman actually sees for a NEW work order.
// Decoupled from the registry above: the merged/split taxonomy (2026-08-10). Legacy
// combined names are intentionally omitted here so new WOs can't pick them, but they
// still render for an OLD WO on edit via the legacy-fallback in the <select> below.
const CATEGORY_OPTIONS = [
    'หมวดงานทั่วไป (General)',
    'งานโครงสร้าง',
    'งานฉาบ-สี-ฝ้า (ตกแต่งผิว)',
    'งานกระเบื้อง',
    'งานสุขภัณฑ์',
    'งานไฟฟ้า',
    'งานระบบประปา/สุขาภิบาล',
    'งานบานประตู/หน้าต่าง',
    'งานอลูมิเนียม/มุ้งลวด',
    'งานเฟอร์นิเจอร์บิวท์อิน',
    'งานระบบปรับอากาศ (Air)',
    'งานระบบโทรศัพท์/อินเตอร์เน็ต',
    'งานระบบความปลอดภัย',
    'งานระบบแจ้งเหตุเพลิงใหม่',
    'งานพื้น/พื้นไม้ลามิเนต',
];

// Sentinel select value for "type your own category" — never a real category
// name, so it can't collide with anything a user types (feedback 2026-08-04).
const OTHER_CATEGORY_VALUE = '__OTHER__';

// Local calendar date as YYYY-MM-DD (LOCAL time, not UTC) — the planned date is picked
// and compared in the user's own timezone, so a past-date guard must use local "today".
const todayISO = () => new Date().toLocaleDateString('en-CA');
const isCustomCategory = (category: string) => !CATEGORIES_LIST.includes(category);

// Options to render for a given select: the curated list, plus the group's own
// current value when it's a known-but-hidden LEGACY name (so editing an old WO shows
// its category instead of silently snapping to the first option). Custom/free-text
// values are handled separately by the OTHER_CATEGORY_VALUE path.
const optionsForCategory = (current: string): string[] =>
    (!current || CATEGORY_OPTIONS.includes(current) || isCustomCategory(current))
        ? CATEGORY_OPTIONS
        : [current, ...CATEGORY_OPTIONS];

// DECIDED_STATUSES ("a task locked from foreman edits once past evaluation") lives in
// utils/workOrderComplete now (single source) and is imported above.
const isItemDecided = (item: any) => DECIDED_STATUSES.includes(item.status);

const checkGroupHasReadOnlyItems = (group: { items: any[] }) => {
    return group.items.some(isItemDecided);
};

// Cancelling a Rejected task must preserve history (audit trail + SLA reporting) instead of
// deleting it outright — see .sessions/ discussion on WOA reject flow (2026-07-15).
// Rejected+archived tasks are excluded from deriveWoStatus's rollup (see utils/deriveWoStatus.ts).
const archiveRejectedItem = (item: any) => {
    const { id: itemId, detail, position, amount, unit, images, ...rest } = item;
    return {
        ...rest,
        id: itemId,
        name: detail || item.name || 'No Detail',
        status: 'Rejected',
        taskArchived: true,
        position,
        amount,
        unit,
        images: Array.from(new Set(images || [])),
        description: detail,
    };
};

interface ForemanReportModalProps {
    isOpen: boolean;
    onClose: () => void;
    locationName?: string; // Pre-filled if coming from a unit
    initialWorkType?: WorkOrderType;
    editWorkOrder?: WorkOrder; // ✅ Add this to support editing drafts
    startInSubmitPreview?: boolean; // open straight on the submit preview (from the draft card's "ส่งงาน")
    onCreated?: (woId: string) => void; // fired after a NEW work order is saved (used by customer-case "ต่อยอด" to link back)
    // Customer-intake "ต่อยอด" (Phase C): the originating customer case. When present, the form
    // is seeded from it, a read-only reference panel is shown, and the WO is tagged with the case
    // id so Save Draft parks it in the "แบบร่างจากลูกค้า" zone and Submit flips the case to escalated.
    seedCase?: any;
}

const ForemanReportModal = ({ isOpen, onClose, locationName = '', initialWorkType = 'AfterSale', editWorkOrder, startInSubmitPreview = false, onCreated, seedCase }: ForemanReportModalProps) => {
    const { addWorkOrder, cancelRejectedTask } = useWorkOrders();
    const { user } = useAuth();
    const { sendNotification } = useNotifications();
    const showAlert = useAlert();
    const isMobile = useIsMobile();
    const [allProjects, setAllProjects] = useState<Project[]>([]);
    // When reopening a parked customer-seeded draft from Entry (editWorkOrder has the tag but no
    // case object is passed), fetch the originating case so the reference panel still shows while
    // the foreman completes it — the whole point of "ต่อยอด" (customer-intake comment #2).
    const [refCase, setRefCase] = useState<any | null>(null);
    useEffect(() => {
        const caseId = editWorkOrder?.sourceCustomerCaseId;
        if (!isOpen || seedCase || !caseId) { setRefCase(null); return; }
        let alive = true;
        getDoc(fsDoc(db, 'customerCases', caseId))
            .then((snap) => { if (alive) setRefCase(snap.exists() ? { id: snap.id, ...snap.data() } : null); })
            .catch((e) => console.error('Failed to load source customer case:', e));
        return () => { alive = false; };
    }, [isOpen, seedCase, editWorkOrder?.sourceCustomerCaseId]);
    // The case shown in the reference panel: the live seed (ต่อยอด now) or the fetched one (reopen).
    const panelCase = seedCase || refCase;

    // ✅ Real-time Sync Projects from Firestore
    useEffect(() => {
        if (!isOpen) return;
        const unsub = onSnapshot(collection(db, 'projects'), (snap) => {
            setAllProjects(snap.docs.map(d => ({ ...d.data(), id: d.id }) as Project));
        });
        return () => unsub();
    }, [isOpen]);

    // ✅ Filter projects based on user assignment
    const projects = user?.role === 'Admin' || user?.role === 'Manager' || user?.role === 'Approver'
        ? allProjects
        : allProjects.filter(p => user?.assignedProjects?.includes(p.code));

    // Form State
    const [formState, setFormState] = useState({
        projectId: '',
        reporterName: user?.name || '', // ✅ Pre-fill with user's name
        reporterPhone: '',
        reportDate: new Date().toISOString().split('T')[0], // Default Today
        appointmentDate: '', // Optional: planned/expected action date (future-work-plan)
        location: locationName,
        building: '',
        floor: '',
        room: '',
        description: '',
        type: initialWorkType,
        id: editWorkOrder?.id || `WO-${new Date().getFullYear()}-${Math.floor(Math.random() * 10000)}` // ✅ Stable ID for storage path
    });

    // ✅ Unsaved changes protection
    const isFormDirty = () => {
        // If not editing, check if any field is filled. If editing, we can also prompt as safety.
        const hasGeneralInfo = formState.projectId || formState.building || formState.floor || formState.room || formState.description || (formState.reporterPhone && formState.reporterPhone !== editWorkOrder?.reporterPhone);
        const hasDefects = groups.some(g => g.items.some(i => i.position || i.detail || i.images.length > 0));
        return !!(hasGeneralInfo || hasDefects);
    };

    // In-app discard confirm. NOT window.confirm — the Claude desktop app's browser pane blocks
    // native dialogs, so a window.confirm close button is dead there (the same bug the claim button
    // hit). A seeded "ต่อยอด" form is dirty from the moment it opens, so this close path fires every
    // time; an inline confirm keeps it closable in the pane and is clearer in prod too.
    const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
    const handleClose = () => {
        if (isFormDirty()) {
            setShowDiscardConfirm(true);
        } else {
            onClose();
        }
    };

    const [step, setStep] = useState<'form' | 'preview' | 'success'>('form'); // ✅ New multi-step state
    const [isPreviewDraft, setIsPreviewDraft] = useState(false); // ✅ Distinguish between Draft and Submit
    const [isUploading, setIsUploading] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false); // ✅ Fix: Lock button during submission

    // Refs to track initialization state across renders (avoid race condition with async subcollection loading)
    const prevIsOpenRef = useRef(false);
    const groupsLoadedRef = useRef<{ id: string; filled: boolean } | null>(null);
    const [showProjectError, setShowProjectError] = useState(false); // ✅ Track missing project error
    // Actually, I'll use a simpler approach with state to track which item is being uploaded
    const [uploadTarget, setUploadTarget] = useState<{ groupId: string, itemId: string } | null>(null);

    // Defect State Interfaces
    interface DefectItem extends Partial<MasterTask> {
        id: string;
        position: string;
        detail: string;
        amount: number;
        unit: string;
        images: string[];
    }

    interface DefectGroup {
        id: string;
        category: string;
        items: DefectItem[];
        defectCount?: number; // PreHandover only
    }

    // State: Groups of defects
    const [groups, setGroups] = useState<DefectGroup[]>([
        {
            id: crypto.randomUUID(),
            category: CATEGORY_OPTIONS[0],
            items: [{ id: crypto.randomUUID(), position: '', detail: '', amount: 1, unit: 'จุด', images: [], estimatedSla: '24h' }]
        }
    ]);

    // Rejected tasks the FM cancelled (taskArchived=true) — kept out of `groups` so they no longer
    // render in the form, but re-merged into their category's tasks on save so history is preserved.
    // Keyed by category id, since a category can be fully cancelled (all items archived) and disappear from `groups`.
    const [archivedTasks, setArchivedTasks] = useState<Record<string, { categoryName: string; tasks: any[] }>>({});

    // PreHandover: PDF documents + WO-level SLA
    const [phDocuments, setPhDocuments] = useState<{ name: string; url: string; size: number }[]>([]);
    const [phSla, setPhSla] = useState('14-30d');
    const [isUploadingDoc, setIsUploadingDoc] = useState(false);

    // Update type when prop changes or modal opens
    useEffect(() => {
        const justOpened = isOpen && !prevIsOpenRef.current;
        prevIsOpenRef.current = isOpen;

        if (!isOpen) {
            groupsLoadedRef.current = null;
            return;
        }

        // Reset step/preview only on first open — not on every subcollection update
        if (justOpened) {
            setStep('form');
            setIsPreviewDraft(false);
            setShowDiscardConfirm(false);
        }

        if (editWorkOrder) {
            // Always sync form fields (non-disruptive)
            setFormState({
                projectId: editWorkOrder.projectId,
                reporterName: editWorkOrder.reporterName,
                reporterPhone: editWorkOrder.reporterPhone,
                reportDate: editWorkOrder.reportDate || new Date().toISOString().split('T')[0],
                appointmentDate: editWorkOrder.appointmentDate || '',
                location: editWorkOrder.locationName,
                building: editWorkOrder.building || '',
                floor: editWorkOrder.floor || '',
                room: editWorkOrder.room || '',
                description: editWorkOrder.initialProblem || '',
                type: editWorkOrder.type,
                id: editWorkOrder.id
            });

            const cats = editWorkOrder.categories || [];
            const woid = editWorkOrder.id;
            const loaded = groupsLoadedRef.current;
            const isDifferentWO = !loaded || loaded.id !== woid;
            // subcollections just arrived: we loaded this WO before but got empty, now has data
            const wasEmptyNowFilled = loaded?.id === woid && !loaded.filled && cats.length > 0;

            if (isDifferentWO || wasEmptyNowFilled) {
                groupsLoadedRef.current = { id: woid, filled: cats.length > 0 };
                if (editWorkOrder.type === 'PreHandover') {
                    // PreHandover: load category + defectCount only
                    setPhDocuments(
                        (cats[0] as any)?.tasks?.[0]?.documents ||
                        (cats[0] as any)?.documents ||
                        (editWorkOrder as any).documents || []
                    );
                    setPhSla((editWorkOrder as any).phEstimatedSla || '14-30d');
                    const loadedGroups = cats.map(cat => ({
                        id: cat.id,
                        category: cat.name,
                        items: [],
                        defectCount: (cat as any).defectCount || 0
                    }));
                    setGroups(loadedGroups.length > 0
                        ? loadedGroups
                        : [{ id: crypto.randomUUID(), category: CATEGORY_OPTIONS[0], items: [], defectCount: 0 }]);
                } else {
                    // AfterSale: Map Categories → Groups with photo fallback chain
                    // Cancelled (taskArchived) tasks are hidden from the form — kept in archivedTasks instead.
                    setGroups(cats.map(cat => ({
                        id: cat.id,
                        category: cat.name,
                        items: (cat.tasks || []).filter(task => !task.taskArchived).map(task => ({
                            ...task,
                            id: task.id,
                            position: task.position || '',
                            detail: task.name,
                            amount: task.amount || 1,
                            unit: task.unit || 'จุด',
                            images: Array.from(new Set((
                                task.images && task.images.length > 0
                                    ? task.images
                                    : [
                                        task.beforePhotoUrl,
                                        task.latestPhotoUrl,
                                        task.afterPhotoUrl,
                                        ...(task.attachments?.map(a => a.url) || [])
                                    ]
                            ).filter(url => url && typeof url === 'string') as string[]))
                        }))
                    })));
                    const nextArchived: Record<string, { categoryName: string; tasks: any[] }> = {};
                    cats.forEach(cat => {
                        const archived = (cat.tasks || []).filter(task => task.taskArchived);
                        if (archived.length > 0) {
                            nextArchived[cat.id] = { categoryName: cat.name, tasks: archived };
                        }
                    });
                    setArchivedTasks(nextArchived);
                }
            }
            // else: same WO already loaded with data → don't overwrite user's in-progress edits
        } else if (justOpened) {
            // New WO — only reset on first open. When seeded from a customer case ("ต่อยอด"),
            // carry the customer's data in as the starting point instead of blank fields, so the
            // foreman continues from it rather than retyping. projectId is resolved separately
            // (needs allProjects loaded) in the effect below.
            setFormState(prev => ({
                ...prev,
                type: initialWorkType,
                description: seedCase?.details || '',
                reporterName: user?.name || '',
                reporterPhone: seedCase?.contactPhone || '',
                projectId: '',
                location: seedCase?.location || locationName,
                id: `WO-${new Date().getFullYear()}-${Math.floor(Math.random() * 10000)}`
            }));
            setPhDocuments([]);
            setPhSla('14-30d');
            setArchivedTasks({});
            if (initialWorkType === 'PreHandover') {
                setGroups([{ id: crypto.randomUUID(), category: CATEGORY_OPTIONS[0], items: [], defectCount: 0 }]);
            } else {
                // Seed the first defect item from the case: its name as the detail, the unit/
                // location as the position, and the customer's photos pre-attached. The foreman
                // edits/expands from here.
                setGroups([{
                    id: crypto.randomUUID(),
                    category: CATEGORY_OPTIONS[0],
                    items: [{
                        id: crypto.randomUUID(),
                        position: seedCase?.location || '',
                        detail: seedCase?.caseName || '',
                        amount: 1,
                        unit: 'จุด',
                        images: Array.isArray(seedCase?.photos) ? [...seedCase.photos] : [],
                        estimatedSla: '24h',
                    }],
                }]);
            }
        }
    }, [isOpen, initialWorkType, user?.name, editWorkOrder, seedCase?.id]);

    // Seed the project select from the case's projectCode once allProjects has loaded. Separate
    // from the reset effect above because allProjects arrives asynchronously after the modal opens.
    useEffect(() => {
        if (!isOpen || !seedCase || editWorkOrder) return;
        if (formState.projectId) return; // already chosen — don't override the foreman
        const match = allProjects.find(p => p.code === seedCase.projectCode || (p as any).projectCode === seedCase.projectCode || p.id === seedCase.projectCode);
        if (match) setFormState(prev => ({ ...prev, projectId: match.id }));
    }, [isOpen, seedCase?.id, allProjects, editWorkOrder]);

    // "ส่งงาน" from the draft card: open straight on the submit preview (skip the edit form).
    // Declared AFTER the load effect above (which resets step to 'form') so it runs last and wins.
    useEffect(() => {
        if (isOpen && startInSubmitPreview && editWorkOrder) {
            setIsPreviewDraft(false);
            setStep('preview');
        }
    }, [isOpen, startInSubmitPreview, editWorkOrder?.id]);

    // Handlers
    const addGroup = () => {
        const isPreHandover = formState.type === 'PreHandover';
        setGroups([...groups, {
            id: crypto.randomUUID(),
            category: CATEGORY_OPTIONS[0],
            items: isPreHandover ? [] : [{ id: crypto.randomUUID(), position: '', detail: '', amount: 1, unit: 'จุด', images: [], estimatedSla: '24h' }],
            defectCount: isPreHandover ? 0 : undefined
        }]);
    };

    const updateGroupDefectCount = (groupId: string, count: number) => {
        setGroups(groups.map(g => g.id === groupId ? { ...g, defectCount: count } : g));
    };

    const removeGroup = async (groupId: string) => {
        if (groups.length <= 1) return;
        const group = groups.find(g => g.id === groupId);
        const rejectedItems = group?.items.filter(i => i.status === 'Rejected') || [];
        if (rejectedItems.length > 0 && editWorkOrder) {
            // Cancelling a Rejected task persists immediately — no separate Submit step needed.
            setIsSubmitting(true);
            try {
                for (const item of rejectedItems) {
                    await cancelRejectedTask(editWorkOrder.id, groupId, item.id);
                }
            } catch (err) {
                console.error('Failed to cancel rejected task(s):', err);
                await showAlert('ยกเลิกงานไม่สำเร็จ กรุณาลองใหม่อีกครั้ง\n(' + (err instanceof Error ? err.message : String(err)) + ')');
                setIsSubmitting(false);
                return;
            }
            setIsSubmitting(false);
            setArchivedTasks(prev => {
                const bucket = prev[groupId] || { categoryName: group!.category, tasks: [] };
                return { ...prev, [groupId]: { categoryName: bucket.categoryName, tasks: [...bucket.tasks, ...rejectedItems.map(archiveRejectedItem)] } };
            });
        }
        setGroups(groups.filter(g => g.id !== groupId));
    };

    const updateGroupCategory = (groupId: string, newCategory: string) => {
        setGroups(groups.map(g => g.id === groupId ? { ...g, category: newCategory } : g));
    };

    const addItemToGroup = (groupId: string) => {
        setGroups(groups.map(g => {
            if (g.id === groupId) {
                return {
                    ...g,
                    items: [...g.items, { id: crypto.randomUUID(), position: '', detail: '', amount: 1, unit: 'จุด', images: [], estimatedSla: '24h' }]
                };
            }
            return g;
        }));
    };

    const removeItemFromGroup = async (groupId: string, itemId: string) => {
        const group = groups.find(g => g.id === groupId);
        const item = group?.items.find(i => i.id === itemId);
        if (item && item.status === 'Rejected' && editWorkOrder) {
            // Cancelling a Rejected task persists immediately — no separate Submit step needed.
            setIsSubmitting(true);
            try {
                await cancelRejectedTask(editWorkOrder.id, groupId, itemId);
            } catch (err) {
                console.error('Failed to cancel rejected task:', err);
                await showAlert('ยกเลิกงานไม่สำเร็จ กรุณาลองใหม่อีกครั้ง\n(' + (err instanceof Error ? err.message : String(err)) + ')');
                setIsSubmitting(false);
                return;
            }
            setIsSubmitting(false);
            setArchivedTasks(prev => {
                const bucket = prev[groupId] || { categoryName: group!.category, tasks: [] };
                return { ...prev, [groupId]: { categoryName: bucket.categoryName, tasks: [...bucket.tasks, archiveRejectedItem(item)] } };
            });
        }
        setGroups(groups.map(g => {
            if (g.id === groupId) {
                return {
                    ...g,
                    items: g.items.filter(i => i.id !== itemId)
                };
            }
            return g;
        }));
    };

    const updateItem = (groupId: string, itemId: string, field: keyof DefectItem, value: any) => {
        setGroups(groups.map(g => {
            if (g.id === groupId) {
                return {
                    ...g,
                    items: g.items.map(i => i.id === itemId ? { ...i, [field]: value } : i)
                };
            }
            return g;
        }));
    };

    // Real Image Upload with Compression
    const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = e.target.files;
        if (!files || files.length === 0 || !uploadTarget) return;

        setIsUploading(true);
        try {
            const { groupId, itemId } = uploadTarget;
            const uploadedURLs: string[] = [];

            // อัปโหลดทีละรูป (บีบอัดก่อน) แล้วเก็บ URL ไว้ append รวดเดียว
            for (const file of Array.from(files)) {
                const fileExt = file.name.split('.').pop();
                const fileName = `defect_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${fileExt}`;
                const storagePath = `work_orders/${formState.id}/defects/${fileName}`;
                const storageRef = ref(storage, storagePath);

                // 1. บีบอัดรูปภาพก่อนอัปโหลด (ประหยัดพื้นที่และ Egress)
                const compressedFile = await compressImage(file, 1280, 0.7);

                // 2. ตั้งค่า Cache Control
                const metadata = {
                    cacheControl: 'public, max-age=31536000',
                    contentType: compressedFile.type || 'image/jpeg',
                };

                const snapshot = await uploadBytes(storageRef, compressedFile, metadata);
                uploadedURLs.push(await getDownloadURL(snapshot.ref));
            }

            if (uploadedURLs.length > 0) {
                setGroups(prev => prev.map(g => {
                    if (g.id === groupId) {
                        return {
                            ...g,
                            items: g.items.map(i => {
                                if (i.id === itemId) {
                                    return { ...i, images: [...i.images, ...uploadedURLs] };
                                }
                                return i;
                            })
                        };
                    }
                    return g;
                }));
            }
        } catch (error) {
            console.error('Upload failed:', error);
            await showAlert('อัปโหลดรูปภาพไม่สำเร็จ');
        } finally {
            setIsUploading(false);
            setUploadTarget(null);
            if (e.target) e.target.value = ''; // Reset input
        }
    };

    const triggerUpload = (groupId: string, itemId: string) => {
        setUploadTarget({ groupId, itemId });
        document.getElementById('hidden-file-input')?.click();
    };

    // PDF document upload (PreHandover)
    const handlePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = e.target.files;
        if (!files || files.length === 0) return;
        setIsUploadingDoc(true);
        try {
            for (const file of Array.from(files)) {
                const fileName = `doc_${Date.now()}_${file.name}`;
                const storagePath = `work_orders/${formState.id}/documents/${fileName}`;
                const storageRef = ref(storage, storagePath);
                const metadata = { cacheControl: 'public, max-age=31536000', contentType: file.type || 'application/pdf' };
                const snapshot = await uploadBytes(storageRef, file, metadata);
                const downloadURL = await getDownloadURL(snapshot.ref);
                setPhDocuments(prev => [...prev, { name: file.name, url: downloadURL, size: file.size }]);
            }
        } catch (error) {
            console.error('PDF upload failed:', error);
            await showAlert('อัปโหลดเอกสารไม่สำเร็จ');
        } finally {
            setIsUploadingDoc(false);
            if (e.target) e.target.value = '';
        }
    };

    const removeDocument = (idx: number) => {
        setPhDocuments(prev => prev.filter((_, i) => i !== idx));
    };

    const removeImage = (groupId: string, itemId: string, imgIndex: number) => {
        setGroups(groups.map(g => {
            if (g.id === groupId) {
                return {
                    ...g,
                    items: g.items.map(i => {
                        if (i.id === itemId) {
                            return { ...i, images: i.images.filter((_, idx) => idx !== imgIndex) };
                        }
                        return i;
                    })
                };
            }
            return g;
        }));
    };

    // Future-work-plan rule (2026-10-19, user-confirmed): the planned date is OPTIONAL,
    // but once it is set the draft becomes a real "plan", so every work-category group
    // must name a concrete category — the unspecified default "General" (CATEGORY_OPTIONS[0])
    // is not allowed. Single source for all three call sites (Save Draft, Submit, Confirm).
    // Returns the Thai error to show, or null when satisfied / no planned date.
    const plannedDateError = (): string | null => {
        if (!formState.appointmentDate) return null; // optional — no planned date, no rule
        // A plan is future work: the planned date must not be in the past.
        if (formState.appointmentDate < todayISO())
            return 'วันที่คาดว่าจะดำเนินการต้องไม่เป็นวันย้อนหลัง (เลือกวันนี้หรือหลังจากนี้)';
        // A dated plan must name a concrete category — the "General" default is not enough.
        if (groups.some(g => g.category === CATEGORY_OPTIONS[0]))
            return 'เมื่อระบุ "วันที่คาดว่าจะดำเนินการ" แล้ว กรุณาเลือกหมวดงานจริง (ไม่ใช่ "หมวดงานทั่วไป (General)") เพื่อให้แผนงานชัดเจน';
        return null;
    };

    const handleSave = async (isDraft: boolean = false) => {
        if (isSubmitting) return; // ✅ Prevent multiple clicks
        setIsSubmitting(true);

        setShowProjectError(false);

        // Customer-intake link: a WO seeded from a case (now) OR an existing seeded draft being
        // edited/submitted (editWorkOrder tag). Drives the case status sync after the save.
        const sourceCaseId: string | undefined = editWorkOrder?.sourceCustomerCaseId || seedCase?.id;

        // Future-work-plan rule: backstop for the Confirm button. The Save Draft / Submit
        // buttons check the same rule up front (single source: plannedDateError) so it
        // blocks before the preview ever opens.
        const planCatErr = plannedDateError();
        if (planCatErr) {
            await showAlert(planCatErr);
            setIsSubmitting(false);
            return;
        }

        // Determine dynamic WO ID
        let finalId = formState.id;
        const isNewOrTempId = !editWorkOrder || (!formState.id.includes('-WOA-') && !formState.id.includes('-WOP-'));

        if (isNewOrTempId) {
            try {
                const selectedProject = allProjects.find(p => p.id === formState.projectId);
                const projectCode = selectedProject?.projectCode || selectedProject?.id || 'WO';
                const currentYear = new Date().getFullYear();
                
                // Determine Job Code: WOA for AfterSale (General Repair), WOP for PreHandover (Room Inspection)
                const jobCode = formState.type === 'AfterSale' ? 'WOA' : 'WOP';

                // Fetch existing work orders for this project
                const q = query(collection(db, 'workOrders'), where('projectId', '==', formState.projectId));
                const querySnapshot = await getDocs(q);

                let maxSequence = 0;
                querySnapshot.docs.forEach(docSnap => {
                    const id = docSnap.id;
                    const parts = id.split('-');
                    if (parts.length === 4 && parts[2] === jobCode) {
                        const year = parseInt(parts[1], 10);
                        if (year === currentYear) {
                            const seq = parseInt(parts[3], 10);
                            if (!isNaN(seq) && seq > maxSequence) {
                                maxSequence = seq;
                            }
                        }
                    }
                });

                const nextSeq = maxSequence + 1;
                const paddedSeq = String(nextSeq).padStart(4, '0');
                finalId = `${projectCode}-${currentYear}-${jobCode}-${paddedSeq}`;
                
                // Keep formState in sync
                setFormState(prev => ({ ...prev, id: finalId }));
            } catch (err) {
                console.error("Failed to generate dynamic WO ID:", err);
                const currentYear = new Date().getFullYear();
                const selectedProject = allProjects.find(p => p.id === formState.projectId);
                const projectCode = selectedProject?.projectCode || selectedProject?.id || 'WO';
                const jobCode = formState.type === 'AfterSale' ? 'WOA' : 'WOP';
                finalId = `${projectCode}-${currentYear}-${jobCode}-${Date.now().toString().slice(-4)}`;
            }
        }

        // Completeness check before a real (non-draft) submit. The RULE lives once in
        // utils/workOrderComplete.getSubmitBlockers — the foreman draft card uses the
        // SAME rule to decide whether to show the "ส่งงาน" button (single source, no drift).
        // General info is required for both types; PreHandover adds docs + category-name
        // checks; AfterSale adds per-item position/detail/amount>0/photo checks.
        if (!isDraft) {
            const blockers = getSubmitBlockers({
                type: formState.type,
                building: formState.building,
                floor: formState.floor,
                room: formState.room,
                reporterName: formState.reporterName,
                reporterPhone: formState.reporterPhone,
                description: formState.description,
                documentsCount: phDocuments.length,
                categories: groups.map(group => ({
                    name: group.category,
                    // Modal form items already merged their photo chain into item.images on load.
                    items: (group.items || []).map((item: any) => ({
                        position: item.position,
                        detail: item.detail,
                        amount: item.amount,
                        hasImage: !!(item.images && item.images.length > 0),
                        decided: isItemDecided(item),
                    })),
                })),
            });
            if (blockers.length > 0) {
                await showAlert(`กรุณากรอกข้อมูลให้ครบก่อนส่ง:\n- ${blockers.join('\n- ')}`);
                setIsSubmitting(false);
                return;
            }
        }

        // Determine submittedAt logic
        let finalSubmittedAt = editWorkOrder?.submittedAt || null;
        if (!isDraft) {
            if (!editWorkOrder || editWorkOrder.status === 'Rejected' || editWorkOrder.status === 'Draft') {
                // New WO, Re-submitting a Rejected WO, or Submitting a Draft for the first time -> Update queue time
                finalSubmittedAt = new Date().toISOString();
            }
            // else: if status is 'Evaluating', finalSubmittedAt stays as is (preserved place in queue)
        }

        // Construct WorkOrder
        const newWorkOrder: WorkOrder = {
            id: finalId,
            projectId: formState.projectId,
            reporterName: formState.reporterName,
            reporterId: editWorkOrder?.reporterId || user?.id || 'unknown',
            woOwnerId: editWorkOrder?.woOwnerId || user?.employeeId || user?.id || 'unknown',
            reporterPhone: formState.reporterPhone,
            reportDate: formState.reportDate,
            appointmentDate: formState.appointmentDate, // '' when blank — Firestore rejects undefined; '' is a valid optional string
            locationName: `${formState.building} ${formState.floor} ${formState.room}`.trim() || formState.location,
            type: formState.type,
            status: isDraft ? 'Draft' : 'Evaluating',
            createdAt: editWorkOrder?.createdAt || new Date().toISOString(),
            submittedAt: finalSubmittedAt,
            categories: [], // Populated below
            building: formState.building,
            floor: formState.floor,
            room: formState.room,
            initialProblem: formState.description
        };

        // Convert Groups to Categories
        let categories: Category[];
        if (formState.type === 'PreHandover') {
            // PreHandover: category + defectCount only, no individual tasks
            categories = groups.map(group => ({
                id: group.id.startsWith('CAT-') ? group.id : `CAT-${Math.floor(Math.random() * 10000)}`,
                name: group.category,
                defectCount: group.defectCount || 0,
                tasks: []
            }));
            if (categories.length > 0) {
                (categories[0] as any).documents = phDocuments;
            }
            (newWorkOrder as any).phEstimatedSla = phSla;
        } else {
            categories = groups.map(group => ({
                id: group.id.startsWith('CAT-') ? group.id : `CAT-${Math.floor(Math.random() * 10000)}`,
                name: group.category,
                tasks: group.items.map(item => {
                    const { id: itemId, detail, position, amount, unit, images, ...rest } = item;
                    const isItemReadOnly = isItemDecided(item);

                    const finalStatus = isItemReadOnly ? (item.status || 'Evaluating') : (isDraft ? (item.status || 'Draft') : 'Evaluating');
                    const finalRootCause = isItemReadOnly ? (item.rootCause || '') : (isDraft ? (item.rootCause || '') : '');

                    return {
                        ...rest,
                        id: itemId.startsWith('TASK-') || itemId.startsWith('MT-') ? itemId : `TASK-${new Date().getTime()}-${Math.floor(Math.random() * 1000)}`,
                        name: detail || 'No Detail',
                        status: finalStatus,
                        system: 'AfterSale',
                        rootCause: finalRootCause,
                        position: position,
                        amount: amount,
                        unit: unit,
                        estimatedSla: (item as any).estimatedSla,
                        images: Array.from(new Set(images)),
                        beforePhotoUrl: images.length > 0 ? images[0] : (item.beforePhotoUrl || null),
                        latestPhotoUrl: images.length > 0 ? images[0] : (item.latestPhotoUrl || null),
                        dailyProgress: item.dailyProgress || 0,
                        description: detail,
                        history: item.history || []
                    } as any;
                })
            }));
            // For non-draft submissions only: remove categories with no items —
            // draft saves keep empty category headers so reopening a draft still shows them (fix(draft) 2181ea2).
            if (!isDraft) categories = categories.filter(c => c.tasks.length > 0);

            // Re-merge cancelled (taskArchived) tasks the FM removed from the live form —
            // preserves their Rejected history/audit trail instead of deleting them (see archiveRejectedItem).
            Object.entries(archivedTasks).forEach(([catId, bucket]) => {
                if (!bucket.tasks || bucket.tasks.length === 0) return;
                const existingCat = categories.find(c => c.id === catId);
                if (existingCat) {
                    existingCat.tasks = [...existingCat.tasks, ...bucket.tasks];
                } else {
                    categories.push({ id: catId, name: bucket.categoryName, tasks: bucket.tasks } as Category);
                }
            });

            // Status is derived from the final task set, not hardcoded — e.g. cancelling the only
            // Rejected task while a sibling is already Assigned must NOT bounce the WO back to
            // 'Evaluating' (nothing is actually pending admin review in that case).
            if (!isDraft) {
                newWorkOrder.status = deriveWoStatus(categories.flatMap(c => c.tasks) as MasterTask[]);
            }

            // AfterSale (WOA): persist optional attached documents in the same layer as WOP.
            if (categories.length > 0) {
                (categories[0] as any).documents = phDocuments;
            }
        }

        newWorkOrder.categories = categories;

        // Tag the WO with its originating customer case (Phase C). Only set when present —
        // Firestore rejects `undefined`, and setDoc spreads the whole WO object.
        if (sourceCaseId) (newWorkOrder as any).sourceCustomerCaseId = sourceCaseId;

        // ✅ IMPORTANT: Await the creation to ensure data is saved before notifying
        try {
            await addWorkOrder(newWorkOrder);
        } catch (saveError) {
            console.error('Failed to save work order:', saveError);
            await showAlert('บันทึกไม่สำเร็จ กรุณาลองใหม่อีกครั้ง\n(' + (saveError instanceof Error ? saveError.message : String(saveError)) + ')');
            setIsSubmitting(false);
            return;
        }

        // For a brand-new WO (not an edit), report the id to the opener (legacy hook).
        if (!editWorkOrder) {
            try { onCreated?.(newWorkOrder.id); } catch (e) { console.error('onCreated callback failed:', e); }
        }

        // Customer-intake "ต่อยอด" status sync (Phase C). The case flips through two stages so
        // the customer is never told "เปิดใบงานแล้ว" prematurely:
        //   • Save Draft → 'drafting' (the seeded WO is parked, team is preparing it)
        //   • Submit     → 'escalated' (the WO is actually sent for approval)
        // Runs for edits too, because the submit usually happens later from the draft zone where
        // editWorkOrder is set. Best-effort: a failed case update must not fail the WO save.
        if (sourceCaseId) {
            try {
                if (isDraft) {
                    await markCaseDrafting({ caseId: sourceCaseId, woId: newWorkOrder.id, foremanId: user?.id, foremanName: user?.name });
                } else {
                    await resolveCase({
                        caseId: sourceCaseId,
                        status: 'escalated',
                        customerMessage: 'ทีมช่างได้เปิดใบงานเพื่อดำเนินการให้แล้วครับ สามารถติดตามความคืบหน้าได้จากเคสนี้ครับ',
                        foremanId: user?.id,
                        foremanName: user?.name,
                        extra: { linkedWorkOrderId: newWorkOrder.id },
                    });
                }
            } catch (e) {
                console.error('Customer-case status sync failed:', e);
            }
        }

        if (isDraft) {
            onClose();
        } else if (newWorkOrder.status !== 'Evaluating') {
            // Nothing actually needs admin review (e.g. FM only cancelled a Rejected task while
            // other tasks stayed Assigned/etc.) — skip the "รอประเมิน" notification entirely.
            setStep('success');
        } else {
            // ✅ Send Notification to all Admins/Managers
            try {
                // ✅ Recipient Logic: Using Role-Based notifications (Admin roles)
                const isUpdate = !!editWorkOrder;

                await sendNotification({
                    recipientRole: 'Admin', // General role target
                    senderId: user?.id || 'unknown',
                    senderName: user?.name || 'Foreman',
                    title: isUpdate ? 'อัปเดต: ใบงานรอประเมิน' : 'มีใบงานใหม่รอประเมิน',
                    message: isUpdate
                        ? `ใบงาน ${newWorkOrder.id} (${newWorkOrder.locationName}) มีการอัปเดตข้อมูลจาก ${user?.name}`
                        : `ใบงาน ${newWorkOrder.id} (${newWorkOrder.locationName}) ถูกส่งมาจาก ${user?.name}`,
                    type: 'info',
                    targetPath: `/evaluation?id=${newWorkOrder.id}`
                });

                // ✅ Debug Log
                await logService.trackAction({
                    userId: user?.id || 'unknown',
                    userName: user?.name || 'Foreman',
                    role: user?.role || 'Foreman',
                    action: 'UPDATE',
                    module: 'WORK_ORDERS',
                    details: `[NOTIFICATION] ส่งแจ้งเตือนแบบ Role-Based (Admin) สำเร็จ`,
                    targetId: newWorkOrder.id
                });

            } catch (err) {
                console.error("Failed to send notification:", err);
                // Also log the error to Activity Logs
                await logService.trackAction({
                    userId: user?.id || 'unknown',
                    userName: user?.name || 'Foreman',
                    role: user?.role || 'Foreman',
                    action: 'UPDATE',
                    module: 'WORK_ORDERS',
                    details: `[ERROR] แจ้งเตือนล้มเหลว: ${err instanceof Error ? err.message : String(err)}`,
                    targetId: newWorkOrder.id
                });
            }
            setStep('success'); // ✅ Step 3
        }
        setIsSubmitting(false);
    };

    const isAfterSale = formState.type === 'AfterSale';

    // Cancelling a Rejected task now persists immediately (see removeItemFromGroup/removeGroup) —
    // once every remaining task is decided/locked, there's nothing left to Submit/Save Draft.
    const hasEditableTask = !isAfterSale || groups.some(g => g.items.some(item => !isItemDecided(item)));

    if (!isOpen) return null;

    return (
        <div
            style={{
                position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
                background: 'rgba(0,0,0,0.5)', // Lighter overlay
                display: 'flex', justifyContent: 'center', alignItems: 'center',
                zIndex: 1000,
                backdropFilter: 'blur(4px)',
                padding: '20px',
                boxSizing: 'border-box'
            }}
        >
            <LoadingOverlay isVisible={isSubmitting} />

            {/* In-app discard confirm (replaces the pane-blocked window.confirm) */}
            {showDiscardConfirm && (
                <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.5)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1300, padding: '20px' }}>
                    <div style={{ background: '#fff', borderRadius: '18px', width: '380px', maxWidth: '100%', padding: '24px', boxShadow: '0 20px 50px rgba(0,0,0,0.25)', textAlign: 'center' }}>
                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#0f172a', marginBottom: '8px' }}>ทิ้งข้อมูลที่กรอกค้างไว้?</div>
                        <div style={{ color: '#64748b', fontSize: '0.9rem', lineHeight: 1.5, marginBottom: '20px' }}>หากปิดหน้าต่างนี้ ข้อมูลที่ยังไม่ได้บันทึกจะหายทั้งหมด</div>
                        <div style={{ display: 'flex', gap: '10px' }}>
                            <button type="button" onClick={() => setShowDiscardConfirm(false)} style={{ flex: 1, background: '#fff', color: '#334155', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '11px', fontWeight: 700, cursor: 'pointer' }}>กรอกต่อ</button>
                            <button type="button" onClick={() => { setShowDiscardConfirm(false); onClose(); }} style={{ flex: 1, background: '#ef4444', color: '#fff', border: 'none', borderRadius: '12px', padding: '11px', fontWeight: 800, cursor: 'pointer' }}>ปิดหน้าต่าง</button>
                        </div>
                    </div>
                </div>
            )}
            <div
                onClick={(e) => e.stopPropagation()}
                style={{
                    background: '#ffffff', // Clean White Background
                    width: '100%',
                    maxWidth: '1000px',
                    maxHeight: '90vh',
                    borderRadius: '16px',
                    display: 'flex',
                    flexDirection: 'column',
                    boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
                    border: '1px solid #e5e7eb',
                    overflow: 'hidden',
                    fontFamily: "'Inter', 'Sarabun', sans-serif",
                    color: '#111827' // Zinc 900
                }}
            >
                {step === 'success' ? (
                    <div style={{ padding: '60px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '24px' }}>
                        <div style={{ width: '80px', height: '80px', borderRadius: '50%', background: '#f0fdf4', color: '#10b981', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <ClipboardCheck size={48} />
                        </div>
                        <div>
                            <h2 style={{ fontSize: '1.5rem', fontWeight: 800, color: '#0f172a', marginBottom: '8px' }}>ส่งข้อมูลเรียบร้อยแล้ว!</h2>
                            <p style={{ color: '#64748b', fontSize: '1rem', lineHeight: 1.5 }}>รายการของคุณถูกส่งไปยังระบบเพื่อรอการตรวจสอบประเมินแล้ว<br />คุณสามารถติดตามสถานะได้ที่เมนู "ติดตามผลงาน"</p>
                        </div>
                        <button
                            onClick={onClose}
                            style={{ padding: '12px 32px', background: '#4f46e5', color: '#fff', border: 'none', borderRadius: '12px', fontWeight: 700, cursor: 'pointer', boxShadow: '0 10px 15px -3px rgba(79, 70, 229, 0.2)' }}
                        >
                            ตกลง
                        </button>
                    </div>
                ) : step === 'preview' ? (
                    <>
                        {/* Summary/Preview Step */}
                        <div style={{ padding: '1.5rem 2.5rem', borderBottom: '1px solid #f1f5f9', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#f8fafc' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                                <div style={{ background: '#4f46e5', padding: '10px', borderRadius: '12px', color: '#fff' }}>
                                    <ClipboardCheck size={24} />
                                </div>
                                <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800, color: '#0f172a' }}>{isPreviewDraft ? 'ตรวจสอบข้อมูลแบบร่าง (Draft Summary)' : 'ตรวจสอบความถูกต้อง (Summary)'}</h2>
                            </div>
                        </div>

                        <div style={{ flex: 1, overflowY: 'auto', padding: '32px', background: '#ffffff' }}>
                            <div style={{ background: '#f8fafc', padding: '24px', borderRadius: '16px', border: '1px solid #e2e8f0', marginBottom: '24px' }}>
                                <h3 style={{ margin: '0 0 16px 0', fontSize: '1rem', fontWeight: 700, color: '#1e293b', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <div style={{ width: '4px', height: '16px', background: '#4f46e5', borderRadius: '4px' }}></div> รายละเอียดโครงการ
                                </h3>
                                <div style={{ display: 'grid', gridTemplateColumns: gridCols(isMobile, '1fr 1fr'), gap: '16px' }}>
                                    <div>
                                        <div style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: '4px' }}>โครงการ</div>
                                        <div style={{ fontWeight: 700, color: '#0f172a' }}>{projects.find(p => p.id === formState.projectId)?.name || '-'}</div>
                                    </div>
                                    <div>
                                        <div style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: '4px' }}>วันที่</div>
                                        <div style={{ fontWeight: 700, color: '#0f172a' }}>{new Date(formState.reportDate).toLocaleDateString('th-TH')}</div>
                                    </div>
                                    <div>
                                        <div style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: '4px' }}>สถานที่</div>
                                        <div style={{ fontWeight: 700, color: '#0f172a' }}>
                                            {formState.building && `อาคาร ${formState.building} `}
                                            {formState.floor && `ชั้น ${formState.floor} `}
                                            {formState.room && `ห้อง ${formState.room}`}
                                            {!formState.building && !formState.floor && !formState.room && formState.location}
                                        </div>
                                    </div>
                                    <div>
                                        <div style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: '4px' }}>ผู้แจ้ง</div>
                                        <div style={{ fontWeight: 700, color: '#0f172a' }}>{formState.reporterName} {formState.reporterPhone && `(${formState.reporterPhone})`}</div>
                                    </div>
                                </div>
                            </div>

                            {isAfterSale ? (
                                <>
                                <h3 style={{ margin: '0 0 16px 0', fontSize: '1rem', fontWeight: 700, color: '#1e293b', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <div style={{ width: '4px', height: '16px', background: '#f59e0b', borderRadius: '4px' }}></div> รายการงาน ({groups.reduce((acc, g) => acc + g.items.length, 0)} รายการ)
                                </h3>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                                    {groups.map(group => (
                                        <div key={group.id} style={{ border: '1px solid #f1f5f9', borderRadius: '12px', overflow: 'hidden' }}>
                                            <div style={{ background: '#f1f5f9', padding: '10px 20px', fontSize: '0.85rem', fontWeight: 700, color: '#475569' }}>
                                                {group.category}
                                            </div>
                                            <div style={{ padding: '0 20px' }}>
                                                {group.items.map((item, idx) => (
                                                    <div key={item.id} style={{ padding: '16px 0', borderBottom: idx === group.items.length - 1 ? 'none' : '1px dashed #e2e8f0', display: 'flex', gap: '20px' }}>
                                                        <div style={{ flex: 1 }}>
                                                            <div style={{ fontWeight: 700, color: '#1e293b', marginBottom: '4px' }}>{item.detail || 'ไม่ได้ระบุรายละเอียด'}</div>
                                                            <div style={{ fontSize: '0.8rem', color: '#64748b' }}>ตำแหน่ง: {item.position || '-'} | จำนวน: {item.amount} {item.unit}</div>
                                                        </div>
                                                        {item.images.length > 0 && (
                                                            <div style={{ display: 'flex', gap: '4px' }}>
                                                                {item.images.slice(0, 3).map((img, i) => (
                                                                    <img key={i} src={img} style={{ width: '48px', height: '48px', borderRadius: '6px', objectFit: 'cover' }} />
                                                                ))}
                                                                {item.images.length > 3 && (
                                                                    <div style={{ width: '48px', height: '48px', borderRadius: '6px', background: '#f1f5f9', display: 'flex', justifyContent: 'center', alignItems: 'center', fontSize: '0.7rem', color: '#64748b', fontWeight: 700 }}>+{item.images.length - 3}</div>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                                </>
                            ) : (
                                <>
                                <h3 style={{ margin: '0 0 16px 0', fontSize: '1rem', fontWeight: 700, color: '#1e293b', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <div style={{ width: '4px', height: '16px', background: '#10b981', borderRadius: '4px' }}></div>
                                    หมวดงาน ({groups.length} หมวด · รวม {groups.reduce((s, g) => s + (g.defectCount || 0), 0)} จุด) · SLA: {phSla}
                                </h3>
                                {phDocuments.length > 0 && (
                                    <div style={{ marginBottom: '16px', background: '#f0fdf4', borderRadius: '10px', padding: '12px 16px', border: '1px solid #bbf7d0' }}>
                                        <div style={{ fontSize: '0.8rem', color: '#065f46', fontWeight: 600, marginBottom: '8px' }}>เอกสารแนบ ({phDocuments.length} ไฟล์)</div>
                                        {phDocuments.map((doc, i) => (
                                            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.85rem', color: '#047857' }}>
                                                <FileText size={14} /> {doc.name}
                                            </div>
                                        ))}
                                    </div>
                                )}
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                    {groups.map(group => (
                                        <div key={group.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', background: '#f9fafb', borderRadius: '10px', border: '1px solid #e5e7eb' }}>
                                            <span style={{ fontWeight: 600, color: '#1e293b', fontSize: '0.9rem' }}>{group.category}</span>
                                            <span style={{ background: '#dcfce7', color: '#166534', borderRadius: '20px', padding: '4px 12px', fontSize: '0.85rem', fontWeight: 700 }}>{group.defectCount || 0} จุด</span>
                                        </div>
                                    ))}
                                </div>
                                </>
                            )}
                        </div>

                        <div style={{ padding: isMobile ? '16px' : '24px 32px', borderTop: '1px solid #e5e7eb', background: '#f9fafb', display: 'flex', flexDirection: isMobile ? 'column' : 'row', alignItems: 'stretch', justifyContent: isMobile ? 'flex-start' : 'flex-end', gap: isMobile ? '10px' : '16px' }}>
                            <button
                                onClick={() => setStep('form')}
                                style={{ padding: '10px 24px', background: '#ffffff', border: '1px solid #d1d5db', color: '#374151', borderRadius: '8px', cursor: 'pointer', fontWeight: 600, whiteSpace: 'nowrap' }}
                            >
                                ย้อนกลับ (Edit)
                            </button>
                            <button
                                onClick={() => handleSave(isPreviewDraft)}
                                disabled={isSubmitting}
                                style={{
                                    padding: '10px 32px',
                                    background: isSubmitting ? '#94a3b8' : '#4f46e5',
                                    color: '#fff',
                                    border: 'none',
                                    borderRadius: '8px',
                                    fontWeight: 700,
                                    cursor: isSubmitting ? 'not-allowed' : 'pointer',
                                    boxShadow: '0 4px 6px -1px rgba(79, 70, 229, 0.2)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: '8px',
                                    whiteSpace: 'nowrap'
                                }}
                            >
                                {isSubmitting && <Loader2 className="animate-spin" size={20} />}
                                {isPreviewDraft ? 'ยืนยันบันทึกแบบร่าง (Confirm Draft)' : 'ยืนยันส่งข้อมูล (Confirm)'}
                            </button>
                        </div>
                    </>
                ) : (
                    <>
                        {/* Header */}
                        <div style={{ padding: '1.5rem 2.5rem', borderBottom: '1px solid #f1f5f9', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#ffffff' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
                                <div style={{
                                    background: isAfterSale ? 'linear-gradient(135deg, #6366f1 0%, #4f46e5 100%)' : 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                                    padding: '10px',
                                    borderRadius: '12px',
                                    color: '#ffffff',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    boxShadow: isAfterSale ? '0 4px 12px rgba(99, 102, 241, 0.2)' : '0 4px 12px rgba(16, 185, 129, 0.2)'
                                }}>
                                    {isAfterSale ? <Wrench size={24} /> : <ClipboardCheck size={24} />}
                                </div>
                                <div>
                                    <p style={{ margin: '2px 0 0 0', fontSize: '0.85rem', color: '#64748b', fontWeight: 500 }}>
                                        {isAfterSale ? 'After Sale Service' : 'Pre-handover Inspection'}
                                    </p>
                                </div>
                            </div>
                            <ModalCloseButton onClick={handleClose} buttonSize={44} style={{ borderRadius: '50%' }} />
                        </div>

                        {/* Scrollable Content */}
                        <div style={{ flex: 1, overflowY: 'auto', padding: '32px', display: 'flex', flexDirection: 'column', gap: '32px', background: '#ffffff' }}>

                            {/* Customer-intake reference panel (Phase C): read-only snapshot of the
                                case the customer opened, so the foreman fills the WO with it in view.
                                Shows both when seeding now (ต่อยอด) and when reopening a parked draft. */}
                            {panelCase && (
                                <section style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '16px', padding: '20px 24px' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
                                        <div style={{ background: '#0f8a6a', color: '#fff', padding: '7px', borderRadius: '9px', display: 'flex' }}>
                                            <Paperclip size={16} />
                                        </div>
                                        <h3 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 800, color: '#065f46' }}>อ้างอิงจากเคสลูกค้า</h3>
                                        <span style={{ marginLeft: 'auto', background: '#d1fae5', color: '#047857', fontWeight: 700, fontSize: '0.72rem', padding: '3px 10px', borderRadius: '20px' }}>สารตั้งต้น — แก้ไขด้านล่างได้</span>
                                    </div>
                                    <div style={{ fontWeight: 800, color: '#064e3b', fontSize: '1.02rem', lineHeight: 1.35 }}>{panelCase.caseName}</div>
                                    {panelCase.details && (
                                        <div style={{ color: '#047857', fontSize: '0.88rem', marginTop: '6px', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{panelCase.details}</div>
                                    )}
                                    <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', marginTop: '10px', color: '#059669', fontSize: '0.8rem' }}>
                                        <span>👤 {panelCase.customerName || 'ลูกค้า'}</span>
                                        {panelCase.location && <span>📍 {panelCase.location}</span>}
                                        {panelCase.contactPhone && <span>📞 {panelCase.contactPhone}</span>}
                                    </div>
                                    {Array.isArray(panelCase.photos) && panelCase.photos.length > 0 && (
                                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '12px' }}>
                                            {panelCase.photos.map((url: string) => (
                                                <img key={url} src={url} style={{ width: '64px', height: '64px', objectFit: 'cover', borderRadius: '9px', border: '1px solid #a7f3d0' }} />
                                            ))}
                                        </div>
                                    )}
                                </section>
                            )}

                            {/* Section 1: General Info */}
                            <section>
                                <h3 style={{ margin: '0 0 16px 0', fontSize: '1rem', fontWeight: 600, color: '#374151', display: 'flex', alignItems: 'center', gap: '10px' }}>
                                    <div style={{ width: '4px', height: '20px', background: '#6366f1', borderRadius: '4px' }} />
                                    ข้อมูลทั่วไป (General Information)
                                </h3>

                                <div style={{ background: '#f9fafb', padding: '32px', borderRadius: '16px', border: '1px solid #e5e7eb', display: 'flex', flexDirection: 'column', gap: '28px' }}>
                                    {/* Project & Date Row */}
                                    <div style={{ display: 'grid', gridTemplateColumns: gridCols(isMobile, '2fr 1fr 1fr'), gap: '24px' }}>
                                        <div>
                                            <label style={{ display: 'block', marginBottom: '10px', fontSize: '0.85rem', color: '#4b5563', fontWeight: 600 }}>โครงการ (Project) *</label>
                                            <div style={{ position: 'relative' }}>
                                                <select
                                                    style={{
                                                        width: '100%',
                                                        padding: '12px 16px',
                                                        background: '#ffffff',
                                                        border: showProjectError ? '2px solid #ef4444' : '1px solid #d1d5db',
                                                        borderRadius: '10px',
                                                        color: '#111827',
                                                        fontSize: '1rem',
                                                        outline: 'none',
                                                        appearance: 'none',
                                                        transition: 'border-color 0.2s'
                                                    }}
                                                    value={formState.projectId}
                                                    onChange={(e) => {
                                                        setFormState({ ...formState, projectId: e.target.value });
                                                        if (e.target.value) setShowProjectError(false);
                                                    }}
                                                >
                                                    <option value="">-- เลือกโครงการ --</option>
                                                    {projects.map(p => (
                                                        <option key={p.id} value={p.id}>{p.name}</option>
                                                    ))}
                                                </select>
                                                <div style={{ position: 'absolute', right: '16px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8', pointerEvents: 'none' }}>
                                                    <ChevronDown size={18} />
                                                </div>
                                            </div>
                                        </div>
                                        <div>
                                            <label style={{ display: 'block', marginBottom: '10px', fontSize: '0.85rem', color: '#4b5563', fontWeight: 600 }}>วันที่แจ้ง (Report Date)</label>
                                            <CustomDateInput
                                                value={formState.reportDate}
                                                onChange={(e) => setFormState({ ...formState, reportDate: e.target.value })}
                                                style={{ width: '100%', padding: '12px 16px', background: '#ffffff', border: '1px solid #d1d5db', borderRadius: '10px', color: '#111827', fontSize: '1rem', outline: 'none' }}
                                            />
                                        </div>
                                        <div>
                                            <label style={{ display: 'block', marginBottom: '10px', fontSize: '0.85rem', color: '#4b5563', fontWeight: 600 }}>วันที่คาดว่าจะดำเนินการ</label>
                                            <CustomDateInput
                                                value={formState.appointmentDate}
                                                onChange={(e) => setFormState({ ...formState, appointmentDate: e.target.value })}
                                                min={todayISO()}
                                                style={{ width: '100%', padding: '12px 16px', background: '#ffffff', border: '1px solid #d1d5db', borderRadius: '10px', color: '#111827', fontSize: '1rem', outline: 'none' }}
                                            />
                                        </div>
                                    </div>

                                    {/* Symmetrical Location Row */}
                                    <div>
                                        <label style={{ display: 'block', marginBottom: '12px', fontSize: '0.9rem', color: '#1f2937', fontWeight: 700 }}>สถานที่ (Location Details)</label>
                                        <div style={{ display: 'grid', gridTemplateColumns: gridCols(isMobile, '1fr 1fr 1fr'), gap: '24px' }}>
                                            <div>
                                                <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.75rem', color: '#6b7280', fontWeight: 600 }}>อาคาร (Bldg) <span style={{ color: '#ef4444' }}>*</span></label>
                                                <input
                                                    type="text"
                                                    placeholder="อาคาร..."
                                                    style={{ width: '100%', padding: '12px 16px', background: '#ffffff', border: '1px solid #d1d5db', borderRadius: '10px', color: '#111827', outline: 'none' }}
                                                    value={formState.building}
                                                    onChange={(e) => setFormState({ ...formState, building: e.target.value })}
                                                />
                                            </div>
                                            <div>
                                                <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.75rem', color: '#6b7280', fontWeight: 600 }}>ชั้น (Floor) <span style={{ color: '#ef4444' }}>*</span></label>
                                                <input
                                                    type="text"
                                                    placeholder="ชั้น..."
                                                    style={{ width: '100%', padding: '12px 16px', background: '#ffffff', border: '1px solid #d1d5db', borderRadius: '10px', color: '#111827', outline: 'none' }}
                                                    value={formState.floor}
                                                    onChange={(e) => setFormState({ ...formState, floor: e.target.value })}
                                                />
                                            </div>
                                            <div>
                                                <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.75rem', color: '#6b7280', fontWeight: 600 }}>ห้อง (Room) <span style={{ color: '#ef4444' }}>*</span></label>
                                                <input
                                                    type="text"
                                                    placeholder="ห้อง..."
                                                    style={{ width: '100%', padding: '12px 16px', background: '#ffffff', border: '1px solid #d1d5db', borderRadius: '10px', color: '#111827', outline: 'none' }}
                                                    value={formState.room}
                                                    onChange={(e) => setFormState({ ...formState, room: e.target.value })}
                                                />
                                            </div>
                                        </div>
                                        <div style={{ marginTop: '20px' }}>
                                            <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.75rem', color: '#6b7280', fontWeight: 600 }}>รายละเอียดเพิ่มเติม <span style={{ color: '#ef4444' }}>*</span></label>
                                            <input
                                                type="text"
                                                placeholder="รายละเอียดเพิ่มเติม..."
                                                style={{ width: '100%', padding: '12px 16px', background: '#ffffff', border: '1px solid #d1d5db', borderRadius: '10px', color: '#111827', outline: 'none' }}
                                                value={formState.description}
                                                onChange={(e) => setFormState({ ...formState, description: e.target.value })}
                                            />
                                        </div>
                                    </div>

                                    {/* Reporter Info Row */}
                                    <div style={{ display: 'grid', gridTemplateColumns: gridCols(isMobile, '2fr 1fr'), gap: '24px' }}>
                                        <div>
                                            <label style={{ display: 'block', marginBottom: '10px', fontSize: '0.85rem', color: '#4b5563', fontWeight: 600 }}>ชื่อผู้แจ้ง (Reporter) <span style={{ color: '#ef4444' }}>*</span></label>
                                            <input
                                                type="text"
                                                style={{ width: '100%', padding: '12px 16px', background: '#ffffff', border: '1px solid #d1d5db', borderRadius: '10px', color: '#111827', outline: 'none' }}
                                                placeholder="ระบุชื่อผู้ติดต่อ..."
                                                value={formState.reporterName}
                                                onChange={(e) => setFormState({ ...formState, reporterName: e.target.value })}
                                                onFocus={(e) => e.target.style.borderColor = '#6366f1'}
                                                onBlur={(e) => e.target.style.borderColor = '#d1d5db'}
                                            />
                                        </div>
                                        <div>
                                            <label style={{ display: 'block', marginBottom: '10px', fontSize: '0.85rem', color: '#4b5563', fontWeight: 600 }}>เบอร์โทร (Phone) <span style={{ color: '#ef4444' }}>*</span></label>
                                            <input
                                                type="tel"
                                                style={{ width: '100%', padding: '12px 16px', background: '#ffffff', border: '1px solid #d1d5db', borderRadius: '10px', color: '#111827', outline: 'none' }}
                                                placeholder="0xxxxxxxxx"
                                                value={formState.reporterPhone}
                                                onChange={(e) => setFormState({ ...formState, reporterPhone: e.target.value })}
                                                onFocus={(e) => e.target.style.borderColor = '#6366f1'}
                                                onBlur={(e) => e.target.style.borderColor = '#d1d5db'}
                                            />
                                        </div>
                                    </div>

                                    {/* PreHandover: Document attachment + SLA */}
                                    {!isAfterSale && (
                                        <div style={{ display: 'grid', gridTemplateColumns: gridCols(isMobile, '3fr 2fr'), gap: '24px', alignItems: 'flex-start' }}>
                                            {/* PDF Documents */}
                                            <div>
                                                <label style={{ display: 'block', marginBottom: '10px', fontSize: '0.85rem', color: '#4b5563', fontWeight: 600 }}>
                                                    เอกสารแนบ (Documents) <span style={{ color: '#ef4444' }}>*</span>
                                                </label>
                                                <div style={{ background: '#ffffff', border: '1px solid #d1d5db', borderRadius: '10px', padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                                    {phDocuments.map((doc, idx) => (
                                                        <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#f0fdf4', borderRadius: '8px', padding: '8px 12px', border: '1px solid #bbf7d0' }}>
                                                            <FileText size={16} color="#059669" style={{ flexShrink: 0 }} />
                                                            <span style={{ flex: 1, fontSize: '0.85rem', color: '#065f46', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{doc.name}</span>
                                                            <span style={{ fontSize: '0.75rem', color: '#94a3b8', flexShrink: 0 }}>{(doc.size / 1024).toFixed(0)} KB</span>
                                                            <button onClick={() => removeDocument(idx)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ef4444', padding: '2px', display: 'flex', alignItems: 'center' }}>
                                                                <X size={14} strokeWidth={3} />
                                                            </button>
                                                        </div>
                                                    ))}
                                                    <button
                                                        onClick={() => document.getElementById('hidden-pdf-input')?.click()}
                                                        disabled={isUploadingDoc}
                                                        style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 12px', background: isUploadingDoc ? '#f1f5f9' : '#f0f9ff', border: '1px dashed #0284c7', borderRadius: '8px', color: '#0284c7', cursor: isUploadingDoc ? 'not-allowed' : 'pointer', fontSize: '0.85rem', fontWeight: 600 }}
                                                    >
                                                        {isUploadingDoc ? <Loader2 size={16} className="animate-spin" /> : <Paperclip size={16} />}
                                                        {isUploadingDoc ? 'กำลังอัปโหลด...' : 'แนบไฟล์ PDF'}
                                                    </button>
                                                </div>
                                            </div>
                                            {/* SLA */}
                                            <div>
                                                <label style={{ display: 'block', marginBottom: '10px', fontSize: '0.85rem', color: '#4b5563', fontWeight: 600 }}>SLA คาดการณ์</label>
                                                <div style={{ position: 'relative' }}>
                                                    <select
                                                        value={phSla}
                                                        onChange={(e) => setPhSla(e.target.value)}
                                                        style={{ width: '100%', padding: '10px 14px', background: '#ffffff', border: '1px solid #d1d5db', borderRadius: '10px', color: '#111827', fontSize: '0.95rem', outline: 'none', appearance: 'none' }}
                                                    >
                                                        <option value="7-14d">7-14 วัน</option>
                                                        <option value="14-30d">14-30 วัน</option>
                                                        <option value="30-60d">30-60 วัน</option>
                                                        <option value="60d+">มากกว่า 60 วัน</option>
                                                    </select>
                                                    <div style={{ position: 'absolute', right: '14px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8', pointerEvents: 'none' }}>
                                                        <ChevronDown size={16} />
                                                    </div>
                                                </div>
                                            </div>
                                        </div>
                                    )}

                                    {/* AfterSale (WOA): optional document attachment (same layer as WOP) */}
                                    {isAfterSale && (
                                        <div>
                                            <label style={{ display: 'block', marginBottom: '10px', fontSize: '0.85rem', color: '#4b5563', fontWeight: 600 }}>
                                                เอกสารแนบ (Documents)
                                            </label>
                                            <div style={{ background: '#ffffff', border: '1px solid #d1d5db', borderRadius: '10px', padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                                {phDocuments.map((doc, idx) => (
                                                    <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#f0fdf4', borderRadius: '8px', padding: '8px 12px', border: '1px solid #bbf7d0' }}>
                                                        <FileText size={16} color="#059669" style={{ flexShrink: 0 }} />
                                                        <span style={{ flex: 1, fontSize: '0.85rem', color: '#065f46', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{doc.name}</span>
                                                        <span style={{ fontSize: '0.75rem', color: '#94a3b8', flexShrink: 0 }}>{(doc.size / 1024).toFixed(0)} KB</span>
                                                        <button onClick={() => removeDocument(idx)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ef4444', padding: '2px', display: 'flex', alignItems: 'center' }}>
                                                            <X size={14} strokeWidth={3} />
                                                        </button>
                                                    </div>
                                                ))}
                                                <button
                                                    onClick={() => document.getElementById('hidden-pdf-input')?.click()}
                                                    disabled={isUploadingDoc}
                                                    style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 12px', background: isUploadingDoc ? '#f1f5f9' : '#f0f9ff', border: '1px dashed #0284c7', borderRadius: '8px', color: '#0284c7', cursor: isUploadingDoc ? 'not-allowed' : 'pointer', fontSize: '0.85rem', fontWeight: 600 }}
                                                >
                                                    {isUploadingDoc ? <Loader2 size={16} className="animate-spin" /> : <Paperclip size={16} />}
                                                    {isUploadingDoc ? 'กำลังอัปโหลด...' : 'แนบไฟล์ PDF'}
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </section>

                            {/* Section 2: Defects */}
                            <section style={{ marginBottom: '40px' }}>
                                <h3 style={{ margin: '0 0 16px 0', fontSize: '1rem', fontWeight: 600, color: '#374151', display: 'flex', alignItems: 'center', gap: '10px' }}>
                                    <div style={{ width: '4px', height: '20px', background: '#f59e0b', borderRadius: '4px' }} />
                                    {isAfterSale ? 'รายการแจ้งซ่อม (Defect List)' : 'หมวดงานที่พบ (Work Categories)'}
                                </h3>

                                {/* PreHandover: simplified category + count only */}
                                {!isAfterSale && (
                                    <div style={{ background: '#ffffff', borderRadius: '12px', border: '1px solid #e5e7eb', overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
                                        {/* Column headers */}
                                        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 76px 34px' : '1fr 160px 40px', gap: isMobile ? '8px' : '12px', padding: isMobile ? '10px 12px' : '10px 16px', background: '#f9fafb', borderBottom: '1px solid #e5e7eb' }}>
                                            <span style={{ fontSize: '0.75rem', color: '#6b7280', fontWeight: 600 }}>หมวดงาน (Category)</span>
                                            <span style={{ fontSize: '0.75rem', color: '#6b7280', fontWeight: 600, textAlign: 'center' }}>จำนวนจุดที่พบ</span>
                                            <span />
                                        </div>
                                        {/* Data rows — no labels, uniform height */}
                                        {groups.map((group, idx) => (
                                            <div key={group.id} style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 76px 34px' : '1fr 160px 40px', gap: isMobile ? '8px' : '12px', padding: isMobile ? '10px 12px' : '10px 16px', alignItems: 'center', borderBottom: idx < groups.length - 1 ? '1px solid #f1f5f9' : 'none' }}>
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                                    <div style={{ position: 'relative' }}>
                                                        <select
                                                            value={isCustomCategory(group.category) ? OTHER_CATEGORY_VALUE : group.category}
                                                            onChange={(e) => updateGroupCategory(group.id, e.target.value === OTHER_CATEGORY_VALUE ? '' : e.target.value)}
                                                            style={{ width: '100%', padding: '9px 32px 9px 12px', background: '#f9fafb', border: '1px solid #e5e7eb', borderRadius: '8px', color: '#111827', fontSize: '0.9rem', outline: 'none', appearance: 'none', height: '40px' }}
                                                        >
                                                            {optionsForCategory(group.category).map(c => <option key={c} value={c}>{c}</option>)}
                                                            <option value={OTHER_CATEGORY_VALUE}>หมวดอื่นๆ</option>
                                                        </select>
                                                        <div style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8', pointerEvents: 'none' }}><ChevronDown size={14} /></div>
                                                    </div>
                                                    {isCustomCategory(group.category) && (
                                                        <input
                                                            type="text"
                                                            value={group.category}
                                                            onChange={(e) => updateGroupCategory(group.id, e.target.value)}
                                                            placeholder="พิมพ์ชื่อหมวดงาน"
                                                            style={{ width: '100%', padding: '8px 12px', background: '#ffffff', border: '1px solid #10b981', borderRadius: '8px', color: '#111827', fontSize: '0.85rem', outline: 'none', boxSizing: 'border-box', height: '38px' }}
                                                        />
                                                    )}
                                                </div>
                                                <input
                                                    type="number"
                                                    min={0}
                                                    value={group.defectCount || 0}
                                                    onChange={(e) => updateGroupDefectCount(group.id, parseInt(e.target.value) || 0)}
                                                    style={{ width: '100%', height: '40px', padding: '0 12px', background: '#ffffff', border: '1px solid #d1d5db', borderRadius: '8px', color: '#111827', fontSize: '1rem', fontWeight: 700, outline: 'none', textAlign: 'center', boxSizing: 'border-box' }}
                                                    onFocus={(e) => e.target.style.borderColor = '#10b981'}
                                                    onBlur={(e) => e.target.style.borderColor = '#d1d5db'}
                                                />
                                                {groups.length > 1 ? (
                                                    <button onClick={() => removeGroup(group.id)} title="ลบหมวดงาน" style={{ color: '#ef4444', background: '#fef2f2', border: '1px solid #fecaca', cursor: 'pointer', width: '36px', height: '36px', borderRadius: '8px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}>
                                                        <Trash2 size={16} strokeWidth={2} />
                                                    </button>
                                                ) : <div />}
                                            </div>
                                        ))}
                                        {/* Footer: total + add button */}
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 16px', background: '#f9fafb', borderTop: '1px solid #e5e7eb' }}>
                                            <span style={{ fontSize: '0.85rem', color: '#64748b', fontWeight: 500 }}>รวม <strong style={{ color: '#059669' }}>{groups.reduce((s, g) => s + (g.defectCount || 0), 0)}</strong> จุด / {groups.length} หมวด</span>
                                            <button
                                                onClick={addGroup}
                                                style={{ padding: '7px 14px', background: '#f0fdf4', border: '1px solid #10b981', borderRadius: '8px', color: '#059669', fontSize: '0.85rem', fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}
                                            >
                                                <Plus size={15} /> เพิ่มหมวดงาน
                                            </button>
                                        </div>
                                    </div>
                                )}

                                {/* AfterSale: original full defect list */}
                                {isAfterSale && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
                                    {groups.map((group) => (
                                        <div key={group.id} style={{ background: '#ffffff', borderRadius: '16px', border: '1px solid #e5e7eb', overflow: 'hidden', boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05)' }}>

                                            {/* Group Header */}
                                            <div style={{ padding: '16px 24px', background: '#f9fafb', borderBottom: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                <div style={{ flex: 1, paddingRight: '16px' }}>
                                                    <label style={{ display: 'block', fontSize: '0.75rem', color: '#6b7280', marginBottom: '4px', fontWeight: 600 }}>หมวดงาน (CATEGORY)</label>
                                                    <div style={{ 
                                                        display: 'flex', 
                                                        alignItems: 'center', 
                                                        gap: '12px', 
                                                        maxWidth: '300px', 
                                                        background: checkGroupHasReadOnlyItems(group) ? '#f1f5f9' : '#ffffff', 
                                                        padding: '8px 12px', 
                                                        borderRadius: '8px', 
                                                        border: '1px solid #e5e7eb',
                                                        cursor: checkGroupHasReadOnlyItems(group) ? 'not-allowed' : 'default'
                                                    }}>
                                                        <select
                                                            style={{ 
                                                                width: '100%', 
                                                                background: 'transparent', 
                                                                border: 'none', 
                                                                color: checkGroupHasReadOnlyItems(group) ? '#94a3b8' : '#111827', 
                                                                fontSize: '0.95rem', 
                                                                fontWeight: 500, 
                                                                cursor: checkGroupHasReadOnlyItems(group) ? 'not-allowed' : 'pointer', 
                                                                outline: 'none', 
                                                                padding: 0 
                                                            }}
                                                            value={group.category}
                                                            onChange={(e) => updateGroupCategory(group.id, e.target.value)}
                                                            disabled={checkGroupHasReadOnlyItems(group)}
                                                        >
                                                            {optionsForCategory(group.category).map(c => <option key={c} value={c}>{c}</option>)}
                                                        </select>
                                                        <Wrench size={16} color={checkGroupHasReadOnlyItems(group) ? '#94a3b8' : '#6366f1'} />
                                                    </div>
                                                </div>
                                                {groups.length > 1 && !checkGroupHasReadOnlyItems(group) && (
                                                    <button
                                                        onClick={() => removeGroup(group.id)}
                                                        style={{ color: '#ef4444', background: '#fef2f2', border: '1px solid #fee2e2', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 16px', borderRadius: '8px', fontSize: '0.85rem', fontWeight: 500 }}
                                                    >
                                                        {group.items.some(i => i.status === 'Rejected')
                                                            ? <><Ban size={16} /> ยกเลิกงานนี้</>
                                                            : <><Trash2 size={16} /> ลบหมวด</>}
                                                    </button>
                                                )}
                                            </div>

                                            {/* Items Container */}
                                            <div style={{ padding: '28px', display: 'flex', flexDirection: 'column', gap: '32px' }}>
                                                {group.items.map((item, idx) => {
                                                    const isItemReadOnly = isItemDecided(item);
                                                    return (
                                                        <div key={item.id} style={{
                                                            position: 'relative',
                                                            borderBottom: idx !== group.items.length - 1 ? '1px dashed #e2e8f0' : 'none',
                                                            paddingBottom: idx !== group.items.length - 1 ? '32px' : '0'
                                                        }}>
                                                            {isItemReadOnly && (
                                                                <div style={{
                                                                    position: 'absolute',
                                                                    top: '0',
                                                                    right: '0',
                                                                    background: item.status === 'Complete' ? '#dcfce7' : '#e0e7ff',
                                                                    color: item.status === 'Complete' ? '#166534' : '#3730a3',
                                                                    fontSize: '0.75rem',
                                                                    fontWeight: 700,
                                                                    padding: '6px 12px',
                                                                    borderRadius: '8px',
                                                                    display: 'flex',
                                                                    alignItems: 'center',
                                                                    gap: '6px',
                                                                    boxShadow: '0 2px 4px rgba(0,0,0,0.05)',
                                                                    zIndex: 10
                                                                }}>
                                                                    <ClipboardCheck size={14} /> 
                                                                    {item.status === 'Complete' ? 'เสร็จแล้ว' : 'มอบหมายงานแล้ว'}
                                                                </div>
                                                            )}
                                                            {!isItemReadOnly && (
                                                                item.status === 'Rejected' ? (
                                                                    <button
                                                                        onClick={() => removeItemFromGroup(group.id, item.id)}
                                                                        style={{
                                                                            position: 'absolute',
                                                                            top: '0',
                                                                            right: '0',
                                                                            color: '#ef4444',
                                                                            background: '#fef2f2',
                                                                            border: '1px solid #fecaca',
                                                                            cursor: 'pointer',
                                                                            display: 'flex',
                                                                            alignItems: 'center',
                                                                            gap: '4px',
                                                                            padding: '5px 10px',
                                                                            borderRadius: '8px',
                                                                            fontSize: '0.75rem',
                                                                            fontWeight: 600,
                                                                            zIndex: 10
                                                                        }}
                                                                    >
                                                                        <Trash2 size={14} /> ยกเลิกงานนี้
                                                                    </button>
                                                                ) : group.items.length > 1 && (
                                                                    <button
                                                                        onClick={() => removeItemFromGroup(group.id, item.id)}
                                                                        style={{
                                                                            position: 'absolute',
                                                                            top: '0',
                                                                            right: '0',
                                                                            color: '#ef4444',
                                                                            background: 'none',
                                                                            border: 'none',
                                                                            cursor: 'pointer',
                                                                            display: 'flex',
                                                                            alignItems: 'center',
                                                                            justifyContent: 'center',
                                                                            padding: '4px',
                                                                            zIndex: 10
                                                                        }}
                                                                        title="ลบรายการ"
                                                                    >
                                                                        <Trash2 size={18} />
                                                                    </button>
                                                                )
                                                            )}
                                                            {/* SYMMETRICAL GRID: Updated for 5 columns */}
                                                        <div style={{ display: 'grid', gridTemplateColumns: gridCols(isMobile, '1.2fr 1.2fr 0.5fr 0.6fr 1.2fr'), gap: '16px', marginBottom: '20px' }}>
                                                            <div>
                                                                <label style={{ display: 'block', fontSize: '0.8rem', color: '#6b7280', marginBottom: '6px', fontWeight: 600 }}>จุดที่พบ (Position) <span style={{ color: '#ef4444' }}>*</span></label>
                                                                <input
                                                                    type="text"
                                                                    value={item.position}
                                                                    onChange={(e) => updateItem(group.id, item.id, 'position', e.target.value)}
                                                                    placeholder="เช่น หัวเตียง, ผนัง..."
                                                                    disabled={isItemReadOnly}
                                                                    style={{ 
                                                                        width: '100%', 
                                                                        padding: '10px 14px', 
                                                                        background: isItemReadOnly ? '#f1f5f9' : '#ffffff', 
                                                                        border: '1px solid #d1d5db', 
                                                                        borderRadius: '8px', 
                                                                        color: isItemReadOnly ? '#94a3b8' : '#111827', 
                                                                        outline: 'none', 
                                                                        fontSize: '0.9rem',
                                                                        cursor: isItemReadOnly ? 'not-allowed' : 'text'
                                                                    }}
                                                                    onFocus={(e) => !isItemReadOnly && (e.target.style.borderColor = '#6366f1')}
                                                                    onBlur={(e) => !isItemReadOnly && (e.target.style.borderColor = '#d1d5db')}
                                                                />
                                                            </div>
                                                            <div>
                                                                <label style={{ display: 'block', fontSize: '0.8rem', color: '#6b7280', marginBottom: '6px', fontWeight: 600 }}>รายละเอียด (Detail) <span style={{ color: '#ef4444' }}>*</span></label>
                                                                <input
                                                                    type="text"
                                                                    value={item.detail}
                                                                    onChange={(e) => updateItem(group.id, item.id, 'detail', e.target.value)}
                                                                    placeholder="ระบุปัญหา..."
                                                                    disabled={isItemReadOnly}
                                                                    style={{ 
                                                                        width: '100%', 
                                                                        padding: '10px 14px', 
                                                                        background: isItemReadOnly ? '#f1f5f9' : '#ffffff', 
                                                                        border: '1px solid #d1d5db', 
                                                                        borderRadius: '8px', 
                                                                        color: isItemReadOnly ? '#94a3b8' : '#111827', 
                                                                        outline: 'none', 
                                                                        fontSize: '0.9rem',
                                                                        cursor: isItemReadOnly ? 'not-allowed' : 'text'
                                                                    }}
                                                                    onFocus={(e) => !isItemReadOnly && (e.target.style.borderColor = '#6366f1')}
                                                                    onBlur={(e) => !isItemReadOnly && (e.target.style.borderColor = '#d1d5db')}
                                                                />
                                                            </div>
                                                            <div>
                                                                <label style={{ display: 'block', fontSize: '0.8rem', color: '#6b7280', marginBottom: '6px', fontWeight: 600 }}>จำนวน <span style={{ color: '#ef4444' }}>*</span></label>
                                                                <input
                                                                    type="number"
                                                                    min={0}
                                                                    value={item.amount}
                                                                    onChange={(e) => updateItem(group.id, item.id, 'amount', Math.max(0, parseFloat(e.target.value) || 0))}
                                                                    disabled={isItemReadOnly}
                                                                    style={{ 
                                                                        width: '100%', 
                                                                        padding: '10px 14px', 
                                                                        background: isItemReadOnly ? '#f1f5f9' : '#ffffff', 
                                                                        border: '1px solid #d1d5db', 
                                                                        borderRadius: '8px', 
                                                                        color: isItemReadOnly ? '#94a3b8' : '#111827', 
                                                                        outline: 'none', 
                                                                        fontSize: '0.9rem',
                                                                        cursor: isItemReadOnly ? 'not-allowed' : 'text'
                                                                    }}
                                                                    onFocus={(e) => !isItemReadOnly && (e.target.style.borderColor = '#6366f1')}
                                                                    onBlur={(e) => !isItemReadOnly && (e.target.style.borderColor = '#d1d5db')}
                                                                />
                                                            </div>
                                                            <div>
                                                                <label style={{ display: 'block', fontSize: '0.8rem', color: '#6b7280', marginBottom: '6px', fontWeight: 600 }}>หน่วย</label>
                                                                <select
                                                                    value={item.unit}
                                                                    onChange={(e) => updateItem(group.id, item.id, 'unit', e.target.value)}
                                                                    disabled={isItemReadOnly}
                                                                    style={{ 
                                                                        width: '100%', 
                                                                        padding: '10px 14px', 
                                                                        background: isItemReadOnly ? '#f1f5f9' : '#ffffff', 
                                                                        border: '1px solid #d1d5db', 
                                                                        borderRadius: '8px', 
                                                                        color: isItemReadOnly ? '#94a3b8' : '#111827', 
                                                                        outline: 'none', 
                                                                        fontSize: '0.9rem', 
                                                                        appearance: 'none',
                                                                        cursor: isItemReadOnly ? 'not-allowed' : 'pointer'
                                                                    }}
                                                                    onFocus={(e) => !isItemReadOnly && (e.target.style.borderColor = '#6366f1')}
                                                                    onBlur={(e) => !isItemReadOnly && (e.target.style.borderColor = '#d1d5db')}
                                                                >
                                                                    {['จุด', 'ตำแหน่ง', 'ชั้น', 'ตรม.', 'แผ่น', 'บาน', 'เครื่อง', 'เมตร', 'เซนติเมตร'].map(u => <option key={u} value={u}>{u}</option>)}
                                                                </select>
                                                            </div>
                                                            <div>
                                                                <label style={{ display: 'block', fontSize: '0.8rem', color: '#6b7280', marginBottom: '6px', fontWeight: 600 }}>SLA คาดการณ์</label>
                                                                <select
                                                                    value={(item as any).estimatedSla || '24h'}
                                                                    onChange={(e) => updateItem(group.id, item.id, 'estimatedSla', e.target.value)}
                                                                    disabled={isItemReadOnly}
                                                                    style={{ 
                                                                        width: '100%', 
                                                                        padding: '10px 14px', 
                                                                        background: isItemReadOnly ? '#f1f5f9' : '#ffffff', 
                                                                        border: '1px solid #d1d5db', 
                                                                        borderRadius: '8px', 
                                                                        color: isItemReadOnly ? '#94a3b8' : '#111827', 
                                                                        outline: 'none', 
                                                                        fontSize: '0.9rem',
                                                                        cursor: isItemReadOnly ? 'not-allowed' : 'pointer'
                                                                    }}
                                                                    onFocus={(e) => !isItemReadOnly && (e.target.style.borderColor = '#6366f1')}
                                                                    onBlur={(e) => !isItemReadOnly && (e.target.style.borderColor = '#d1d5db')}
                                                                >
                                                                    <option value="Immediately">ด่วนที่สุด (ทันที)</option>
                                                                    <option value="24h">ภายใน 24 ชม. (ด่วน)</option>
                                                                    <option value="1-3d">1-3 วัน (ปานกลาง)</option>
                                                                    <option value="3-7d">3-7 วัน (ทั่วไป)</option>
                                                                    <option value="7-14d">7-14 วัน</option>
                                                                    <option value="14-30d">14-30 วัน (งานใหญ่)</option>
                                                                </select>
                                                            </div>
                                                        </div>

                                                        {/* Image Attachment - Simple clean box */}
                                                        <div style={{ background: '#f9fafb', borderRadius: '12px', padding: '20px', display: 'flex', flexDirection: 'column', alignItems: 'center', border: '1px dashed #e5e7eb' }}>
                                                            <label style={{ fontSize: '0.85rem', color: '#6b7280', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 500 }}>
                                                                <Camera size={18} /> รูปภาพประกอบ (Evidence) <span style={{ color: '#ef4444' }}>*</span>
                                                            </label>
                                                            <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', justifyContent: 'center' }}>
                                                                {item.images.map((img, imgIdx) => (
                                                                    <div key={imgIdx} style={{ position: 'relative', width: '90px', height: '90px', borderRadius: '8px', overflow: 'hidden', border: '1px solid #e5e7eb', boxShadow: '0 2px 4px rgba(0,0,0,0.05)' }}>
                                                                        <img src={img} alt="Evidence" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                                                        {!isItemReadOnly && (
                                                                            <button
                                                                                onClick={() => removeImage(group.id, item.id, imgIdx)}
                                                                                style={{
                                                                                    position: 'absolute',
                                                                                    top: 4,
                                                                                    right: 4,
                                                                                    background: 'rgba(239, 68, 68, 0.9)',
                                                                                    color: '#ffffff',
                                                                                    border: 'none',
                                                                                    borderRadius: '50%',
                                                                                    width: '24px',
                                                                                    height: '24px',
                                                                                    display: 'flex',
                                                                                    alignItems: 'center',
                                                                                    justifyContent: 'center',
                                                                                    cursor: 'pointer',
                                                                                    boxShadow: '0 2px 4px rgba(0,0,0,0.2)',
                                                                                    zIndex: 10,
                                                                                    padding: 0
                                                                                }}
                                                                            >
                                                                                <X size={14} strokeWidth={3} />
                                                                            </button>
                                                                        )}
                                                                    </div>
                                                                ))}
                                                                {!isItemReadOnly && (
                                                                    <button
                                                                        onClick={() => triggerUpload(group.id, item.id)}
                                                                        disabled={isUploading}
                                                                        style={{ width: '90px', height: '90px', borderRadius: '8px', border: '1px dashed #6366f1', background: '#e0e7ff', color: '#4f46e5', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', cursor: isUploading ? 'not-allowed' : 'pointer', gap: '6px', transition: 'all 0.2s', opacity: isUploading ? 0.6 : 1 }}
                                                                        onMouseOver={(e) => !isUploading && (e.currentTarget.style.background = '#c7d2fe')}
                                                                        onMouseOut={(e) => !isUploading && (e.currentTarget.style.background = '#e0e7ff')}
                                                                    >
                                                                        {isUploading && uploadTarget?.itemId === item.id ? <Loader2 className="animate-spin" size={24} /> : <Plus size={24} />}
                                                                        <span style={{ fontSize: '0.75rem', fontWeight: 600 }}>{isUploading && uploadTarget?.itemId === item.id ? 'Uploading...' : 'Add'}</span>
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </div>
                                                    </div>
                                                );
                                            })}

                                                <button
                                                    onClick={() => addItemToGroup(group.id)}
                                                    style={{ width: '100%', padding: '12px', background: 'transparent', border: '1px dashed #9ca3af', borderRadius: '8px', color: '#6b7280', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', fontSize: '0.9rem', fontWeight: 500, transition: 'all 0.2s' }}
                                                    onMouseOver={(e) => { e.currentTarget.style.borderColor = '#4b5563'; e.currentTarget.style.color = '#374151'; }}
                                                    onMouseOut={(e) => { e.currentTarget.style.borderColor = '#9ca3af'; e.currentTarget.style.color = '#6b7280'; }}
                                                >
                                                    <Plus size={18} /> เพิ่มรายการ (Add Item)
                                                </button>
                                            </div>
                                        </div>
                                    ))}

                                    <button
                                        onClick={addGroup}
                                        style={{
                                            width: '100%', padding: '16px', background: '#f0f9ff', border: '1px dashed #0284c7',
                                            borderRadius: '16px', color: '#0284c7', fontSize: '0.95rem', fontWeight: 700,
                                            cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
                                            transition: 'all 0.2s'
                                        }}
                                        onMouseOver={(e) => { e.currentTarget.style.background = '#e0f2fe' }}
                                        onMouseOut={(e) => { e.currentTarget.style.background = '#f0f9ff' }}
                                    >
                                        <Plus size={20} /> เพิ่มหมวดงานใหม่ (New Category)
                                    </button>
                                </div>
                                )} {/* end isAfterSale */}
                            </section>
                        </div>

                        {/* Hidden File Inputs */}
                        <input
                            id="hidden-file-input"
                            type="file"
                            accept="image/*"
                            multiple
                            style={{ display: 'none' }}
                            onChange={handleImageUpload}
                        />
                        <input
                            id="hidden-pdf-input"
                            type="file"
                            accept=".pdf,application/pdf"
                            multiple
                            style={{ display: 'none' }}
                            onChange={handlePdfUpload}
                        />

                        {/* Footer */}
                        <div style={{ padding: isMobile ? '16px' : '24px 32px', borderTop: '1px solid #e5e7eb', background: '#f9fafb', display: 'flex', flexDirection: isMobile ? 'column' : 'row', alignItems: 'stretch', justifyContent: isMobile ? 'flex-start' : 'flex-end', gap: isMobile ? '10px' : '16px' }}>
                            <button
                                // Nothing left to edit once every task is decided/cancelled — everything is
                                // already persisted, so closing has nothing unsaved to warn about.
                                onClick={hasEditableTask ? handleClose : onClose}
                                style={{ padding: '10px 24px', background: '#ffffff', border: '1px solid #d1d5db', color: '#374151', borderRadius: '8px', cursor: 'pointer', fontSize: '1rem', fontWeight: 500, transition: 'all 0.2s' }}
                                onMouseOver={(e) => { e.currentTarget.style.background = '#f3f4f6'; e.currentTarget.style.borderColor = '#9ca3af'; }}
                                onMouseOut={(e) => { e.currentTarget.style.background = '#ffffff'; e.currentTarget.style.borderColor = '#d1d5db'; }}
                            >
                                {hasEditableTask ? 'Cancel' : 'ปิด'}
                            </button>
                            {hasEditableTask && (
                                <>
                                    <button
                                        onClick={async () => {
                                            if (!formState.projectId) {
                                                setShowProjectError(true);
                                                await showAlert('กรุณาเลือกโครงการ (Please select a project)');
                                                return;
                                            }
                                            const planErr = plannedDateError();
                                            if (planErr) { await showAlert(planErr); return; }
                                            setIsPreviewDraft(true);
                                            setStep('preview');
                                        }}
                                        style={{ padding: '10px 24px', background: '#f8fafc', border: '1px solid #cbd5e1', color: '#475569', borderRadius: '8px', cursor: 'pointer', fontSize: '1rem', fontWeight: 600, transition: 'all 0.2s', display: 'flex', alignItems: 'center', gap: '8px' }}
                                        onMouseOver={(e) => { e.currentTarget.style.background = '#f1f5f9'; e.currentTarget.style.borderColor = '#94a3b8'; }}
                                        onMouseOut={(e) => { e.currentTarget.style.background = '#f8fafc'; e.currentTarget.style.borderColor = '#cbd5e1'; }}
                                    >
                                        บันทึกแบบร่าง (Save Draft)
                                    </button>
                                    <button
                                        onClick={async () => {
                                            if (!formState.projectId) {
                                                setShowProjectError(true);
                                                await showAlert('กรุณาเลือกโครงการ (Please select a project)');
                                                return;
                                            }
                                            const planErr = plannedDateError();
                                            if (planErr) { await showAlert(planErr); return; }
                                            setIsPreviewDraft(false);
                                            setStep('preview');
                                        }}
                                        style={{ padding: '10px 32px', background: '#4f46e5', border: 'none', color: '#fff', borderRadius: '8px', fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '1rem', boxShadow: '0 4px 6px -1px rgba(79, 70, 229, 0.2)' }}
                                        onMouseOver={(e) => e.currentTarget.style.background = '#4338ca'}
                                        onMouseOut={(e) => e.currentTarget.style.background = '#4f46e5'}
                                    >
                                        <Save size={20} /> ส่งข้อมูล (Submit Job)
                                    </button>
                                </>
                            )}
                        </div>
                    </>
                )}
            </div>
        </div>
    );
};

export default ForemanReportModal;
