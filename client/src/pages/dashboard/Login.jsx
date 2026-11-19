import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Printer, Lock, Mail, ArrowRight, AlertCircle, Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { serviceApi } from '../../services/api';

export default function Login() {
  const navigate = useNavigate();
  const { login } = useAuth();

  const [shopName, setShopName] = useState('Yash Xerox');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    serviceApi.getSettings().then((res) => {
      if (res.data?.success && res.data.settings?.shop_name) {
        setShopName(res.data.settings.shop_name);
      }
    }).catch(() => {});
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      await login(email, password);
      navigate('/yashxerox-dashboard');
    } catch (err) {
      setError(err.message || 'Invalid credentials. Please verify your email and password.');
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
              <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-center gap-2">
                <AlertCircle className="w-4 h-4 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div>
              <label className="block text-xs font-bold text-[#77786D] mb-1.5">
                Owner Email Address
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
                  placeholder="yashxerox@yashxerox.com"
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
        </div>
      </div>
    </div>
  );
}
