import React, { useState, useEffect } from 'react';
import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom';
import {
  Printer,
  ShoppingBag,
  IndianRupee,
  Settings,
  BarChart3,
  QrCode,
  LogOut,
  Menu,
  X,
  Volume2,
  VolumeX,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  ToggleLeft,
  ToggleRight,
  Shield,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { serviceApi } from '../services/api';
import { joinOwnerMonitoring, getSocket } from '../services/socket';

export default function DashboardLayout() {
  const { owner, logout, mustChangePassword, changePassword } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [shopOpen, setShopOpen] = useState(true);
  const [shopName, setShopName] = useState('Yash Xerox');
  const [audioContextReady, setAudioContextReady] = useState(false);

  // Change Password Modal state
  const [showPasswordModal, setShowPasswordModal] = useState(mustChangePassword);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwError, setPwError] = useState('');
  const [pwSuccess, setPwSuccess] = useState('');
  const [isUpdatingPw, setIsUpdatingPw] = useState(false);

  useEffect(() => {
    setShowPasswordModal(mustChangePassword);
  }, [mustChangePassword]);

  useEffect(() => {
    // Join live monitoring socket room
    joinOwnerMonitoring();

    // Fetch shop settings
    serviceApi.getSettings().then((res) => {
      if (res.data?.success && res.data.settings) {
        setShopOpen(res.data.settings.is_open);
        if (res.data.settings.shop_name) {
          setShopName(res.data.settings.shop_name);
          document.title = `${res.data.settings.shop_name} — Owner Dashboard`;
        }
      }
    });

    // Listen for new orders to play sound & live settings changes
    const socket = getSocket();
    const handleNewOrder = () => {
      if (soundEnabled) {
        playNotificationTone();
      }
    };

    const handleSettingsUpdate = (data) => {
      if (data?.shop_name) {
        setShopName(data.shop_name);
        document.title = `${data.shop_name} — Owner Dashboard`;
      }
      if (data?.is_open !== undefined) setShopOpen(data.is_open);
    };

    socket.on('order:new', handleNewOrder);
    socket.on('shop_settings:updated', handleSettingsUpdate);

    return () => {
      socket.off('order:new', handleNewOrder);
      socket.off('shop_settings:updated', handleSettingsUpdate);
    };
  }, [soundEnabled]);

  // Audio tone generator for new order alert
  const playNotificationTone = () => {
    try {
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, audioCtx.currentTime); // D5
      osc.frequency.setValueAtTime(880, audioCtx.currentTime + 0.1); // A5

      gain.gain.setValueAtTime(0.2, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.4);

      osc.connect(gain);
      gain.connect(audioCtx.destination);

      osc.start();
      osc.stop(audioCtx.currentTime + 0.4);
    } catch (e) {
      console.warn('Audio tone could not play:', e);
    }
  };

  const toggleShopStatus = async () => {
    const nextState = !shopOpen;
    setShopOpen(nextState);
    try {
      await serviceApi.updateSettings({ isOpen: nextState });
    } catch (e) {
      console.error('Failed to update shop status:', e);
    }
  };

  const handlePasswordSubmit = async (e) => {
    e.preventDefault();
    setPwError('');
    setPwSuccess('');

    if (newPassword.length < 8) {
      setPwError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError('New passwords do not match.');
      return;
    }

    setIsUpdatingPw(true);
    try {
      await changePassword(oldPassword, newPassword);
      setPwSuccess('Password changed successfully!');
      setTimeout(() => {
        setShowPasswordModal(false);
      }, 1500);
    } catch (err) {
      setPwError(err.message || 'Failed to update password.');
    } finally {
      setIsUpdatingPw(false);
    }
  };

  const navItems = [
    { name: "Today's Orders", path: '/yashxerox-dashboard', icon: ShoppingBag, exact: true },
    { name: 'Connected Printers', path: '/yashxerox-dashboard/printers', icon: Printer },
    { name: 'Daily Earnings', path: '/yashxerox-dashboard/earnings', icon: IndianRupee },
    { name: 'Services & Pricing', path: '/yashxerox-dashboard/services', icon: Settings },
    { name: 'Business Analytics', path: '/yashxerox-dashboard/analytics', icon: BarChart3 },
    { name: 'Shop QR Code', path: '/yashxerox-dashboard/qr-code', icon: QrCode },
  ];

  return (
    <div className="min-h-screen bg-[#F8F6F0] flex flex-col md:flex-row">
      {/* Mobile Header */}
      <header className="md:hidden bg-white border-b border-[#E5E1D6] px-4 py-3 flex items-center justify-between sticky top-0 z-30">
        <div className="flex items-center gap-2.5">
          <button
            onClick={() => setSidebarOpen(!sidebarOpen)}
            className="p-1.5 text-[#424D32] hover:bg-[#F8F6F0] rounded-lg"
          >
            {sidebarOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 bg-[#65734A] rounded-lg flex items-center justify-center text-[#F8F6F0]">
              <Printer className="w-4 h-4" />
            </div>
            <span className="font-bold text-sm tracking-tight text-[#424D32] font-serif-accent">
              {shopName}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={toggleShopStatus}
            className={`text-xs px-2.5 py-1 rounded-full font-bold flex items-center gap-1 ${
              shopOpen ? 'bg-[#E7EBD9] text-[#65734A]' : 'bg-red-100 text-red-800'
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${shopOpen ? 'bg-[#65734A]' : 'bg-red-600'}`} />
            {shopOpen ? 'Open' : 'Closed'}
          </button>
          <button
            onClick={() => setSoundEnabled(!soundEnabled)}
            className="p-1.5 text-[#77786D] hover:text-[#424D32]"
            title={soundEnabled ? 'Mute alert sound' : 'Unmute alert sound'}
          >
            {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Sidebar for Desktop */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-white border-r border-[#E5E1D6] flex flex-col transition-transform transform duration-200 ease-in-out md:translate-x-0 md:static ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Brand Header */}
        <div className="p-5 border-b border-[#E5E1D6] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-[#65734A] rounded-xl flex items-center justify-center text-[#F8F6F0] shadow-xs">
              <Printer className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-bold text-[#424D32] tracking-tight font-serif-accent leading-none">
                {shopName}
              </h2>
              <span className="text-[11px] text-[#77786D] font-medium">Owner Admin Station</span>
            </div>
          </div>
          <button onClick={() => setSidebarOpen(false)} className="md:hidden text-[#77786D]">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Shop Quick Status */}
        <div className="p-3.5 mx-3 my-3 bg-[#F8F6F0] rounded-2xl border border-[#E5E1D6] flex items-center justify-between">
          <div>
            <span className="text-[10px] uppercase font-bold text-[#77786D] tracking-wider block">
              Shop Status
            </span>
            <span className="text-xs font-bold text-[#424D32]">
              {shopOpen ? 'Counter Active' : 'Orders Paused'}
            </span>
          </div>
          <button
            type="button"
            onClick={toggleShopStatus}
            className={`px-3 py-1 text-xs rounded-lg font-bold transition-colors cursor-pointer ${
              shopOpen
                ? 'bg-[#65734A] text-[#F8F6F0] hover:bg-[#424D32]'
                : 'bg-red-100 text-red-700 hover:bg-red-200'
            }`}
          >
            {shopOpen ? 'OPEN' : 'CLOSED'}
          </button>
        </div>

        {/* Navigation Items */}
        <nav className="flex-1 px-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const isActive =
              item.exact
                ? location.pathname === item.path
                : location.pathname.startsWith(item.path);
            const Icon = item.icon;

            return (
              <NavLink
                key={item.path}
                to={item.path}
                onClick={() => setSidebarOpen(false)}
                className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold transition-all ${
                  isActive
                    ? 'bg-[#E7EBD9] text-[#424D32] shadow-2xs font-bold'
                    : 'text-[#77786D] hover:text-[#424D32] hover:bg-[#F8F6F0]'
                }`}
              >
                <Icon className={`w-4 h-4 ${isActive ? 'text-[#65734A]' : 'text-[#77786D]'}`} />
                <span>{item.name}</span>
              </NavLink>
            );
          })}
        </nav>

        {/* Bottom User Controls */}
        <div className="p-4 border-t border-[#E5E1D6] bg-white">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span className="text-[11px] text-[#77786D] font-medium">Socket Connected</span>
            </div>
            <button
              onClick={() => setSoundEnabled(!soundEnabled)}
              className="text-[#77786D] hover:text-[#424D32] p-1 rounded cursor-pointer"
              title={soundEnabled ? 'Mute alert sound' : 'Enable alert sound'}
            >
              {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-[#E5E1D6]">
            <div className="truncate pr-2">
              <div className="text-xs font-bold text-[#424D32] truncate">
                {owner?.name || 'Shop Owner'}
              </div>
              <div className="text-[10px] text-[#77786D] truncate">{owner?.email}</div>
            </div>

            <button
              onClick={logout}
              className="p-1.5 text-[#77786D] hover:text-red-600 rounded-lg transition-colors cursor-pointer"
              title="Logout"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Outlet Container */}
      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto w-full">
          <Outlet />
        </main>
      </div>

      {/* Forced / Optional Password Change Modal */}
      {showPasswordModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 border border-[#E5E1D6] shadow-xl">
            <div className="w-12 h-12 bg-[#E7EBD9] text-[#65734A] rounded-xl flex items-center justify-center mx-auto mb-3">
              <KeyRound className="w-6 h-6" />
            </div>

            <h3 className="text-lg font-bold text-center text-[#292B25] font-serif-accent">
              {mustChangePassword ? 'Mandatory Security Setup' : 'Change Password'}
            </h3>
            <p className="text-xs text-center text-[#77786D] mt-1 mb-5">
              {mustChangePassword
                ? 'For security, please change your initial default password before using the dashboard.'
                : 'Enter your current password and choose a secure new password.'}
            </p>

            <form onSubmit={handlePasswordSubmit} className="space-y-4">
              {pwError && (
                <div className="p-3 bg-red-50 text-red-700 text-xs rounded-xl flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  <span>{pwError}</span>
                </div>
              )}
              {pwSuccess && (
                <div className="p-3 bg-green-50 text-green-700 text-xs rounded-xl flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                  <span>{pwSuccess}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#77786D] mb-1">
                  Current Password
                </label>
                <input
                  type="password"
                  required
                  placeholder="Initial: Y@shXerox@90"
                  value={oldPassword}
                  onChange={(e) => setOldPassword(e.target.value)}
                  className="w-full px-3 py-2 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs focus:ring-2 focus:ring-[#65734A]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#77786D] mb-1">
                  New Password (min. 8 characters)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  placeholder="Enter strong new password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full px-3 py-2 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs focus:ring-2 focus:ring-[#65734A]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#77786D] mb-1">
                  Confirm New Password
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  placeholder="Repeat new password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full px-3 py-2 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs focus:ring-2 focus:ring-[#65734A]"
                />
              </div>

              <div className="pt-2 flex gap-3">
                {!mustChangePassword && (
                  <button
                    type="button"
                    onClick={() => setShowPasswordModal(false)}
                    className="flex-1 py-2.5 border border-[#E5E1D6] text-[#292B25] rounded-xl text-xs font-semibold hover:bg-[#F8F6F0]"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={isUpdatingPw}
                  className="flex-1 py-2.5 bg-[#65734A] hover:bg-[#424D32] text-white rounded-xl text-xs font-semibold transition-colors"
                >
                  {isUpdatingPw ? 'Updating...' : 'Set Secure Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
