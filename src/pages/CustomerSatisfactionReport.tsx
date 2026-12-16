// ============================================================================
// CustomerSatisfactionReport.tsx — year-end Customer Satisfaction (CSAT) report,
// opened from the Director dashboard (/director/satisfaction).
//
// "วงโคจรความพึงพอใจ": the customer star survey (wo.satisfactionSurvey, 5 criteria
// 1–5) is captured ONLY when a customer accepts handover cleanly — a rejected/
// reworked handover produces NO stars. So the report always pairs the star average
// with the rework/ตีกลับ signal, never the average alone.
//
// Every number derives from the SAME fields the rest of the app writes:
//   wo.satisfactionSurvey {workQuality, siteCleanliness, foremanProfessionalism,
//                          specAccuracy, handoverCare, submittedAt}
//   wo.completedAt / wo.status / wo.notes (customer comment)
//   task.currentRevision (> rev00 ⇒ was sent back at least once) / task.rejectReason
// No new data is written — read-only analytics.
// ============================================================================
import { useMemo, useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useWorkOrders } from '../context/WorkOrderContext';
import { useAuth } from '../context/AuthContext';
import { db } from '../lib/firebase';
import { collection, getDocs } from 'firebase/firestore';
import {
    Star, ArrowLeft, Download, Printer, ShieldAlert, TrendingUp,
    Building2, MessageSquareWarning, X,
} from 'lucide-react';
import { getSatisfactionAverage } from '../utils/satisfaction';
import { computeJobSLA } from '../utils/jobSla';
import { exportSatisfactionExcel } from '../utils/exportSatisfactionExcel';
import type { WorkOrderType } from '../types';

const DIRECTOR_ROLES = ['Admin', 'Manager', 'Director', 'Approver'];

// The 5 CSAT criteria (same keys submitCustomerInspection writes), display order.
const SAT_DIMS: { key: string; label: string }[] = [
    { key: 'workQuality', label: 'คุณภาพงานซ่อม' },
    { key: 'siteCleanliness', label: 'ความสะอาดหน้างาน' },
    { key: 'foremanProfessionalism', label: 'ความเป็นมืออาชีพของโฟร์แมน' },
    { key: 'specAccuracy', label: 'ความตรงตามสเปก' },
    { key: 'handoverCare', label: 'การดูแลตอนส่งมอบ' },
];

const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

const yearOf = (iso?: string): number | null => {
    if (!iso) return null;
    const d = new Date(iso);
    return isNaN(d.getTime()) ? null : d.getFullYear();
};

// task.currentRevision "rev00" = never reworked; "rev01"+ = sent back ≥1 time.
const revNum = (rev?: string): number => {
    if (!rev) return 0;
    const n = parseInt(String(rev).replace(/[^0-9]/g, ''), 10);
    return isNaN(n) ? 0 : n;
};
const woWasReworked = (wo: any): boolean =>
    (wo?.categories || []).some((c: any) => (c?.tasks || []).some((t: any) => revNum(t?.currentRevision) > 0));

// Primary foreman of a job (same rule as DirectorDashboard — avoids double-count).
const primaryForemanId = (wo: any): string | null =>
    wo?.type === 'PreHandover'
        ? (wo?.categories?.[0]?.assignedForemanId || wo?.woOwnerId || null)
        : (wo?.woOwnerId || null);

// Colour a star score: green ≥4.5, lime ≥4.0, amber ≥3.5, orange below.
const scoreColor = (v: number): string =>
    v >= 4.5 ? '#059669' : v >= 4.0 ? '#16a34a' : v >= 3.5 ? '#d97706' : '#ea580c';

const fmtThaiDate = (iso?: string): string => {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' });
};

// Mirror HistoryDetailModal: subtask doc id, and the "after" photo = last site photo
// of a daily report (the completion report at progress 100% represents the after state).
const getSubtaskId = (tId: string): string => (tId ? tId.replace(/^[A-Z]{2,4}-(?=[A-Z]{3}-)/i, '') : tId);
const getPhotoFromReport = (report: any): string | null => {
    const p = report?.photos;
    if (!p) return null;
    if (Array.isArray(p)) { const a = p.filter(Boolean); return a.length ? a[a.length - 1] : null; }
    if (typeof p === 'object' && Array.isArray(p.site)) { const s = p.site.filter(Boolean); if (s.length) return s[s.length - 1]; }
    return null;
};

const fmtThaiDateTime = (iso?: string | null): string => {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' });
};

// Distinct people who actually worked this WO (foreman/operators), resolved via the
// same name lookup the rest of the report uses, plus any inline assignee names.
const workersOf = (w: any, getForemanName: (id?: string | null) => string): string[] => {
    const names = new Set<string>();
    const pf = getForemanName(primaryForemanId(w));
    if (pf && pf !== 'ไม่ระบุ') names.add(pf);
    (w?.categories || []).forEach((c: any) => (c?.tasks || []).forEach((t: any) => {
        (t?.assignees || []).forEach((a: any) => { if (a?.name) names.add(a.name); });
        if (t?.subtaskOperatorId) { const n = getForemanName(t.subtaskOperatorId); if (n && n !== 'ไม่ระบุ') names.add(n); }
        (t?.responsibleStaffIds || []).forEach((id: string) => { const n = getForemanName(id); if (n && n !== 'ไม่ระบุ') names.add(n); });
    }));
    return [...names];
};

// Build the WO lifecycle timeline from the data we already hold (no extra fetch):
// opened → appointment → SLA deadline → done 100% → customer QR → inspected+rated.
const buildTimeline = (w: any) => {
    const sla = computeJobSLA(w);
    let apptMs: number | null = null;
    (w?.categories || []).forEach((c: any) => (c?.tasks || []).forEach((t: any) => {
        if (t?.startDate) { const m = new Date(t.startDate).getTime(); if (!isNaN(m) && (apptMs === null || m < apptMs)) apptMs = m; }
    }));
    const it = w?.inspectionTimeline || {};
    const steps = [
        { label: 'เปิดใบงาน', iso: w?.createdAt as string | null, color: '#64748b' },
        { label: 'วันนัดเริ่มงาน', iso: (apptMs !== null ? new Date(apptMs).toISOString() : w?.appointmentDate) as string | null, color: '#0ea5e9' },
        { label: `กำหนดส่งมอบ (SLA ${sla.slaLabel})`, iso: (sla.deadlineMs ? new Date(sla.deadlineMs).toISOString() : null) as string | null, color: '#a855f7' },
        { label: 'งานเสร็จ 100%', iso: (sla.completedMs ? new Date(sla.completedMs).toISOString() : it.allTasksCompletedAt) as string | null, color: '#16a34a' },
        { label: 'ลูกค้าเปิด QR ตรวจรับ', iso: (it.qrOpenedAt || it.customerFirstScannedAt || it.qrGeneratedAt) as string | null, color: '#f59e0b' },
        { label: 'ตรวจรับ + ประเมิน', iso: (it.inspectionSubmittedAt || w?.satisfactionSurvey?.submittedAt || w?.completedAt) as string | null, color: '#059669' },
    ].filter((s) => !!s.iso);
    return { steps, sla };
};

const StarRow = ({ value, size = 14 }: { value: number; size?: number }) => {
    const n = Math.round(value || 0);
    return (
        <span style={{ display: 'inline-flex', gap: '1px' }}>
            {[1, 2, 3, 4, 5].map((i) => (
                <Star key={i} size={size} fill={i <= n ? '#f59e0b' : 'none'} style={{ stroke: i <= n ? '#f59e0b' : '#cbd5e1' }} />
            ))}
        </span>
    );
};

const Card = ({ children, style }: { children: any; style?: any }) => (
    <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '20px', padding: '22px 26px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)', marginBottom: '20px', ...style }}>
        {children}
    </div>
);

const SecTitle = ({ icon, color, bg, title, hint }: { icon: any; color: string; bg: string; title: string; hint?: string }) => (
    <div style={{ marginBottom: hint ? '16px' : '14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ width: 30, height: 30, borderRadius: 9, background: bg, color, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{icon}</span>
            <span style={{ fontSize: '1.15rem', fontWeight: 800, color: '#0f172a' }}>{title}</span>
        </div>
        {hint && <div style={{ fontSize: '0.8rem', color: '#94a3b8', fontWeight: 600, marginTop: '6px', marginLeft: '40px' }}>{hint}</div>}
    </div>
);

const CustomerSatisfactionReport = () => {
    const navigate = useNavigate();
    const { user } = useAuth();
    const { workOrders, projects, staff, loading } = useWorkOrders();
    const allowed = !!user && DIRECTOR_ROLES.includes(user.role);

    const getProjectName = (id: string) => projects.find((p: any) => p.id === id)?.name || id || 'ไม่ระบุโครงการ';
    const getForemanName = (id?: string | null) => (id ? (staff.find((s: any) => s.id === id)?.name || id) : 'ไม่ระบุ');

    const [woTypeFilter, setWoTypeFilter] = useState<'all' | WorkOrderType>('all');
    const [dimTab, setDimTab] = useState<'project' | 'foreman' | 'category'>('project');
    // S3 cross view: pick one of the 5 criteria, see which group is below average on it.
    const [crossDim, setCrossDim] = useState<string | null>(null);
    const [crossGroup, setCrossGroup] = useState<'project' | 'foreman'>('foreman');
    // Drill-down modal: a titled list of surveyed WOs (click a bar / KPI / month).
    const [drill, setDrill] = useState<{ title: string; wos: any[] } | null>(null);

    // Years that actually have a survey or a completed close — for the selector.
    const availableYears = useMemo(() => {
        const set = new Set<number>();
        workOrders.forEach((w: any) => {
            const y = yearOf(w?.satisfactionSurvey?.submittedAt) ?? yearOf(w?.completedAt);
            if (y) set.add(y);
        });
        const arr = [...set].sort((a, b) => b - a);
        return arr.length ? arr : [new Date().getFullYear()];
    }, [workOrders]);
    const [year, setYear] = useState<number>(availableYears[0]);

    const data = useMemo(() => {
        const scoped = woTypeFilter === 'all' ? workOrders : workOrders.filter((w: any) => w.type === woTypeFilter);

        // Surveyed = has a star survey submitted in the selected year.
        const surveyed = scoped.filter((w: any) => w?.satisfactionSurvey && yearOf(w.satisfactionSurvey.submittedAt) === year);
        // Closed = customer accepted (Complete) with completedAt in the selected year.
        const closed = scoped.filter((w: any) => w.status === 'Complete' && yearOf(w.completedAt) === year);
        // Reworked this year = had ≥1 customer send-back (task revision bumped), dated in year.
        const reworked = scoped.filter((w: any) => {
            if (!woWasReworked(w)) return false;
            const y = yearOf(w?.completedAt) ?? yearOf(w?.satisfactionSurvey?.submittedAt) ?? yearOf(w?.lastUpdate);
            return y === year;
        });

        const avgOf = (w: any): number => parseFloat(getSatisfactionAverage(w.satisfactionSurvey) || '0');
        const scores = surveyed.map(avgOf).filter((n) => n > 0);
        const overallAvg = scores.length ? scores.reduce((s, n) => s + n, 0) / scores.length : null;

        // Per-dimension average (numeric values only).
        const dimAvgs = SAT_DIMS.map((d) => {
            const vals = surveyed.map((w: any) => Number(w.satisfactionSurvey?.[d.key])).filter((n) => n > 0);
            return { ...d, avg: vals.length ? vals.reduce((s, n) => s + n, 0) / vals.length : null, n: vals.length };
        });

        // Throughput per month (ALL eligible WOs, not just surveyed): how many were DUE
        // (deadline falls in the month) vs DELIVERED (actually completed in the month).
        // computeJobSLA gives deadlineMs (วันนัด + SLA) and completedMs (ส่งจริง).
        const throughput = TH_MONTHS.map(() => ({ due: 0, delivered: 0 }));
        scoped.forEach((w: any) => {
            const sla = computeJobSLA(w);
            if (!sla.isEligible) return;
            if (sla.deadlineMs) { const d = new Date(sla.deadlineMs); if (d.getFullYear() === year) throughput[d.getMonth()].due++; }
            if (sla.completedMs) { const d = new Date(sla.completedMs); if (d.getFullYear() === year) throughput[d.getMonth()].delivered++; }
        });

        // Monthly trend: surveyed avg + count, reworked count, and due/delivered, per month.
        const monthly = TH_MONTHS.map((label, m) => {
            const sv = surveyed.filter((w: any) => new Date(w.satisfactionSurvey.submittedAt).getMonth() === m);
            const vals = sv.map(avgOf).filter((n) => n > 0);
            const rw = reworked.filter((w: any) => {
                const iso = w?.completedAt || w?.satisfactionSurvey?.submittedAt || w?.lastUpdate;
                return iso && new Date(iso).getMonth() === m;
            }).length;
            return { m, label, avg: vals.length ? vals.reduce((s, n) => s + n, 0) / vals.length : null, count: sv.length, reject: rw, due: throughput[m].due, delivered: throughput[m].delivered };
        });

        // Group helper: key → {sum, count}.
        const groupAvg = (keyOf: (w: any) => string, nameOf: (k: string) => string) => {
            const g: Record<string, { sum: number; count: number }> = {};
            surveyed.forEach((w: any) => {
                const a = avgOf(w);
                if (a <= 0) return;
                const k = keyOf(w);
                if (!g[k]) g[k] = { sum: 0, count: 0 };
                g[k].sum += a; g[k].count++;
            });
            return Object.entries(g)
                .map(([k, v]) => ({ key: k, name: nameOf(k), avg: v.sum / v.count, count: v.count }))
                .sort((a, b) => b.avg - a.avg);
        };

        const byProject = groupAvg((w) => w.projectId || 'unknown', (k) => getProjectName(k));
        const byForeman = groupAvg((w) => primaryForemanId(w) || 'unknown', (k) => getForemanName(k));

        // Category: a WO's single CSAT is attributed to each distinct category it holds.
        const catG: Record<string, { sum: number; count: number }> = {};
        surveyed.forEach((w: any) => {
            const a = avgOf(w);
            if (a <= 0) return;
            const names = [...new Set((w.categories || []).map((c: any) => c.name || c.catName).filter(Boolean))] as string[];
            names.forEach((nm) => {
                if (!catG[nm]) catG[nm] = { sum: 0, count: 0 };
                catG[nm].sum += a; catG[nm].count++;
            });
        });
        const byCategory = Object.entries(catG)
            .map(([nm, v]) => ({ key: nm, name: nm, avg: v.sum / v.count, count: v.count }))
            .sort((a, b) => b.avg - a.avg);

        // Comments (wo.notes) from surveyed WOs.
        const comments = surveyed
            .filter((w: any) => (w.notes || '').trim())
            .map((w: any) => ({ id: w.id, project: getProjectName(w.projectId), location: w.locationName || '', avg: avgOf(w), note: (w.notes || '').trim() }))
            .sort((a, b) => b.avg - a.avg);

        // Reject voices: reworked WOs → their tasks' rejectReason free text.
        const rejectVoices: { id: string; project: string; location: string; reason: string }[] = [];
        reworked.forEach((w: any) => {
            (w.categories || []).forEach((c: any) => (c.tasks || []).forEach((t: any) => {
                const r = (t.rejectReason || '').trim();
                if (r) rejectVoices.push({ id: w.id, project: getProjectName(w.projectId), location: w.locationName || '', reason: r });
            }));
        });

        const singleRound = closed.filter((w: any) => !woWasReworked(w)).length;
        const passPct = closed.length ? Math.round((singleRound / closed.length) * 100) : null;
        const rejectPct = closed.length ? Math.round((reworked.length / Math.max(closed.length, 1)) * 100) : null;

        // ── Halo diagnostics for the 5-criteria chart ────────────────────────────
        // How much do customers actually differentiate the 5 criteria? If 5 scores
        // are identical within a survey → halo (no criterion-level signal). We measure
        // the flat-rate, the best-minus-worst gap, and — among surveys that DID vary —
        // which criterion got docked (strict min) most often (the real weakness signal).
        let flatN = 0, haloBase = 0, nonFlatN = 0;
        const docked: Record<string, number> = Object.fromEntries(SAT_DIMS.map((d) => [d.key, 0]));
        surveyed.forEach((w: any) => {
            const s = w.satisfactionSurvey || {};
            const vals = SAT_DIMS.map((d) => ({ key: d.key, v: Number(s[d.key]) })).filter((x) => x.v > 0);
            if (vals.length === 0) return;
            haloBase++;
            const mn = Math.min(...vals.map((x) => x.v)), mx = Math.max(...vals.map((x) => x.v));
            if (mn === mx) { flatN++; return; }
            nonFlatN++;
            vals.forEach((x) => { if (x.v === mn) docked[x.key]++; });
        });
        const haloPct = haloBase ? Math.round((flatN / haloBase) * 100) : null;
        const meansOnly = dimAvgs.map((d) => d.avg).filter((v): v is number => v != null);
        const critGap = meansOnly.length ? Math.max(...meansOnly) - Math.min(...meansOnly) : null;
        const deHalo = SAT_DIMS.map((d) => ({ ...d, docked: docked[d.key] })).sort((a, b) => b.docked - a.docked);

        // ── Criterion × group cross matrix ───────────────────────────────────────
        // For each criterion, average THAT criterion per project and per foreman.
        // Between-survey variation is real (unlike within-survey), so this reveals
        // which group is weak on a specific criterion — what a filter can actually show.
        const critCross: Record<string, { overall: number | null; project: any[]; foreman: any[] }> = {};
        SAT_DIMS.forEach((dim) => {
            const byP: Record<string, { sum: number; n: number; name: string }> = {};
            const byF: Record<string, { sum: number; n: number; name: string }> = {};
            surveyed.forEach((w: any) => {
                const v = Number(w.satisfactionSurvey?.[dim.key]);
                if (!(v > 0)) return;
                const pk = w.projectId || 'unknown';
                if (!byP[pk]) byP[pk] = { sum: 0, n: 0, name: getProjectName(pk) };
                byP[pk].sum += v; byP[pk].n++;
                const fk = primaryForemanId(w) || 'unknown';
                if (!byF[fk]) byF[fk] = { sum: 0, n: 0, name: getForemanName(fk) };
                byF[fk].sum += v; byF[fk].n++;
            });
            const toArr = (g: Record<string, { sum: number; n: number; name: string }>) =>
                Object.entries(g).map(([k, v]) => ({ key: k, name: v.name, avg: v.sum / v.n, n: v.n })).sort((a, b) => a.avg - b.avg);
            const om = dimAvgs.find((d) => d.key === dim.key)?.avg ?? null;
            critCross[dim.key] = { overall: om, project: toArr(byP), foreman: toArr(byF) };
        });

        return {
            surveyed, closed, reworked, overallAvg, dimAvgs, monthly,
            byProject, byForeman, byCategory, comments, rejectVoices,
            passPct, rejectPct, singleRound,
            haloPct, critGap, deHalo, nonFlatN, critCross,
        };
    }, [workOrders, projects, staff, year, woTypeFilter]);

    const dimRows = dimTab === 'project' ? data.byProject : dimTab === 'foreman' ? data.byForeman : data.byCategory;

    const openWos = (title: string, wos: any[]) => { if (wos.length) setDrill({ title, wos }); };
    const openDim = (r: any) => {
        const wos = dimTab === 'project' ? data.surveyed.filter((w: any) => (w.projectId || 'unknown') === r.key)
            : dimTab === 'foreman' ? data.surveyed.filter((w: any) => (primaryForemanId(w) || 'unknown') === r.key)
            : data.surveyed.filter((w: any) => (w.categories || []).some((c: any) => (c.name || c.catName) === r.key));
        openWos(`${r.name} · ⭐ ${r.avg.toFixed(1)} (${r.count} ใบ)`, wos);
    };
    const openMonth = (m: any) => openWos(`${m.label} ${year + 543} · ${m.count} ใบประเมิน`,
        data.surveyed.filter((w: any) => new Date(w.satisfactionSurvey.submittedAt).getMonth() === m.m));
    // S3 cross view: click a group → its surveyed WOs for the chosen criterion.
    const openCross = (critLabel: string, g: any) => openWos(
        `${g.name} · ${critLabel} ${g.avg.toFixed(2)} (${g.n} ใบ)`,
        data.surveyed.filter((w: any) => (crossGroup === 'project' ? (w.projectId || 'unknown') : (primaryForemanId(w) || 'unknown')) === g.key));

    const handleExcel = () => {
        const dash = (v: number | null, d = 2) => (v == null ? '—' : v.toFixed(d));
        exportSatisfactionExcel({
            year,
            summary: [
                { 'ตัวชี้วัด': 'ปี', 'ค่า': year },
                { 'ตัวชี้วัด': 'ดาวเฉลี่ยรวม (เต็ม 5)', 'ค่า': dash(data.overallAvg) },
                { 'ตัวชี้วัด': 'จำนวนใบงานที่ลูกค้าประเมิน', 'ค่า': data.surveyed.length },
                { 'ตัวชี้วัด': 'ใบงานที่ปิด (ลูกค้ารับมอบ)', 'ค่า': data.closed.length },
                { 'ตัวชี้วัด': 'ผ่านรับมอบรอบเดียว (%)', 'ค่า': data.passPct == null ? '—' : data.passPct },
                { 'ตัวชี้วัด': 'ใบงานที่เคยถูกตีกลับ', 'ค่า': data.reworked.length },
            ],
            dims: data.dimAvgs.map((d) => ({ 'หัวข้อ': d.label, 'คะแนนเฉลี่ย': dash(d.avg), 'จำนวนที่ให้คะแนน': d.n })),
            monthly: data.monthly.map((m) => ({ 'เดือน': m.label, 'ดาวเฉลี่ย': dash(m.avg), 'จำนวนประเมิน': m.count, 'ตีกลับ': m.reject })),
            byProject: data.byProject.map((p) => ({ 'โครงการ': p.name, 'ดาวเฉลี่ย': dash(p.avg), 'จำนวนประเมิน': p.count })),
            byForeman: data.byForeman.map((f) => ({ 'โฟร์แมน': f.name, 'ดาวเฉลี่ย': dash(f.avg), 'จำนวนประเมิน': f.count })),
            surveyedRows: data.surveyed.map((w: any) => {
                const row: Record<string, any> = {
                    'รหัสใบงาน': w.id, 'โครงการ': getProjectName(w.projectId), 'ยูนิต/ห้อง': w.locationName || '',
                    'โฟร์แมน': getForemanName(primaryForemanId(w)),
                };
                SAT_DIMS.forEach((d) => { row[d.label] = Number(w.satisfactionSurvey?.[d.key]) || ''; });
                row['เฉลี่ย'] = getSatisfactionAverage(w.satisfactionSurvey) || '';
                row['ผู้ประเมิน'] = w.satisfactionSurvey?.respondentName || w.reporterName || '';
                row['วันประเมิน'] = fmtThaiDate(w.satisfactionSurvey?.submittedAt);
                row['ความคิดเห็น'] = (w.notes || '').trim();
                return row;
            }),
        });
    };

    if (!allowed) {
        return (
            <div style={{ padding: '4rem 2rem', textAlign: 'center', color: '#64748b' }}>
                <ShieldAlert size={48} style={{ color: '#f59e0b', marginBottom: '1rem' }} />
                <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#0f172a' }}>หน้านี้สำหรับผู้บริหาร / แอดมินเท่านั้น</div>
                <button onClick={() => navigate('/dashboard')} style={{ marginTop: '1.5rem', padding: '0.6rem 1.25rem', borderRadius: '12px', border: '1px solid #e2e8f0', background: '#fff', color: '#4f46e5', fontWeight: 700, cursor: 'pointer' }}>กลับหน้าภาพรวมระบบ</button>
            </div>
        );
    }
    if (loading) {
        return <div style={{ padding: '4rem 2rem', textAlign: 'center', color: '#64748b', fontWeight: 700, fontSize: '1.1rem' }}>กำลังเตรียมข้อมูลความพึงพอใจ ...</div>;
    }

    const overall = data.overallAvg;
    // Honest trend: compare the FIRST month that actually has data to the LAST — and
    // name those real months, so a report with data only from ส.ค. never claims "ม.ค.".
    const trend = (() => {
        const withVal = data.monthly.filter((m: any) => m.avg != null);
        if (withVal.length < 2) return null;
        const first = withVal[0], last = withVal[withVal.length - 1];
        return { delta: last.avg! - first.avg!, firstLabel: first.label, lastLabel: last.label };
    })();

    return (
        <div className="csat-print" style={{ width: '100%', paddingBottom: '3rem' }}>
            <style>{`
                @media print {
                    body * { visibility: hidden !important; }
                    .csat-print, .csat-print * { visibility: visible !important; }
                    .csat-print { position: absolute; left: 0; top: 0; width: 100%; padding: 0 !important; }
                    .no-print { display: none !important; }
                    .csat-print .card-break { break-inside: avoid; }
                }
            `}</style>

            {drill && <CsatDrillModal title={drill.title} wos={drill.wos} onClose={() => setDrill(null)} getForemanName={getForemanName} />}

            {/* Header */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: '1.25rem', marginBottom: '1.5rem', borderBottom: '1px solid #e2e8f0' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                    <div style={{ background: '#fef3c7', color: '#d97706', width: '52px', height: '52px', borderRadius: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <Star size={28} fill="#f59e0b" style={{ stroke: 'none' }} />
                    </div>
                    <div>
                        <div className="no-print" style={{ fontSize: '0.8rem', color: '#94a3b8', fontWeight: 700, marginBottom: '2px', cursor: 'pointer' }} onClick={() => navigate('/director')}>
                            <ArrowLeft size={13} style={{ verticalAlign: '-2px' }} /> แดชบอร์ด ผอ.
                        </div>
                        <h1 style={{ margin: 0, fontSize: '1.9rem', fontWeight: 900, color: '#0f172a', letterSpacing: '-0.02em' }}>ความพึงพอใจลูกค้า — สรุปประจำปี {year + 543}</h1>
                        <p style={{ margin: '4px 0 0 0', fontSize: '0.98rem', color: '#64748b', fontWeight: 600 }}>ภาพรวมเสียงลูกค้าจากการรับมอบงาน เพื่อวางกลยุทธ์บริการ</p>
                    </div>
                </div>
                <div className="no-print" style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <select value={year} onChange={(e) => setYear(Number(e.target.value))} style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '10px 14px', fontWeight: 700, fontSize: '0.9rem', color: '#0f172a', cursor: 'pointer', fontFamily: 'inherit' }}>
                        {availableYears.map((y) => <option key={y} value={y}>ปี {y + 543}</option>)}
                    </select>
                    <button onClick={handleExcel} style={{ borderRadius: '12px', padding: '10px 16px', fontWeight: 700, fontSize: '0.88rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', fontFamily: 'inherit' }}><Download size={16} /> Excel</button>
                    <button onClick={() => window.print()} style={{ borderRadius: '12px', padding: '10px 16px', fontWeight: 700, fontSize: '0.88rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', background: '#eef2ff', color: '#4f46e5', border: '1px solid #c7d2fe', fontFamily: 'inherit' }}><Printer size={16} /> PDF</button>
                </div>
            </div>

            {/* Type filter */}
            <div className="no-print" style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '1.5rem' }}>
                <span style={{ fontSize: '0.8rem', fontWeight: 700, color: '#64748b' }}>ประเภทงาน:</span>
                <div style={{ display: 'inline-flex', background: '#f1f5f9', borderRadius: '10px', padding: '3px' }}>
                    {([{ v: 'all', t: 'ทั้งหมด' }, { v: 'AfterSale', t: 'หลังขาย' }, { v: 'PreHandover', t: 'ก่อนโอน' }] as const).map((b) => (
                        <button key={b.v} onClick={() => setWoTypeFilter(b.v)} style={{ border: 'none', cursor: 'pointer', borderRadius: '8px', padding: '6px 16px', fontSize: '0.8rem', fontWeight: 800, fontFamily: 'inherit', background: woTypeFilter === b.v ? '#4f46e5' : 'transparent', color: woTypeFilter === b.v ? '#fff' : '#64748b' }}>{b.t}</button>
                    ))}
                </div>
            </div>

            {/* KPI row */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '16px', marginBottom: '20px' }} className="card-break">
                <Kpi label="⭐ ดาวเฉลี่ยรวม (5 หัวข้อ)" big={overall == null ? '—' : overall.toFixed(1)} unit={overall == null ? '' : '/ 5.0'}
                     foot={trend == null ? `${data.surveyed.length} ใบที่ประเมิน` : `${trend.delta >= 0 ? '▲ +' : '▼ '}${trend.delta.toFixed(1)} (${trend.firstLabel}→${trend.lastLabel})`}
                     footColor={trend == null ? '#94a3b8' : trend.delta >= 0 ? '#059669' : '#dc2626'} />
                <Kpi label="📝 ใบงานที่ลูกค้าประเมิน" big={String(data.surveyed.length)} unit="ใบ" foot={`จาก ${data.closed.length} ใบที่ปิดงานทั้งปี`} footColor="#94a3b8" onClick={() => openWos('ใบงานที่ลูกค้าประเมินทั้งหมด', data.surveyed)} />
                <Kpi label="✅ ผ่านรับมอบรอบเดียว" big={data.passPct == null ? '—' : String(data.passPct)} unit={data.passPct == null ? '' : '%'} foot={`${data.singleRound} ใบรับมอบจบในรอบแรก`} footColor="#059669" />
                <Kpi label="↩️ เคยถูกตีกลับ (สั่งแก้)" big={String(data.reworked.length)} unit="ใบ" foot={data.rejectPct == null ? 'ยังไม่มีข้อมูล' : `≈ ${data.rejectPct}% ของงานที่ปิด`} footColor="#dc2626" onClick={() => openWos('ใบงานที่เคยถูกตีกลับ', data.reworked)} />
            </div>

            {/* S2 — monthly trend */}
            <Card style={{}}>
                <div className="card-break">
                <SecTitle icon={<TrendingUp size={17} />} color="#2563eb" bg="#dbeafe" title="เทรนด์รายเดือน (ทิศทางทั้งปี)" hint="เส้น = ดาวเฉลี่ย (แกนซ้าย) · แท่ง = ครบกำหนดส่งมอบ / ส่งจริง ต่อเดือน (แกนขวา)" />
                <MonthlyChart monthly={data.monthly} onMonth={openMonth} />
                <div style={{ background: '#f8fafc', border: '1px dashed #cbd5e1', borderRadius: '10px', padding: '9px 14px', fontSize: '0.76rem', color: '#64748b', fontWeight: 600, marginTop: '10px', lineHeight: 1.5 }}>
                    💡 <b>เลขแดง = ส่งหลุด</b> (ส่งจริง &lt; ครบกำหนด) · เส้นดาวนับเฉพาะงานรับมอบผ่าน แท่งนับงานทั้งหมด
                </div>
                </div>
            </Card>

            {/* S3 — 5 criteria */}
            <Card>
                <div className="card-break">
                <SecTitle icon={<Star size={17} />} color="#d97706" bg="#fef3c7" title="จุดแข็ง–จุดอ่อน ราย 5 หัวข้อ" hint="ดาวแยกหัวข้อแทบไม่ต่าง (halo) — เจาะความต่างข้ามกลุ่ม + จุดที่ลูกค้าหักจริง" />
                {data.dimAvgs.every((d) => d.avg == null) ? (
                    <Empty />
                ) : (() => {
                    const lowKey = [...data.dimAvgs].filter((d) => d.avg != null).sort((a, b) => (a.avg || 0) - (b.avg || 0))[0]?.key;
                    const xKey = crossDim || lowKey || SAT_DIMS[0].key;
                    const xLabel = SAT_DIMS.find((d) => d.key === xKey)?.label || '';
                    const xC = data.critCross[xKey] || { overall: null, project: [], foreman: [] };
                    const xGroups = crossGroup === 'project' ? xC.project : xC.foreman;
                    const flatish = data.critGap != null && data.critGap < 0.15;
                    return (
                        <>
                            {/* Block 1 — 5 criteria bars (2 decimals), click to drill into block 2 */}
                            {[...data.dimAvgs].sort((a, b) => (b.avg || 0) - (a.avg || 0)).map((d) => {
                                const active = d.key === xKey;
                                return (
                                    <div key={d.key} onClick={() => setCrossDim(d.key)} title="คลิกเพื่อเจาะหัวข้อนี้ข้ามกลุ่มด้านล่าง"
                                        style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '11px', cursor: 'pointer', borderRadius: '8px', padding: '3px 6px', background: active ? '#fffbeb' : 'transparent', border: '1px solid ' + (active ? '#fde68a' : 'transparent') }}>
                                        <span style={{ width: '220px', fontSize: '0.9rem', fontWeight: 600, color: '#334155', flexShrink: 0 }}>{d.label}{active ? ' 🔎' : ''}</span>
                                        <div style={{ flex: 1, height: '22px', background: '#f1f5f9', borderRadius: '8px', overflow: 'hidden' }}>
                                            <div style={{ height: '100%', borderRadius: '8px', width: `${((d.avg || 0) / 5) * 100}%`, background: scoreColor(d.avg || 0) }} />
                                        </div>
                                        <span style={{ width: '52px', textAlign: 'right', fontWeight: 800, fontSize: '0.9rem', color: scoreColor(d.avg || 0), flexShrink: 0 }}>{d.avg == null ? '—' : d.avg.toFixed(2)}</span>
                                    </div>
                                );
                            })}
                            {/* Honesty chip: how little the criteria differ */}
                            <div style={{ background: flatish ? '#fff7ed' : '#f0fdf4', border: '1px solid ' + (flatish ? '#fed7aa' : '#bbf7d0'), borderRadius: '12px', padding: '11px 16px', fontSize: '0.82rem', color: flatish ? '#9a3412' : '#166534', fontWeight: 600, marginTop: '6px', lineHeight: 1.5 }}>
                                {flatish ? '⚠️ ' : '✓ '}ช่องว่างสูงสุด−ต่ำสุด <b>{data.critGap == null ? '—' : data.critGap.toFixed(2)}</b> ดาว · <b>{data.haloPct ?? '—'}%</b> ให้ 5 หัวข้อเท่ากัน (halo){flatish ? <> — <b>แยกจุดอ่อนรายหัวข้อไม่ได้ ใช้มุมด้านล่าง</b></> : null}
                            </div>

                            {/* Block 2 — criterion × group: who is below average on the chosen criterion */}
                            <div style={{ marginTop: '20px', paddingTop: '18px', borderTop: '1px dashed #e2e8f0' }}>
                                <div style={{ fontSize: '0.9rem', fontWeight: 800, color: '#334155', marginBottom: '3px' }}>🔎 เจาะหัวข้อ “{xLabel}” — ใครต่ำกว่าค่าเฉลี่ย</div>
                                <div style={{ fontSize: '0.76rem', color: '#94a3b8', fontWeight: 600, marginBottom: '10px' }}>คลิกหัวข้อด้านบนเพื่อเปลี่ยน · เส้น = ค่าเฉลี่ยรวมของหัวข้อนี้ ({xC.overall == null ? '—' : xC.overall.toFixed(2)}) · แดง = ต่ำกว่าเฉลี่ย</div>
                                <div className="no-print" style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
                                    {([{ v: 'foreman', t: 'รายโฟร์แมน' }, { v: 'project', t: 'รายโครงการ' }] as const).map((b) => (
                                        <button key={b.v} onClick={() => setCrossGroup(b.v)} style={{ padding: '6px 14px', borderRadius: '9px', fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer', fontFamily: 'inherit', border: '1px solid ' + (crossGroup === b.v ? '#fcd34d' : 'transparent'), background: crossGroup === b.v ? '#fffbeb' : '#f8fafc', color: crossGroup === b.v ? '#b45309' : '#94a3b8' }}>{b.t}</button>
                                    ))}
                                </div>
                                {xGroups.length === 0 ? <Empty /> : xGroups.slice(0, 8).map((g: any) => {
                                    const below = xC.overall != null && g.avg < xC.overall - 0.001;
                                    return (
                                        <div key={g.key} onClick={() => openCross(xLabel, g)} title="คลิกดูรายใบงาน" style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '10px', cursor: 'pointer', borderRadius: '8px', padding: '2px 4px' }}
                                            onMouseOver={(e) => (e.currentTarget.style.background = '#f8fafc')} onMouseOut={(e) => (e.currentTarget.style.background = 'transparent')}>
                                            <span style={{ width: '150px', fontSize: '0.84rem', fontWeight: 600, color: '#334155', flexShrink: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{g.name}</span>
                                            <div style={{ position: 'relative', flex: 1, height: '20px', background: '#f1f5f9', borderRadius: '8px', overflow: 'hidden' }}>
                                                <div style={{ height: '100%', borderRadius: '8px', width: `${(g.avg / 5) * 100}%`, background: below ? '#f87171' : '#34d399' }} />
                                                {xC.overall != null ? <div style={{ position: 'absolute', top: 0, bottom: 0, left: `${(xC.overall / 5) * 100}%`, width: '2px', background: '#475569' }} /> : null}
                                            </div>
                                            <span style={{ width: '96px', textAlign: 'right', fontSize: '0.78rem', fontWeight: 700, color: below ? '#dc2626' : '#059669', flexShrink: 0 }}>{g.avg.toFixed(2)} · {g.n} ใบ</span>
                                        </div>
                                    );
                                })}
                            </div>

                            {/* Block 3 — de-halo: among customers who DID differentiate, which criterion got docked */}
                            <div style={{ marginTop: '18px', paddingTop: '16px', borderTop: '1px dashed #e2e8f0' }}>
                                <div style={{ fontSize: '0.9rem', fontWeight: 800, color: '#334155', marginBottom: '3px' }}>🎯 จุดที่ลูกค้า “หักจริง”</div>
                                {data.nonFlatN === 0 ? (
                                    <div style={{ fontSize: '0.82rem', color: '#94a3b8', fontWeight: 600 }}>ลูกค้าทุกคนให้ 5 หัวข้อเท่ากัน — ไม่มีสัญญาณแยกหัวข้อในปีนี้</div>
                                ) : (
                                    <>
                                        <div style={{ fontSize: '0.76rem', color: '#94a3b8', fontWeight: 600, marginBottom: '10px' }}>จาก {data.nonFlatN} ใบที่ลูกค้าให้คะแนนต่างกัน — หัวข้อที่ถูกให้คะแนนต่ำสุดในใบ บ่อยที่สุด</div>
                                        {data.deHalo.filter((d: any) => d.docked > 0).map((d: any) => (
                                            <div key={d.key} style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '8px' }}>
                                                <span style={{ width: '220px', fontSize: '0.84rem', fontWeight: 600, color: '#334155', flexShrink: 0 }}>{d.label}</span>
                                                <div style={{ flex: 1, height: '16px', background: '#f1f5f9', borderRadius: '7px', overflow: 'hidden' }}>
                                                    <div style={{ height: '100%', borderRadius: '7px', width: `${(d.docked / data.nonFlatN) * 100}%`, background: '#fb7185' }} />
                                                </div>
                                                <span style={{ width: '96px', textAlign: 'right', fontSize: '0.78rem', fontWeight: 700, color: '#e11d48', flexShrink: 0 }}>โดนหัก {d.docked} ใบ</span>
                                            </div>
                                        ))}
                                    </>
                                )}
                            </div>
                        </>
                    );
                })()}
                </div>
            </Card>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '20px' }}>
                {/* S4 — by dimension */}
                <Card>
                    <div className="card-break">
                    <SecTitle icon={<Building2 size={17} />} color="#7c3aed" bg="#ede9fe" title="ตัดตามมิติ" hint="ดูราย โครงการ / โฟร์แมน / หมวดงาน" />
                    <div className="no-print" style={{ display: 'flex', gap: '8px', marginBottom: '16px' }}>
                        {([{ v: 'project', t: 'โครงการ' }, { v: 'foreman', t: 'โฟร์แมน' }, { v: 'category', t: 'หมวดงาน' }] as const).map((b) => (
                            <button key={b.v} onClick={() => setDimTab(b.v)} style={{ padding: '7px 16px', borderRadius: '10px', fontWeight: 700, fontSize: '0.85rem', cursor: 'pointer', fontFamily: 'inherit', border: '1px solid ' + (dimTab === b.v ? '#c7d2fe' : 'transparent'), background: dimTab === b.v ? '#eef2ff' : '#f8fafc', color: dimTab === b.v ? '#4f46e5' : '#94a3b8' }}>{b.t}</button>
                        ))}
                    </div>
                    {dimRows.length === 0 ? <Empty /> : dimRows.slice(0, 10).map((r) => (
                        <div key={r.key} onClick={() => openDim(r)} title="คลิกดูรายใบงาน" style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px', cursor: 'pointer', borderRadius: '8px', padding: '2px 4px', transition: 'background 0.15s' }}
                            onMouseOver={(e) => (e.currentTarget.style.background = '#f8fafc')} onMouseOut={(e) => (e.currentTarget.style.background = 'transparent')}>
                            <span style={{ width: '150px', fontSize: '0.85rem', fontWeight: 600, color: '#334155', flexShrink: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
                            <div style={{ flex: 1, height: '20px', background: '#f1f5f9', borderRadius: '8px', overflow: 'hidden' }}>
                                <div style={{ height: '100%', borderRadius: '8px', width: `${(r.avg / 5) * 100}%`, background: scoreColor(r.avg) }} />
                            </div>
                            <span style={{ width: '92px', textAlign: 'right', fontSize: '0.78rem', color: '#94a3b8', fontWeight: 600, flexShrink: 0 }}>{r.avg.toFixed(1)} · {r.count} ใบ</span>
                        </div>
                    ))}
                    </div>
                </Card>

                {/* S5 — voice of unhappy */}
                <Card>
                    <div className="card-break">
                    <SecTitle icon={<MessageSquareWarning size={17} />} color="#dc2626" bg="#fee2e2" title="เสียงฝั่งไม่พอใจ" hint="เหตุผลที่ลูกค้าตีกลับ (คำพูดจริงจากลูกค้า)" />
                    {data.rejectVoices.length > 0 ? (
                        data.rejectVoices.slice(0, 6).map((r, i) => (
                            <div key={'rj' + i} style={{ background: '#fef2f2', borderLeft: '3px solid #f87171', borderRadius: '0 10px 10px 0', padding: '10px 14px', fontSize: '0.84rem', color: '#991b1b', marginBottom: '8px' }}>
                                <div style={{ fontWeight: 700, fontSize: '0.72rem', color: '#b91c1c', marginBottom: '2px' }}>↩️ ตีกลับ · {r.project}{r.location ? ` · ${r.location}` : ''}</div>
                                “{r.reason}”
                            </div>
                        ))
                    ) : (
                        <Empty text="ปีนี้ไม่มีงานที่ลูกค้าตีกลับ 👍" />
                    )}
                    </div>
                </Card>
            </div>

            <div style={{ textAlign: 'center', color: '#94a3b8', fontSize: '0.78rem', padding: '6px 0 20px' }}>
                รายงานจากระบบ After-Sale · ปี {year + 543} · ข้อมูล ณ {fmtThaiDate(new Date().toISOString())}
            </div>
        </div>
    );
};

const Kpi = ({ label, big, unit, foot, footColor, onClick }: { label: string; big: string; unit?: string; foot: string; footColor: string; onClick?: () => void }) => (
    <div onClick={onClick} style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '18px', padding: '20px 22px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)', cursor: onClick ? 'pointer' : 'default', transition: 'transform 0.15s, box-shadow 0.15s' }}
        onMouseOver={(e) => { if (onClick) { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = '0 12px 20px -6px rgba(0,0,0,0.12)'; } }}
        onMouseOut={(e) => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.boxShadow = '0 1px 3px rgba(0,0,0,0.04)'; }}>
        <div style={{ fontSize: '0.82rem', color: '#64748b', fontWeight: 600, marginBottom: '8px' }}>{label}</div>
        <div style={{ fontSize: '2.1rem', fontWeight: 800, letterSpacing: '-0.02em', lineHeight: 1, color: '#0f172a' }}>{big} {unit && <span style={{ fontSize: '0.95rem', fontWeight: 600, color: '#94a3b8' }}>{unit}</span>}</div>
        <div style={{ fontSize: '0.78rem', fontWeight: 600, marginTop: '8px', color: footColor }}>{foot}{onClick ? ' ›' : ''}</div>
    </div>
);

const Empty = ({ text = 'ยังไม่มีข้อมูลในปีนี้' }: { text?: string }) => (
    <div style={{ padding: '2rem', textAlign: 'center', color: '#94a3b8', fontWeight: 600, fontSize: '0.9rem' }}>{text}</div>
);

// Drill-down: a clicked bar / KPI / month opens the list of surveyed WOs behind it,
// each expandable to its 5-criteria star breakdown (+ reject reason when reworked).
const CsatDrillModal = ({ title, wos, onClose, getForemanName }: { title: string; wos: any[]; onClose: () => void; getForemanName: (id?: string | null) => string }) => {
    const [open, setOpen] = useState<string | null>(wos.length === 1 ? wos[0].id : null);
    const [lightbox, setLightbox] = useState<string | null>(null);
    const [showDetail, setShowDetail] = useState<Record<string, boolean>>({});
    // Before/after photos per expanded WO, lazy-fetched on open. "before" = task.beforePhotoUrl;
    // "after" = the last site photo of the task's completion report (progress 100%).
    type Pair = { taskName: string; before: string | null; after: string | null };
    const [photoMap, setPhotoMap] = useState<Record<string, Pair[]>>({});
    const [loadingPhotos, setLoadingPhotos] = useState<Record<string, boolean>>({});
    const avg = (w: any) => parseFloat(getSatisfactionAverage(w.satisfactionSurvey) || '0');
    const rejectReasons = (w: any): string[] => {
        const out: string[] = [];
        (w.categories || []).forEach((c: any) => (c.tasks || []).forEach((t: any) => { const r = (t.rejectReason || '').trim(); if (r) out.push(r); }));
        return out;
    };

    useEffect(() => {
        const wid = open;
        if (!wid || photoMap[wid] || loadingPhotos[wid]) return;
        const w = wos.find((x) => x.id === wid);
        if (!w) return;
        setLoadingPhotos((p) => ({ ...p, [wid]: true }));
        (async () => {
            const pairs: Pair[] = [];
            try {
                for (const c of (w.categories || [])) {
                    for (const t of (c.tasks || [])) {
                        const subtaskId = getSubtaskId(t.id);
                        const rev = t.currentRevision || 'rev00';
                        let after: string | null = null;
                        try {
                            const snap = await getDocs(collection(db, 'workOrders', w.id, 'categories', c.id, 'tasks', t.id, 'subtasks', subtaskId, 'revisions', rev, 'dailyReports'));
                            const reports = snap.docs.map((d) => d.data() as any).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
                            const done = reports.find((r) => r.progress === 100 || r.dailyProgress === 100);
                            after = (done && getPhotoFromReport(done)) || (reports.length ? getPhotoFromReport(reports[reports.length - 1]) : null);
                        } catch { /* revision/report may not exist — fall back below */ }
                        if (!after) after = t.afterPhotoUrl || null;
                        const before = t.beforePhotoUrl || null;
                        if (before || after) pairs.push({ taskName: t.taskName || t.name || '', before, after });
                    }
                }
            } catch { /* ignore — show "no photos" */ }
            setPhotoMap((p) => ({ ...p, [wid]: pairs }));
            setLoadingPhotos((p) => ({ ...p, [wid]: false }));
        })();
    }, [open]);
    return (
        <>
        <div className="no-print" onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
            <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: '680px', maxHeight: '82vh', display: 'flex', flexDirection: 'column', background: '#fff', borderRadius: '20px', overflow: 'hidden', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.35)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '1.1rem 1.4rem', borderBottom: '1px solid #f1f5f9' }}>
                    <div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 900, color: '#0f172a' }}>{title}</div>
                        <div style={{ fontSize: '0.75rem', color: '#94a3b8', fontWeight: 600 }}>{wos.length} ใบงาน · คลิกแต่ละใบเพื่อดูคะแนน 5 หัวข้อ</div>
                    </div>
                    <button onClick={onClose} aria-label="ปิด" style={{ border: 'none', background: '#f1f5f9', borderRadius: '10px', width: '36px', height: '36px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#64748b', flexShrink: 0 }}><X size={18} /></button>
                </div>
                <div style={{ overflowY: 'auto', padding: '0.5rem 0.9rem 1rem' }}>
                    {[...wos].sort((a, b) => avg(b) - avg(a)).map((w) => {
                        const a = avg(w);
                        const isOpen = open === w.id;
                        const rr = rejectReasons(w);
                        return (
                            <div key={w.id} style={{ border: '1px solid #e2e8f0', borderRadius: '12px', marginTop: '8px', overflow: 'hidden' }}>
                                <div onClick={() => setOpen(isOpen ? null : w.id)} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 14px', cursor: 'pointer', background: isOpen ? '#f8fafc' : '#fff' }}>
                                    <span style={{ fontSize: '0.8rem', fontWeight: 900, color: '#334155' }}>{w.id}</span>
                                    {w.locationName && <span style={{ fontSize: '0.74rem', color: '#94a3b8', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>· {w.locationName}</span>}
                                    {rr.length > 0 && <span style={{ fontSize: '0.64rem', fontWeight: 800, color: '#b91c1c', background: '#fef2f2', borderRadius: '6px', padding: '2px 6px' }}>เคยตีกลับ</span>}
                                    <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                                        <StarRow value={a} size={13} />
                                        <span style={{ fontSize: '0.86rem', fontWeight: 900, color: scoreColor(a) }}>{a.toFixed(1)}</span>
                                    </span>
                                </div>
                                {isOpen && (
                                    <div style={{ padding: '6px 14px 12px', background: '#fafbfc', borderTop: '1px solid #f1f5f9' }}>
                                        {SAT_DIMS.map((d) => {
                                            const v = Number(w.satisfactionSurvey?.[d.key]);
                                            if (!v) return null;
                                            return (
                                                <div key={d.key} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '4px 0' }}>
                                                    <span style={{ flex: 1, fontSize: '0.8rem', color: '#334155', fontWeight: 600 }}>{d.label}</span>
                                                    <StarRow value={v} /><span style={{ fontSize: '0.74rem', fontWeight: 800, color: '#334155', width: '26px', textAlign: 'right' }}>{v.toFixed(1)}</span>
                                                </div>
                                            );
                                        })}
                                        <div style={{ fontSize: '0.7rem', color: '#94a3b8', fontWeight: 600, marginTop: '6px' }}>ประเมิน {fmtThaiDate(w.satisfactionSurvey?.submittedAt)}{(w.satisfactionSurvey?.respondentName || w.reporterName) ? <> · โดย <span style={{ color: '#475569', fontWeight: 700 }}>{w.satisfactionSurvey?.respondentName || w.reporterName}</span></> : ''}</div>

                                        {/* Who did it + work timeline (click to reveal) */}
                                        <button className="no-print" onClick={() => setShowDetail((p) => ({ ...p, [w.id]: !p[w.id] }))}
                                            style={{ marginTop: '8px', border: '1px solid #e2e8f0', background: showDetail[w.id] ? '#f1f5f9' : '#fff', borderRadius: '9px', padding: '6px 12px', fontSize: '0.74rem', fontWeight: 800, color: '#475569', cursor: 'pointer', fontFamily: 'inherit', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                            {showDetail[w.id] ? '▾' : '▸'} รายละเอียดการทำงาน (ผู้รับผิดชอบ · ไทม์ไลน์)
                                        </button>
                                        {showDetail[w.id] && (() => {
                                            const who = workersOf(w, getForemanName);
                                            const { steps, sla } = buildTimeline(w);
                                            return (
                                                <div style={{ marginTop: '8px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '12px 14px' }}>
                                                    <div style={{ fontSize: '0.78rem', color: '#334155', fontWeight: 700, marginBottom: '2px' }}>👷 ผู้รับผิดชอบ</div>
                                                    <div style={{ fontSize: '0.8rem', color: '#0f172a', fontWeight: 800, marginBottom: '12px' }}>{who.length ? who.join(', ') : 'ไม่ระบุ'}</div>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                                                        <span style={{ fontSize: '0.78rem', color: '#334155', fontWeight: 700 }}>⏱️ ไทม์ไลน์</span>
                                                        {sla.phase === 'done' && (
                                                            <span style={{ fontSize: '0.68rem', fontWeight: 800, borderRadius: '6px', padding: '2px 8px', color: sla.status === 'on-time' ? '#047857' : '#b91c1c', background: sla.status === 'on-time' ? '#ecfdf5' : '#fef2f2', border: '1px solid ' + (sla.status === 'on-time' ? '#a7f3d0' : '#fecaca') }}>
                                                                {sla.status === 'on-time' ? '✓ ส่งตรงเวลา' : `ส่งช้า ${Math.abs(sla.daysDiff)} วัน`}
                                                            </span>
                                                        )}
                                                    </div>
                                                    {steps.length === 0 ? (
                                                        <div style={{ fontSize: '0.72rem', color: '#94a3b8', fontWeight: 600 }}>— ไม่มีข้อมูลไทม์ไลน์ —</div>
                                                    ) : (
                                                        <div style={{ position: 'relative', paddingLeft: '6px' }}>
                                                            {steps.map((s, i) => (
                                                                <div key={i} style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', paddingBottom: i === steps.length - 1 ? 0 : '12px', position: 'relative' }}>
                                                                    {i !== steps.length - 1 && <span style={{ position: 'absolute', left: '4px', top: '12px', bottom: 0, width: '2px', background: '#e2e8f0' }} />}
                                                                    <span style={{ width: '10px', height: '10px', borderRadius: '50%', background: s.color, marginTop: '3px', flexShrink: 0, zIndex: 1, boxShadow: '0 0 0 2px #fff' }} />
                                                                    <div style={{ flex: 1, minWidth: 0 }}>
                                                                        <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155' }}>{s.label}</div>
                                                                        <div style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 600 }}>{fmtThaiDateTime(s.iso)}</div>
                                                                    </div>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })()}

                                        {rr.map((r, i) => (
                                            <div key={i} style={{ marginTop: '6px', fontSize: '0.78rem', color: '#991b1b', background: '#fef2f2', border: '1px solid #fee2e2', borderRadius: '8px', padding: '6px 10px' }}>↩️ เหตุผลตีกลับ: “{r}”</div>
                                        ))}
                                        {(() => {
                                            const pairs = photoMap[w.id];
                                            if (loadingPhotos[w.id]) return <div style={{ fontSize: '0.72rem', color: '#94a3b8', fontWeight: 600, marginTop: '10px' }}>กำลังโหลดรูป…</div>;
                                            if (!pairs || pairs.length === 0) return <div style={{ fontSize: '0.72rem', color: '#94a3b8', fontWeight: 600, marginTop: '8px' }}>— ไม่มีรูปในใบงานนี้ —</div>;
                                            const thumb = (url: string | null, label: string, color: string) => (
                                                <div style={{ flex: 1, minWidth: 0 }}>
                                                    <div style={{ fontSize: '0.64rem', fontWeight: 800, color, marginBottom: '3px' }}>{label}</div>
                                                    {url ? (
                                                        <div onClick={() => setLightbox(url)} style={{ height: '96px', borderRadius: '10px', overflow: 'hidden', border: '1px solid #e2e8f0', cursor: 'zoom-in', background: '#f1f5f9' }}>
                                                            <img loading="lazy" src={url} alt={label} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                                        </div>
                                                    ) : (
                                                        <div style={{ height: '96px', borderRadius: '10px', border: '1px dashed #cbd5e1', background: '#f8fafc', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.68rem', color: '#94a3b8', fontWeight: 600 }}>ไม่มีรูป</div>
                                                    )}
                                                </div>
                                            );
                                            return (
                                                <>
                                                    <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#64748b', marginTop: '10px', marginBottom: '6px' }}>รูปก่อน–หลัง</div>
                                                    {pairs.map((p, i) => (
                                                        <div key={i} style={{ marginBottom: '10px' }}>
                                                            {p.taskName && <div style={{ fontSize: '0.72rem', color: '#334155', fontWeight: 600, marginBottom: '4px' }}>{p.taskName}</div>}
                                                            <div style={{ display: 'flex', gap: '8px' }}>
                                                                {thumb(p.before, 'ก่อน', '#b45309')}
                                                                {thumb(p.after, 'หลัง (เสร็จ 100%)', '#047857')}
                                                            </div>
                                                        </div>
                                                    ))}
                                                </>
                                            );
                                        })()}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
        {lightbox && (
            <div className="no-print" onClick={() => setLightbox(null)} style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '2rem', cursor: 'zoom-out' }}>
                <img src={lightbox} alt="รูปงาน" style={{ maxWidth: '95%', maxHeight: '95%', objectFit: 'contain', borderRadius: '8px' }} />
            </div>
        )}
        </>
    );
};

// Monthly SVG chart: CSAT line (4.0–5.0 band top) + reject bars (bottom).
const MonthlyChart = ({ monthly, onMonth }: { monthly: any[]; onMonth: (m: any) => void }) => {
    const W = 900, H = 320, left = 48, right = 846, topY = 40, midY = 150, baseY = 270;
    const hasAny = monthly.some((m) => m.avg != null);
    const hasThru = monthly.some((m) => (m.due || 0) > 0 || (m.delivered || 0) > 0);
    const x = (m: number) => left + (m + 0.5) * ((right - left) / 12);
    // CSAT y: map 4.0→midY .. 5.0→topY. Values below 4 clamp near mid.
    const yStar = (v: number) => {
        const clamped = Math.max(3.5, Math.min(5, v));
        return topY + (5 - clamped) * ((midY - topY) / 1.5);
    };
    const maxCount = Math.max(1, ...monthly.map((m) => Math.max(m.due || 0, m.delivered || 0)));
    const bandTop = midY + 16;               // count bars grow up from baseY toward bandTop
    const yCnt = (c: number) => baseY - (c / maxCount) * (baseY - bandTop);
    const pts = monthly.filter((m) => m.avg != null).map((m) => `${x(m.m)},${yStar(m.avg)}`).join(' ');
    const bw = 15;
    return (
        <>
            <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="เทรนด์ดาวเฉลี่ย ครบกำหนด และส่งจริง รายเดือน">
                {/* star grid (top band) */}
                <line x1={left} y1={topY} x2={right} y2={topY} stroke="#f1f5f9" />
                <line x1={left} y1={(topY + midY) / 2} x2={right} y2={(topY + midY) / 2} stroke="#f1f5f9" />
                <line x1={left} y1={midY} x2={right} y2={midY} stroke="#e2e8f0" />
                <text x={12} y={topY + 4} fontSize={12} fill="#94a3b8">5.0</text>
                <text x={12} y={midY + 4} fontSize={12} fill="#94a3b8">4.0</text>
                {/* count axis (bottom band) */}
                <line x1={left} y1={baseY} x2={right} y2={baseY} stroke="#e2e8f0" />
                <text x={right + 6} y={baseY + 4} fontSize={11} fill="#cbd5e1">0</text>
                <text x={right + 6} y={bandTop + 4} fontSize={11} fill="#cbd5e1">{maxCount}</text>
                {/* due (grey) + delivered (blue) grouped bars */}
                {monthly.map((m) => {
                    const due = m.due || 0, del = m.delivered || 0;
                    if (due === 0 && del === 0) return null;
                    const cx = x(m.m);
                    const slip = due - del;
                    return (
                        <g key={'thru' + m.m}>
                            {due > 0 && <rect x={cx - bw - 1} y={yCnt(due)} width={bw} height={baseY - yCnt(due)} rx={3} fill="#cbd5e1" />}
                            {del > 0 && <rect x={cx + 1} y={yCnt(del)} width={bw} height={baseY - yCnt(del)} rx={3} fill="#3b82f6" />}
                            {due > 0 && <text x={cx - bw / 2 - 1} y={yCnt(due) - 4} fontSize={9} fill="#64748b" fontWeight={700} textAnchor="middle">{due}</text>}
                            {del > 0 && <text x={cx + bw / 2 + 1} y={yCnt(del) - 4} fontSize={9} fill="#2563eb" fontWeight={800} textAnchor="middle">{del}</text>}
                            {slip > 0 && <text x={cx} y={yCnt(due) - 16} fontSize={10} fill="#dc2626" fontWeight={800} textAnchor="middle">-{slip}</text>}
                        </g>
                    );
                })}
                {/* CSAT line + dots (top band) */}
                {hasAny && <polyline fill="none" stroke="#4f46e5" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" points={pts} />}
                {monthly.filter((m) => m.avg != null).map((m) => <circle key={'c' + m.m} cx={x(m.m)} cy={yStar(m.avg)} r={4} fill="#4f46e5" />)}
                {monthly.filter((m) => m.avg != null).map((m) => <text key={'sv' + m.m} x={x(m.m)} y={yStar(m.avg) - 9} fontSize={10.5} fill="#4338ca" fontWeight={800} textAnchor="middle">{m.avg.toFixed(2)}</text>)}
                {/* reject marker (rare) */}
                {monthly.map((m) => m.reject > 0 ? <circle key={'rj' + m.m} cx={x(m.m)} cy={baseY + 9} r={3.5} fill="#f87171" /> : null)}
                {/* month labels */}
                {monthly.map((m) => <text key={'t' + m.m} x={x(m.m)} y={296} fontSize={12} fill="#94a3b8" textAnchor="middle">{m.label}</text>)}
                {/* clickable per-month */}
                {monthly.map((m) => (m.count > 0 || m.due > 0 || m.delivered > 0) ? (
                    <rect key={'h' + m.m} x={x(m.m) - ((right - left) / 24)} y={topY} width={(right - left) / 12} height={baseY - topY} fill="transparent" style={{ cursor: 'pointer' }} onClick={() => onMonth(m)}>
                        <title>{`${m.label} · ⭐ ${m.avg == null ? '—' : m.avg.toFixed(1)} (${m.count} ใบประเมิน) · ครบกำหนด ${m.due || 0} · ส่งจริง ${m.delivered || 0}${m.reject ? ` · ตีกลับ ${m.reject}` : ''}`}</title>
                    </rect>
                ) : null)}
            </svg>
            <div style={{ display: 'flex', gap: '18px', flexWrap: 'wrap', fontSize: '0.8rem', color: '#64748b', fontWeight: 600, marginTop: '4px' }}>
                <span style={{ color: '#4f46e5' }}>● ดาวเฉลี่ย</span>
                <span style={{ color: '#94a3b8' }}>▮ ครบกำหนด</span>
                <span style={{ color: '#3b82f6' }}>▮ ส่งจริง</span>
                <span style={{ color: '#dc2626' }}>-N ส่งหลุด</span>
                {monthly.some((m) => m.reject > 0) ? <span style={{ color: '#f87171' }}>● ตีกลับ</span> : null}
            </div>
            {!hasAny && !hasThru && <div style={{ textAlign: 'center', color: '#94a3b8', fontSize: '0.85rem', fontWeight: 600, marginTop: '-180px', marginBottom: '160px' }}>ยังไม่มีผลประเมินในปีนี้</div>}
        </>
    );
};

export default CustomerSatisfactionReport;
