import { FolderOpen } from 'lucide-react';

// Phase 1 portal home — intentionally empty. It proves the Customer role +
// security gates (R1/R2/R3) work end to end before any case-opening feature is
// layered on top. Opening cases arrives in Phase 2.
const CustomerPortal = () => {
    return (
        <div>
            <div style={{
                background: '#fff',
                borderRadius: '16px',
                border: '1px solid #e2e8f0',
                padding: '2.5rem 1.5rem',
                textAlign: 'center'
            }}>
                <div style={{ color: '#94a3b8', marginBottom: '0.75rem', display: 'flex', justifyContent: 'center' }}>
                    <FolderOpen size={40} />
                </div>
                <div style={{ fontWeight: 700, color: '#0f172a', fontSize: '1.05rem' }}>ยังไม่มีเคส</div>
                <div style={{ color: '#64748b', fontSize: '0.9rem', marginTop: '0.35rem' }}>
                    พร้อมเปิดแจ้งเรื่องถึงทีมช่าง
                </div>

                <button
                    disabled
                    title="เปิดใช้งานในเฟสถัดไป"
                    style={{
                        marginTop: '1.5rem',
                        background: '#cbd5e1',
                        color: '#fff',
                        border: 'none',
                        borderRadius: '10px',
                        padding: '0.7rem 1.2rem',
                        fontWeight: 700,
                        fontSize: '0.9rem',
                        cursor: 'not-allowed',
                        width: '100%',
                        maxWidth: '280px'
                    }}
                >
                    + เปิดเคสใหม่
                </button>
                <div style={{ color: '#94a3b8', fontSize: '0.78rem', marginTop: '0.5rem' }}>
                    ฟังก์ชันเปิดเคสจะพร้อมใช้งานใน Phase 2
                </div>
            </div>
        </div>
    );
};

export default CustomerPortal;
