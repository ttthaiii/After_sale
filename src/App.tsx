import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import MainLayout from './layouts/MainLayout';
import Dashboard from './pages/Dashboard';
import DirectorDashboard from './pages/DirectorDashboard';
import CustomerSatisfactionReport from './pages/CustomerSatisfactionReport';
import Entry from './pages/Entry';
import SLAMonitor from './pages/SLAMonitor';
import DailyReport from './pages/DailyReport';
import AdminMasterData from './pages/AdminMasterData';
import Evaluation from './pages/Evaluation';
import History from './pages/History';
import Login from './pages/Login';
import OwnerReview from './pages/OwnerReview';
import CustomerHandover from './pages/CustomerHandover';
import CustomerLayout from './layouts/CustomerLayout';
import CustomerPortal from './pages/portal/CustomerPortal';
import { AuthProvider } from './context/AuthContext';
import { WorkOrderProvider } from './context/WorkOrderContext';

import { NotificationProvider } from './context/NotificationContext';
import { AlertProvider } from './context/AlertContext';

function App() {
    return (
        <AlertProvider>
            <AuthProvider>
                <WorkOrderProvider>
                    <NotificationProvider>
                        <BrowserRouter>
                            <Routes>
                                <Route path="/login" element={<Login />} />
                                <Route path="/owner-review" element={<OwnerReview />} />
                                <Route path="/handover" element={<CustomerHandover />} />

                                {/* Customer portal — separate route tree OUTSIDE MainLayout (R2).
                                    CustomerLayout gates on role === 'Customer'. */}
                                <Route path="/portal" element={<CustomerLayout />}>
                                    <Route index element={<CustomerPortal />} />
                                </Route>

                                <Route path="/" element={<MainLayout />}>
                                    <Route index element={<Navigate to="/dashboard" replace />} />
                                    <Route path="dashboard" element={<Dashboard />} />
                                    <Route path="director" element={<DirectorDashboard />} />
                                    <Route path="director/satisfaction" element={<CustomerSatisfactionReport />} />
                                    <Route path="work-orders" element={<Entry />} />
                                    <Route path="sla-monitor" element={<SLAMonitor />} />
                                    <Route path="daily-report" element={<DailyReport />} />
                                    <Route path="admin" element={<AdminMasterData />} />
                                    <Route path="evaluation" element={<Evaluation />} />
                                    <Route path="history" element={<History />} />
                                </Route>
                            </Routes>
                        </BrowserRouter>
                    </NotificationProvider>
                </WorkOrderProvider>
            </AuthProvider>
        </AlertProvider>
    );
}

export default App;
