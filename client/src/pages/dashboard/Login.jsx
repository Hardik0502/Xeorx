import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Printer, Lock, Mail, ArrowRight, AlertCircle, Eye, EyeOff, Server, CheckCircle2, RefreshCw } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { serviceApi, setCustomApiUrl, getCustomApiUrl, getApiBaseUrl } from '../../services/api';

export default function Login() {
  const navigate = useNavigate();
  const { login } = useAuth();

  const [shopName, setShopName] = useState('Yash Xerox');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // Backend Connection Settings for Vercel / Remote Hosting
  const [showBackendConfig, setShowBackendConfig] = useState(false);
  const [backendUrlInput, setBackendUrlInput] = useState(getCustomApiUrl());
  const [backendSavedSuccess, setBackendSavedSuccess] = useState(false);
  const [backendTestError, setBackendTestError] = useState('');
  const [isTestingBackend, setIsTestingBackend] = useState(false);

  useEffect(() => {
    serviceApi.getSettings().then((res) => {
      if (res.data?.success && res.data.settings?.shop_name) {
        setShopName(res.data.settings.shop_name);
      }
    }).catch((err) => {
      if (
        err?.response?.status === 503 ||
        err?.response?.data?.code === 'PERSISTENT_BACKEND_REQUIRED'
      ) {
        setShowBackendConfig(true);
      }
    });
  }, []);

  const handleSaveBackendUrl = async (e, overrideUrl = null) => {
    if (e) e.preventDefault();
    const targetRaw = (overrideUrl !== null ? overrideUrl : backendUrlInput).trim().replace(/\/+$/, '');
    setBackendTestError('');

    if (!targetRaw) {
      setCustomApiUrl('');
      window.location.reload();
      return;
    }

    if (!/^https?:\/\//i.test(targetRaw)) {
      setBackendTestError('URL must start with https:// (e.g. https://xxxx.trycloudflare.com or https://your-app.onrender.com) or http://localhost:5000');
      return;
    }

    const healthUrl = targetRaw.endsWith('/api') ? `${targetRaw}/health` : `${targetRaw}/api/health`;
    setIsTestingBackend(true);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(healthUrl, { signal: controller.signal });
      clearTimeout(timer);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.status !== 'ok') {
        throw new Error(data?.message || `Backend responded with HTTP ${res.status}`);
      }
      setBackendUrlInput(targetRaw);
      setCustomApiUrl(targetRaw);
      setBackendSavedSuccess(true);
      setError('');
      setTimeout(() => {
        setBackendSavedSuccess(false);
        window.location.reload();
      }, 600);
    } catch (err) {
      setBackendTestError(
        `Cannot connect to ${healthUrl}. Make sure START_SHOP_BACKEND.bat (or npm run start:shop) is running on your PC, or your Render backend is online.`
      );
    } finally {
      setIsTestingBackend(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      await login(email, password);
      navigate('/yashxerox-dashboard');
    } catch (err) {
      if (
        err.response?.status === 405 ||
        err.response?.status === 503 ||
        err.response?.data?.code === 'PERSISTENT_BACKEND_REQUIRED' ||
        err.message?.includes('405')
      ) {
        setError(
          err.response?.data?.message ||
            'Persistent backend API not connected. Please set VITE_API_URL in Vercel or specify your shop backend URL below.'
        );
        setShowBackendConfig(true);
      } else if (err.code === 'ERR_NETWORK' || !err.response) {
        setError(
          'Cannot reach backend server. Please verify your shop server is running and reachable.'
        );
        setShowBackendConfig(true);
      } else {
        setError(err.response?.data?.message || err.message || 'Invalid credentials. Please verify your email and password.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8F6F0] flex flex-col justify-center py-12 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center">
        <div className="w-14 h-14 bg-[#65734A] rounded-2xl flex items-center justify-center text-[#F8F6F0] mx-auto shadow-md mb-3 ring-4 ring-[#E5E1D6]">
          <Printer className="w-7 h-7" />
        </div>
        <h2 className="text-3xl font-extrabold text-[#424D32] font-serif-accent tracking-tight">
          {shopName}
        </h2>
        <p className="mt-1 text-xs text-[#77786D] font-medium">
          Shop Owner & Multi-Printer Automation Station
        </p>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md px-4">
        <div className="bg-white py-8 px-6 shadow-[0_4px_20px_rgba(61,39,29,0.06)] border border-[#E5E1D6] rounded-3xl sm:px-10">
          <form className="space-y-5" onSubmit={handleSubmit}>
            {error && (
              <div className="p-3.5 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                <span className="leading-relaxed">{error}</span>
              </div>
            )}

            <div>
              <label className="block text-xs font-bold text-[#77786D] mb-1.5">
                Enter your mail
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-[#77786D]">
                  <Mail className="w-4 h-4" />
                </div>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="block w-full pl-10 pr-3 py-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs text-[#424D32] placeholder-[#77786D] focus:outline-none focus:ring-2 focus:ring-[#65734A] transition-all"
                  placeholder="Enter your mail"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-[#77786D] mb-1.5">
                Password
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-[#77786D]">
                  <Lock className="w-4 h-4" />
                </div>
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="block w-full pl-10 pr-10 py-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs text-[#424D32] placeholder-[#77786D] focus:outline-none focus:ring-2 focus:ring-[#65734A] transition-all"
                  placeholder="Enter your password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute inset-y-0 right-0 pr-3 flex items-center text-[#77786D] hover:text-[#424D32] focus:outline-none cursor-pointer"
                  title={showPassword ? 'Hide password' : 'Show password'}
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="pt-1">
              <button
                type="submit"
                disabled={loading}
                className="w-full flex items-center justify-center gap-2 py-3 px-4 border border-transparent rounded-xl shadow-sm text-xs font-bold text-[#F8F6F0] bg-[#65734A] hover:bg-[#424D32] active:scale-[0.99] focus:outline-none transition-all cursor-pointer"
              >
                <span>{loading ? 'Authenticating...' : 'Sign In to Dashboard'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </form>

          {/* Backend Connection Modal / Drawer */}
          <div className="mt-5 pt-4 border-t border-[#E5E1D6] text-center">
            <button
              type="button"
              onClick={() => setShowBackendConfig(!showBackendConfig)}
              className="text-[11px] font-semibold text-[#77786D] hover:text-[#424D32] flex items-center justify-center gap-1.5 mx-auto transition-colors cursor-pointer"
            >
              <Server className="w-3.5 h-3.5" />
              <span>{showBackendConfig ? 'Hide Backend Configuration' : '⚙️ Shop Backend Server Settings'}</span>
            </button>

            {showBackendConfig && (
              <div className="mt-3 p-3.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-2xl text-left space-y-2.5 animate-fadeIn">
                <div className="text-[11px] font-bold text-[#424D32]">
                  Shop Backend Server URL:
                </div>
                <p className="text-[10px] text-[#77786D] leading-relaxed">
                  Paste your live backend URL here: either your <strong className="text-[#424D32]">Render URL</strong> (e.g. <code className="bg-white px-1 rounded">https://yash-xerox-backend.onrender.com</code>), your <strong className="text-[#424D32]">Cloudflare Tunnel URL</strong> from <code className="bg-white px-1 rounded">START_SHOP_BACKEND.bat</code>, or <code className="bg-white px-1 rounded">http://localhost:5000</code> on this same PC.
                </p>
                <div className="flex gap-2">
                  <input
                    type="url"
                    value={backendUrlInput}
                    onChange={(e) => setBackendUrlInput(e.target.value)}
                    placeholder="https://xxxx.trycloudflare.com or http://localhost:5000"
                    className="flex-1 px-2.5 py-1.5 bg-white border border-[#E5E1D6] rounded-xl text-xs text-[#424D32] focus:outline-none focus:ring-1 focus:ring-[#65734A]"
                  />
                  <button
                    type="button"
                    disabled={isTestingBackend}
                    onClick={handleSaveBackendUrl}
                    className="px-3 py-1.5 bg-[#65734A] hover:bg-[#424D32] disabled:opacity-50 text-white text-xs font-bold rounded-xl transition-all cursor-pointer flex items-center gap-1"
                  >
                    {backendSavedSuccess ? <CheckCircle2 className="w-3.5 h-3.5" /> : <RefreshCw className={`w-3.5 h-3.5 ${isTestingBackend ? 'animate-spin' : ''}`} />}
                    <span>{isTestingBackend ? 'Testing...' : backendSavedSuccess ? 'Connected' : 'Connect'}</span>
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => handleSaveBackendUrl(null, 'http://localhost:5000')}
                    className="text-[10px] font-bold text-[#65734A] hover:underline cursor-pointer"
                  >
                    Use Localhost (http://localhost:5000) →
                  </button>
                  <div className="text-[9px] text-[#77786D]">
                    Active API: <code className="font-mono bg-white px-1 py-0.5 rounded border border-[#E5E1D6]">{getApiBaseUrl()}</code>
                  </div>
                </div>
                {backendTestError && (
                  <div className="p-2 bg-red-50 border border-red-200 text-red-700 text-[10px] rounded-xl leading-relaxed">
                    {backendTestError}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
