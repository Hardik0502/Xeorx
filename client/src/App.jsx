import React, { useEffect } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { serviceApi } from './services/api';
import { getSocket } from './services/socket';

// Customer Pages
import CustomerHome from './pages/customer/CustomerHome';
import OrderTracking from './pages/customer/OrderTracking';

// Dashboard Layout & Pages
import DashboardLayout from './layouts/DashboardLayout';
import Login from './pages/dashboard/Login';
import OrdersDashboard from './pages/dashboard/OrdersDashboard';
import PrinterDashboard from './pages/dashboard/PrinterDashboard';
import EarningsDashboard from './pages/dashboard/EarningsDashboard';
import ServicesDashboard from './pages/dashboard/ServicesDashboard';
import AnalyticsDashboard from './pages/dashboard/AnalyticsDashboard';
import QRCodeDashboard from './pages/dashboard/QRCodeDashboard';

// Protected Route Guard
function ProtectedDashboardRoute({ children }) {
  const { isAuthenticated, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FAF7F2] flex items-center justify-center p-4">
        <div className="text-center">
          <div className="w-8 h-8 border-3 border-[#3D271D] border-t-transparent rounded-full animate-spin mx-auto mb-2" />
          <p className="text-xs text-[#766459] font-medium">Checking owner credentials...</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Login />;
  }

  return children;
}

export default function App() {
  useEffect(() => {
    serviceApi.getSettings().then((res) => {
      if (res.data?.success && res.data.settings?.shop_name) {
        document.title = `${res.data.settings.shop_name} — Your documents, ready to print.`;
      }
    }).catch(() => {});

    const socket = getSocket();
    const handleSettingsUpdate = (updated) => {
      if (updated?.shop_name) {
        document.title = `${updated.shop_name} — Your documents, ready to print.`;
      }
    };
    socket.on('shop_settings:updated', handleSettingsUpdate);

    return () => {
      socket.off('shop_settings:updated', handleSettingsUpdate);
    };
  }, []);

  return (
    <AuthProvider>
      <Routes>
        {/* Customer Public Entry & Tracking */}
        <Route path="/" element={<CustomerHome />} />
        <Route path="/track/:trackingToken" element={<OrderTracking />} />
        <Route path="/order/:trackingToken" element={<OrderTracking />} />

        {/* Owner Dashboard Direct Login Route */}
        <Route path="/yashxerox-dashboard/login" element={<Login />} />

        {/* Protected Owner Dashboard Routes */}
        <Route
          path="/yashxerox-dashboard"
          element={
            <ProtectedDashboardRoute>
              <DashboardLayout />
            </ProtectedDashboardRoute>
          }
        >
          <Route index element={<OrdersDashboard />} />
          <Route path="printers" element={<PrinterDashboard />} />
          <Route path="earnings" element={<EarningsDashboard />} />
          <Route path="services" element={<ServicesDashboard />} />
          <Route path="analytics" element={<AnalyticsDashboard />} />
          <Route path="qr-code" element={<QRCodeDashboard />} />
        </Route>

        {/* Fallback */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthProvider>
  );
}
