import { Outlet, Navigate, useNavigate } from 'react-router-dom';
import { LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useWorkOrders } from '../context/WorkOrderContext';

// Customer portal shell — lives OUTSIDE MainLayout (R2) so customers never share
// a layout with the internal app. Gates strictly on role === 'Customer'.
const CustomerLayout = () => {
    const { isAuthenticated, loading, user, logout } = useAuth();
    const { projects } = useWorkOrders();
    const navigate = useNavigate();

    if (loading) {
        return (
            <div style={{ display: 'flex', height: '100vh', alignItems: 'center', justifyContent: 'center', background: '#f1f5f9' }}>
                <div style={{ color: '#0f8a6a', fontWeight: 600 }}>กำลังโหลด...</div>
            </div>
        );
    }

    if (!isAuthenticated) {
        return <Navigate to="/login" replace />;
    }

    // Only customers belong here. A staff account that lands on /portal is sent
    // back to the internal app.
    if (user?.role !== 'Customer') {
        return <Navigate to="/dashboard" replace />;
    }

    const projectCodes: string[] = user?.assignedProjects || [];
    // Show each linked project's full name, not just its code (fall back to the code
    // while projects are still loading or if one isn't found).
    const projectNames = projectCodes
        .map((code) => projects.find((p: any) => p.code === code || p.id === code)?.name || code)
        .join(', ');

    const handleLogout = () => {
        logout();
        navigate('/login', { replace: true });
    };

    return (
        <div style={{ minHeight: '100vh', background: '#f1f5f9', display: 'flex', flexDirection: 'column' }}>
            <header style={{
                background: '#0f8a6a',
                color: '#fff',
                padding: '1rem 1.25rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px'
            }}>
                <div>
                    <div style={{ fontSize: '0.78rem', opacity: 0.85 }}>ยินดีต้อนรับ</div>
                    <div style={{ fontSize: '1.05rem', fontWeight: 700 }}>{user?.name || 'ลูกค้า'}</div>
                    {projectCodes.length > 0 && (
                        <div style={{ fontSize: '0.76rem', opacity: 0.9, marginTop: '2px' }}>โครงการ: {projectNames}</div>
                    )}
                </div>
                <button
                    onClick={handleLogout}
                    aria-label="ออกจากระบบ"
                    style={{
                        background: 'rgba(255,255,255,0.15)',
                        border: 'none',
                        color: '#fff',
                        borderRadius: '10px',
                        padding: '8px 12px',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        fontWeight: 600,
                        fontSize: '0.85rem'
                    }}
                >
                    <LogOut size={16} /> ออกจากระบบ
                </button>
            </header>

            <main style={{ flex: 1, padding: '1.25rem', maxWidth: '640px', width: '100%', margin: '0 auto', boxSizing: 'border-box' }}>
                <Outlet />
            </main>
        </div>
    );
};

export default CustomerLayout;
