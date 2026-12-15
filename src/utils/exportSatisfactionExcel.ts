// ============================================================================
// exportSatisfactionExcel.ts — build + download a year-end Customer Satisfaction
// (CSAT) workbook for the director report (DirectorDashboard → รายงานความพึงพอใจ).
//
// The caller (CustomerSatisfactionReport.tsx) does ALL the aggregation from the
// same single-source fields the on-screen report reads, then hands finished rows
// here. This util only shapes those rows into sheets — no business logic — so the
// Excel always matches what the director sees on screen.
// ============================================================================
import * as XLSX from 'xlsx';

export interface CsatExportInput {
    year: number;
    summary: Record<string, any>[];        // key/value overview rows
    dims: Record<string, any>[];            // 5-criteria averages
    monthly: Record<string, any>[];         // month × (avg, count, reject)
    byProject: Record<string, any>[];       // project × (avg, count)
    byForeman: Record<string, any>[];       // foreman × (avg, count)
    surveyedRows: Record<string, any>[];    // one row per surveyed work order
    fileName?: string;
}

const autoCols = (rows: any[]): { wch: number }[] => {
    if (!rows.length) return [];
    return Object.keys(rows[0]).map((key) => {
        const maxLen = rows.reduce((m, r) => Math.max(m, String(r[key] ?? '').length), key.length);
        return { wch: Math.min(Math.max(maxLen + 2, 10), 48) };
    });
};

const addSheet = (wb: XLSX.WorkBook, name: string, rows: any[]) => {
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ '—': 'ไม่มีข้อมูล' }]);
    ws['!cols'] = autoCols(rows.length ? rows : [{ '—': '' }]);
    XLSX.utils.book_append_sheet(wb, ws, name);
};

export function exportSatisfactionExcel(input: CsatExportInput): void {
    const wb = XLSX.utils.book_new();
    addSheet(wb, 'สรุปภาพรวม', input.summary);
    addSheet(wb, 'ราย 5 หัวข้อ', input.dims);
    addSheet(wb, 'รายเดือน', input.monthly);
    addSheet(wb, 'รายโครงการ', input.byProject);
    addSheet(wb, 'รายโฟร์แมน', input.byForeman);
    addSheet(wb, 'รายใบงานที่ประเมิน', input.surveyedRows);

    const fileName = input.fileName || `ความพึงพอใจลูกค้า_${input.year}.xlsx`;
    XLSX.writeFile(wb, fileName);
}
