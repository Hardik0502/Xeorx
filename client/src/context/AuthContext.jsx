import React, { createContext, useContext, useState, useEffect } from 'react';
import { authApi } from '../services/api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [owner, setOwner] = useState(null);
  const [loading, setLoading] = useState(true);
  const [mustChangePassword, setMustChangePassword] = useState(false);

  useEffect(() => {
    checkAuth();
  }, []);

  const checkAuth = async () => {
    try {
      setLoading(true);
      const token = localStorage.getItem('yx_token');
      if (!token) {
        setOwner(null);
        setLoading(false);
        return;
      }
      const res = await authApi.getMe();
      if (res.data.success && res.data.owner) {
        setOwner(res.data.owner);
        setMustChangePassword(Boolean(res.data.owner.mustChangePassword));
      } else {
        setOwner(null);
        localStorage.removeItem('yx_token');
      }
    } catch (err) {
      setOwner(null);
      localStorage.removeItem('yx_token');
    } finally {
      setLoading(false);
    }
  };

  const login = async (email, password) => {
    const res = await authApi.login({ email, password });
    if (res.data.success) {
      if (res.data.token) {
        localStorage.setItem('yx_token', res.data.token);
      }
      setOwner(res.data.owner);
      setMustChangePassword(Boolean(res.data.owner.mustChangePassword));
      return res.data;
    }
    throw new Error(res.data.message || 'Login failed');
  };

  const logout = async () => {
    try {
      await authApi.logout();
    } catch (e) {}
    localStorage.removeItem('yx_token');
    setOwner(null);
    setMustChangePassword(false);
  };

  const changePassword = async (oldPassword, newPassword) => {
    const res = await authApi.changePassword({ oldPassword, newPassword });
    if (res.data.success) {
      setMustChangePassword(false);
      await checkAuth();
      return res.data;
    }
    throw new Error(res.data.message || 'Password update failed');
  };

  return (
    <AuthContext.Provider
      value={{
        owner,
        isAuthenticated: Boolean(owner),
        mustChangePassword,
        loading,
        login,
        logout,
        changePassword,
        refreshOwner: checkAuth,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
