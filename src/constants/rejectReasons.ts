// Phase 3B — preset reasons a foreman can reject a customer case with. Each has
// TWO versions: `foremanText` (blunt, internal-facing, what the foreman picks) and
// `customerText` (softened, what the customer sees in their tracking loop).
// Rejecting is NOT terminal — the customer can accept (close) or resubmit (Phase 4).

export interface RejectReason {
    code: string;
    label: string;        // short foreman-facing label (for the picker)
    foremanText: string;  // blunt internal reason
    customerText: string; // softened customer-facing message
}

export const REJECT_REASONS: RejectReason[] = [
    {
        code: 'out_of_scope',
        label: 'นอกขอบเขตบริการหลังการขาย',
        foremanText: 'เรื่องที่แจ้งอยู่นอกเหนือขอบเขตงานบริการหลังการขาย',
        customerText: 'ขออภัยครับ เรื่องที่แจ้งอยู่นอกเหนือขอบเขตการดูแลหลังการขายของทีมช่าง รบกวนติดต่อฝ่ายที่เกี่ยวข้องเพื่อดำเนินการต่อครับ',
    },
    {
        code: 'insufficient_info',
        label: 'ข้อมูลไม่พอ ขอรายละเอียด/รูปเพิ่ม',
        foremanText: 'ข้อมูลไม่เพียงพอต่อการประเมิน ต้องการรายละเอียดหรือรูปเพิ่มเติม',
        customerText: 'รบกวนขอรายละเอียดหรือรูปถ่ายเพิ่มเติมอีกนิดนะครับ เพื่อให้ทีมช่างประเมินและช่วยเหลือได้ตรงจุดครับ',
    },
    {
        code: 'normal_usage',
        label: 'ไม่ใช่ความชำรุด (ใช้งานปกติ)',
        foremanText: 'ตรวจสอบแล้วไม่ใช่ความชำรุด เป็นการใช้งาน/การดูแลตามปกติ',
        customerText: 'จากการตรวจสอบเบื้องต้น อาการที่แจ้งเป็นการใช้งานตามปกติ ไม่ใช่ความชำรุดที่ต้องซ่อมครับ หากมีข้อสงสัยเพิ่มเติมแจ้งได้เลยครับ',
    },
    {
        code: 'warranty_expired',
        label: 'หมดระยะรับประกัน',
        foremanText: 'รายการนี้พ้นระยะเวลารับประกันแล้ว',
        customerText: 'ขออภัยครับ รายการที่แจ้งพ้นระยะเวลารับประกันแล้ว หากต้องการให้ดำเนินการแบบมีค่าใช้จ่าย รบกวนแจ้งทีมงานได้ครับ',
    },
    {
        code: 'duplicate',
        label: 'ซ้ำกับงานที่มีอยู่แล้ว',
        foremanText: 'ซ้ำกับเคส/ใบงานที่กำลังดำเนินการอยู่แล้ว',
        customerText: 'เรื่องนี้มีการแจ้งซ้ำกับงานที่ทีมช่างกำลังดำเนินการอยู่แล้วครับ สามารถติดตามความคืบหน้าได้จากเคสเดิมครับ',
    },
];

export const getRejectReason = (code: string): RejectReason | undefined =>
    REJECT_REASONS.find((r) => r.code === code);
