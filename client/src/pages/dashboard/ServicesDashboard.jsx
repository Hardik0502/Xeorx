import React, { useState, useEffect } from 'react';
import {
  Settings,
  Plus,
  Save,
  CheckCircle2,
  Trash2,
  Edit2,
  ToggleLeft,
  ToggleRight,
  Clock,
  Shield,
  Layers,
  IndianRupee,
  FileText,
  BookOpen,
  Sparkles,
  Store,
  Phone,
  MapPin,
  Check,
} from 'lucide-react';
import { serviceApi } from '../../services/api';
import { getSocket } from '../../services/socket';

export default function ServicesDashboard() {
  const [services, setServices] = useState([]);
  const [settings, setSettings] = useState({
    is_open: true,
    shop_name: 'Yash Xerox',
    tagline: 'Your documents, ready to print.',
    contact_phone: '+91 98765 43210',
    contact_address: 'Shop 4, College Road',
    business_hours: '8:00 AM - 9:00 PM',
    max_upload_size_mb: 1024,
    document_retention_days: 7,
  });

  const [loading, setLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState('');

  // Add Service Modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [serviceToDelete, setServiceToDelete] = useState(null); // { id, name }
  const [newService, setNewService] = useState({
    name: '',
    category: 'print',
    pricePerUnit: '',
    unitType: 'page',
    isEnabled: true,
  });

  // Listen for live settings update
  useEffect(() => {
    fetchData();

    const socket = getSocket();
    const handleSettingsUpdate = (updated) => {
      if (updated) {
        setSettings((prev) => ({ ...prev, ...updated }));
        if (updated.shop_name) {
          document.title = `${updated.shop_name} — Owner Dashboard`;
        }
      }
    };
    socket.on('shop_settings:updated', handleSettingsUpdate);

    return () => {
      socket.off('shop_settings:updated', handleSettingsUpdate);
    };
  }, []);

  const fetchData = async () => {
    try {
      setLoading(true);
      const [servicesRes, settingsRes] = await Promise.all([
        serviceApi.getServices(),
        serviceApi.getSettings(),
      ]);

      if (servicesRes.data.success) setServices(servicesRes.data.services);
      if (settingsRes.data.success && settingsRes.data.settings) {
        setSettings(settingsRes.data.settings);
        if (settingsRes.data.settings.shop_name) {
          document.title = `${settingsRes.data.settings.shop_name} — Owner Dashboard`;
        }
      }
    } catch (err) {
      console.error('Fetch Services Error:', err);
    } finally {
      setLoading(false);
    }
  };

  const handlePriceChange = (id, newPrice) => {
    setServices((prev) =>
      prev.map((s) =>
        s.id === id ? { ...s, price_per_unit: newPrice, price: newPrice } : s
      )
    );
  };

  const handleToggleService = (id) => {
    setServices((prev) =>
      prev.map((s) => {
        if (s.id === id) {
          const current = s.is_enabled !== undefined ? Boolean(s.is_enabled) : (s.is_active !== undefined ? Boolean(s.is_active) : true);
          const next = !current;
          return { ...s, is_enabled: next, is_active: next };
        }
        return s;
      })
    );
  };

  // Dedicated Save for Shop & Website Identity
  const handleSaveShopSettings = async () => {
    try {
      setIsSaving(true);
      const res = await serviceApi.updateSettings({
        ...settings,
        shop_name: settings.shop_name,
        shopName: settings.shop_name,
      });

      if (res.data.success && res.data.settings) {
        setSettings(res.data.settings);
        if (res.data.settings.shop_name) {
          document.title = `${res.data.settings.shop_name} — Owner Dashboard`;
        }
        showToast(`Shop name updated to "${res.data.settings.shop_name}" across the entire application!`);
      }
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to update shop identity settings.');
    } finally {
      setIsSaving(false);
    }
  };

  // Bulk Save all pricing changes & shop settings simultaneously
  const handleBulkSave = async () => {
    try {
      setIsSaving(true);
      const res = await serviceApi.bulkUpdateServicesAndSettings({
        services,
        settings: {
          ...settings,
          shop_name: settings.shop_name,
          shopName: settings.shop_name,
        },
      });

      if (res.data.success) {
        if (res.data.services) setServices(res.data.services);
        if (res.data.settings) {
          setSettings(res.data.settings);
          if (res.data.settings.shop_name) {
            document.title = `${res.data.settings.shop_name} — Owner Dashboard`;
          }
        }
        showToast(`All changes saved! Shop name set to "${res.data.settings?.shop_name || settings.shop_name}" across all customer and owner pages.`);
      }
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to save services and settings.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddService = async (e) => {
    e.preventDefault();
    try {
      await serviceApi.createService(newService);
      setShowAddModal(false);
      setNewService({
        name: '',
        category: 'print',
        pricePerUnit: '',
        unitType: 'page',
        isEnabled: true,
      });
      fetchData();
      showToast('New custom service added!');
    } catch (e) {
      alert('Failed to create service.');
    }
  };

  const confirmDeleteService = async () => {
    if (!serviceToDelete) return;
    try {
      await serviceApi.deleteService(serviceToDelete.id);
      setServiceToDelete(null);
      fetchData();
      showToast('Service removed.');
    } catch (e) {
      alert('Failed to delete service.');
    }
  };

  const showToast = (msg) => {
    setSaveSuccess(msg);
    setTimeout(() => setSaveSuccess(''), 5000);
  };

  if (loading) {
    return (
      <div className="text-center py-16 text-xs text-[#77786D]">
        <Clock className="w-8 h-8 text-[#65734A] animate-spin mx-auto mb-2" />
        <p>Loading shop pricing and configurations...</p>
      </div>
    );
  }

  // Filter into categories
  const printServices = services.filter((s) => s.category === 'print');
  const finishingServices = services.filter((s) => ['binding', 'lamination'].includes(s.category));
  const otherServices = services.filter((s) => !['print', 'binding', 'lamination'].includes(s.category));

  return (
    <div className="space-y-8">
      {/* Page Header with Top Save Button */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#424D32] font-serif-accent tracking-tight">
            Services & Pricing Management
          </h1>
          <p className="text-xs text-[#77786D] mt-0.5">
            Configure rates per page, finishing options, and counter operational settings.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowAddModal(true)}
            className="px-3.5 py-2.5 bg-white border border-[#E5E1D6] hover:bg-[#F8F6F0] text-xs font-semibold text-[#424D32] rounded-xl flex items-center gap-1.5 transition-colors shadow-2xs"
          >
            <Plus className="w-4 h-4 text-[#65734A]" />
            <span>Add Custom Service</span>
          </button>

          {/* TOP SAVE BUTTON */}
          <button
            onClick={handleBulkSave}
            disabled={isSaving}
            className="px-4 py-2.5 bg-[#65734A] hover:bg-[#424D32] text-white text-xs font-bold rounded-xl flex items-center gap-2 transition-colors shadow-xs"
          >
            <Save className={`w-4 h-4 ${isSaving ? 'animate-spin' : ''}`} />
            <span>{isSaving ? 'Saving Changes...' : 'Save All Changes'}</span>
          </button>
        </div>
      </div>

      {/* Success Notification Banner */}
      {saveSuccess && (
        <div className="p-3.5 bg-green-50 border border-green-200 text-green-800 text-xs rounded-2xl flex items-center gap-2 shadow-2xs animate-fadeIn">
          <CheckCircle2 className="w-5 h-5 text-green-600 flex-shrink-0" />
          <span className="font-semibold">{saveSuccess}</span>
        </div>
      )}

      {/* SECTION 1: PER-PAGE PRINT RATES */}
      <div className="bg-white rounded-2xl border border-[#E5E1D6] p-5 sm:p-6 shadow-2xs space-y-4">
        <div className="flex items-center justify-between border-b border-[#E5E1D6] pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#E7EBD9] text-[#424D32] flex items-center justify-center font-bold">
              <FileText className="w-5 h-5 text-[#65734A]" />
            </div>
            <div>
              <h2 className="font-bold text-sm text-[#424D32]">Document & Xerox Printing Rates (Per Page)</h2>
              <span className="text-xs text-[#77786D]">
                Rates applied automatically when customers select B&W, Color, A4, A3, or Legal papers.
              </span>
            </div>
          </div>
          <span className="text-[10px] bg-[#E7EBD9] text-[#424D32] px-2.5 py-1 rounded-full font-bold uppercase tracking-wider">
            Per-Page Rates
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 pt-1">
          {printServices.map((svc) => {
            const isEnabled = svc.is_enabled !== undefined ? Boolean(svc.is_enabled) : (svc.is_active !== undefined ? Boolean(svc.is_active) : true);
            const priceVal = svc.price_per_unit ?? svc.price ?? '';
            const unitLabel = svc.unit_type ?? svc.unit ?? 'page';

            return (
              <div
                key={svc.id}
                className={`p-4 rounded-xl border transition-all ${
                  isEnabled
                    ? 'border-[#E5E1D6] bg-[#F8F6F0]/50 hover:border-[#65734A]'
                    : 'border-dashed border-gray-300 bg-gray-50/50 opacity-60'
                }`}
              >
                <div className="flex items-start justify-between gap-2 mb-2">
                  <span className="font-bold text-xs text-[#424D32]">{svc.name}</span>
                  <button
                    type="button"
                    onClick={() => handleToggleService(svc.id)}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                      isEnabled ? 'bg-[#E7EBD9] text-[#424D32]' : 'bg-gray-200 text-gray-600'
                    }`}
                    title="Toggle active status"
                  >
                    {isEnabled ? 'Active' : 'Disabled'}
                  </button>
                </div>

                <div className="flex items-center gap-2 mt-3">
                  <span className="text-xs font-bold text-[#77786D]">Rate: ₹</span>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={priceVal}
                    onChange={(e) => handlePriceChange(svc.id, e.target.value)}
                    className="w-24 p-1.5 bg-white border border-[#E5E1D6] rounded-lg text-sm font-black text-[#424D32] focus:ring-2 focus:ring-[#65734A]"
                  />
                  <span className="text-xs text-[#77786D]">per {unitLabel}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* SECTION 2: BINDING & FINISHING SERVICES */}
      <div className="bg-white rounded-2xl border border-[#E5E1D6] p-5 sm:p-6 shadow-2xs space-y-4">
        <div className="flex items-center justify-between border-b border-[#E5E1D6] pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#E7EBD9] text-[#424D32] flex items-center justify-center font-bold">
              <BookOpen className="w-5 h-5 text-[#65734A]" />
            </div>
            <div>
              <h2 className="font-bold text-sm text-[#424D32]">Binding & Finishing Services</h2>
              <span className="text-xs text-[#77786D]">
                Charges added when customers request spiral binding, book binding, or lamination.
              </span>
            </div>
          </div>
          <span className="text-[10px] bg-[#E7EBD9] text-[#424D32] px-2.5 py-1 rounded-full font-bold uppercase tracking-wider">
            Finishing Options
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 pt-1">
          {finishingServices.map((svc) => {
            const isEnabled = svc.is_enabled !== undefined ? Boolean(svc.is_enabled) : (svc.is_active !== undefined ? Boolean(svc.is_active) : true);
            const priceVal = svc.price_per_unit ?? svc.price ?? '';
            const unitLabel = svc.unit_type ?? svc.unit ?? 'item';

            return (
              <div
                key={svc.id}
                className={`p-4 rounded-xl border transition-all ${
                  isEnabled
                    ? 'border-[#E5E1D6] bg-[#F8F6F0]/50 hover:border-[#65734A]'
                    : 'border-dashed border-gray-300 bg-gray-50/50 opacity-60'
                }`}
              >
                <div className="flex items-start justify-between gap-2 mb-2">
                  <span className="font-bold text-xs text-[#424D32]">{svc.name}</span>
                  <button
                    type="button"
                    onClick={() => handleToggleService(svc.id)}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                      isEnabled ? 'bg-[#E7EBD9] text-[#424D32]' : 'bg-gray-200 text-gray-600'
                    }`}
                    title="Toggle active status"
                  >
                    {isEnabled ? 'Active' : 'Disabled'}
                  </button>
                </div>

                <div className="flex items-center gap-2 mt-3">
                  <span className="text-xs font-bold text-[#77786D]">Rate: ₹</span>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={priceVal}
                    onChange={(e) => handlePriceChange(svc.id, e.target.value)}
                    className="w-24 p-1.5 bg-white border border-[#E5E1D6] rounded-lg text-sm font-black text-[#424D32] focus:ring-2 focus:ring-[#65734A]"
                  />
                  <span className="text-xs text-[#77786D]">per {unitLabel}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* SECTION 3: OTHER & CUSTOM SERVICES (IF ANY) */}
      {otherServices.length > 0 && (
        <div className="bg-white rounded-2xl border border-[#E5E1D6] p-5 sm:p-6 shadow-2xs space-y-4">
          <div className="flex items-center justify-between border-b border-[#E5E1D6] pb-3">
            <h2 className="font-bold text-sm text-[#424D32]">Other Custom Shop Services</h2>
            <span className="text-xs text-[#77786D]">{otherServices.length} custom service(s)</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {otherServices.map((svc) => (
              <div key={svc.id} className="p-4 rounded-xl border border-[#E5E1D6] bg-[#F8F6F0]/40 flex items-center justify-between">
                <div>
                  <h4 className="font-bold text-xs text-[#424D32]">{svc.name}</h4>
                  <p className="text-[11px] text-[#77786D] mt-0.5">₹{svc.price_per_unit} per {svc.unit_type}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setServiceToDelete(svc)}
                  className="p-1.5 text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg"
                  title="Remove Service"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SECTION 4: SHOP & COUNTER IDENTITY CONFIGURATION */}
      <div className="bg-white rounded-2xl border border-[#E5E1D6] p-5 sm:p-6 shadow-2xs space-y-4">
        <div className="flex items-center justify-between border-b border-[#E5E1D6] pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#E7EBD9] text-[#424D32] flex items-center justify-center font-bold">
              <Store className="w-5 h-5 text-[#65734A]" />
            </div>
            <div>
              <h2 className="font-bold text-sm text-[#424D32]">Shop & Website Identity Settings</h2>
              <span className="text-xs text-[#77786D]">
                Updates website title, customer mobile layout, and printed receipt header in real time.
              </span>
            </div>
          </div>
          <span className="text-[10px] bg-[#E7EBD9] text-[#424D32] px-2.5 py-1 rounded-full font-bold uppercase tracking-wider">
            Live Web Sync
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs pt-1">
          <div>
            <label className="block font-bold text-[#424D32] mb-1">
              Shop & Website Name * <span className="text-[#65734A] font-normal">(Live across app)</span>
            </label>
            <input
              type="text"
              required
              value={settings.shop_name || ''}
              onChange={(e) => setSettings({ ...settings, shop_name: e.target.value })}
              className="w-full p-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl font-bold text-[#424D32] focus:ring-2 focus:ring-[#65734A]"
              placeholder="e.g. Yash Xerox"
            />
          </div>

          <div>
            <label className="block font-bold text-[#424D32] mb-1">Tagline</label>
            <input
              type="text"
              value={settings.tagline || ''}
              onChange={(e) => setSettings({ ...settings, tagline: e.target.value })}
              className="w-full p-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl font-semibold text-[#424D32]"
              placeholder="e.g. Your documents, ready to print."
            />
          </div>

          <div>
            <label className="block font-bold text-[#424D32] mb-1">Contact Phone Number</label>
            <input
              type="text"
              value={settings.contact_phone || ''}
              onChange={(e) => setSettings({ ...settings, contact_phone: e.target.value })}
              className="w-full p-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl font-semibold text-[#424D32]"
              placeholder="e.g. +91 98765 43210"
            />
          </div>

          <div>
            <label className="block font-bold text-[#424D32] mb-1">Counter Address / Location</label>
            <input
              type="text"
              value={settings.contact_address || ''}
              onChange={(e) => setSettings({ ...settings, contact_address: e.target.value })}
              className="w-full p-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl font-semibold text-[#424D32]"
              placeholder="e.g. Shop 4, College Road"
            />
          </div>

          <div>
            <label className="block font-bold text-[#424D32] mb-1">Shop Working Hours</label>
            <input
              type="text"
              value={settings.business_hours || ''}
              onChange={(e) => setSettings({ ...settings, business_hours: e.target.value })}
              className="w-full p-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl font-semibold text-[#424D32]"
              placeholder="e.g. 8:00 AM - 9:00 PM"
            />
          </div>

          <div>
            <label className="block font-bold text-[#424D32] mb-1">Max Upload Limit per File (MB)</label>
            <input
              type="number"
              value={settings.max_upload_size_mb || 1024}
              onChange={(e) => setSettings({ ...settings, max_upload_size_mb: e.target.value })}
              className="w-full p-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl font-bold text-[#424D32]"
            />
          </div>
        </div>

        {/* Direct Shop Identity Save Button */}
        <div className="pt-2 border-t border-[#E5E1D6] flex justify-end">
          <button
            type="button"
            onClick={handleSaveShopSettings}
            disabled={isSaving}
            className="px-5 py-2.5 bg-[#424D32] hover:bg-[#292B25] text-white text-xs font-bold rounded-xl flex items-center gap-2 transition-colors shadow-2xs cursor-pointer"
          >
            <Save className={`w-3.5 h-3.5 ${isSaving ? 'animate-spin' : ''}`} />
            <span>{isSaving ? 'Updating Identity...' : 'Save Shop Identity & Name'}</span>
          </button>
        </div>
      </div>

      {/* BOTTOM ACTION BAR WITH BOTTOM SAVE BUTTON */}
      <div className="p-4 sm:p-5 bg-white rounded-2xl border border-[#E5E1D6] shadow-2xs flex flex-col sm:flex-row items-center justify-between gap-4">
        <div>
          <h3 className="font-bold text-sm text-[#424D32] font-serif-accent">Ready to apply these pricing & shop changes?</h3>
          <p className="text-xs text-[#77786D] mt-0.5">
            Saves all updated rates, binding options, and identity settings directly to the live customer portal.
          </p>
        </div>

        {/* BOTTOM SAVE BUTTON */}
        <button
          onClick={handleBulkSave}
          disabled={isSaving}
          className="w-full sm:w-auto px-6 py-3 bg-[#65734A] hover:bg-[#424D32] text-white text-xs font-bold rounded-xl flex items-center justify-center gap-2 transition-colors shadow-sm"
        >
          <Save className={`w-4 h-4 ${isSaving ? 'animate-spin' : ''}`} />
          <span>{isSaving ? 'Saving Changes...' : 'Save All Changes'}</span>
        </button>
      </div>

      {/* ADD SERVICE MODAL */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 border border-[#E5E1D6] shadow-2xl">
            <h3 className="font-bold text-base text-[#424D32] font-serif-accent mb-1">
              Add New Custom Service
            </h3>
            <p className="text-xs text-[#77786D] mb-4">
              Add specialized paper, premium print, or binding options.
            </p>

            <form onSubmit={handleAddService} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-semibold text-[#77786D] mb-1">Service Name *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Glossy Photo Paper Print"
                  value={newService.name}
                  onChange={(e) => setNewService({ ...newService, name: e.target.value })}
                  className="w-full p-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl font-bold text-[#424D32]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#77786D] mb-1">Category</label>
                  <select
                    value={newService.category}
                    onChange={(e) => setNewService({ ...newService, category: e.target.value })}
                    className="w-full p-2 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl font-medium text-[#424D32]"
                  >
                    <option value="print">Printing</option>
                    <option value="binding">Binding</option>
                    <option value="lamination">Lamination</option>
                    <option value="other">Other</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-[#77786D] mb-1">Charging Unit</label>
                  <select
                    value={newService.unitType}
                    onChange={(e) => setNewService({ ...newService, unitType: e.target.value })}
                    className="w-full p-2 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl font-medium text-[#424D32]"
                  >
                    <option value="page">Per Page</option>
                    <option value="sheet">Per Sheet</option>
                    <option value="item">Per Document / Item</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-[#77786D] mb-1">Price Per Unit (₹) *</label>
                <input
                  type="number"
                  step="0.5"
                  required
                  placeholder="e.g. 15.00"
                  value={newService.pricePerUnit}
                  onChange={(e) => setNewService({ ...newService, pricePerUnit: e.target.value })}
                  className="w-full p-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl font-bold text-[#424D32]"
                />
              </div>

              <div className="flex gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="flex-1 py-2.5 border border-[#E5E1D6] text-[#424D32] rounded-xl font-semibold hover:bg-[#F8F6F0]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 py-2.5 bg-[#65734A] hover:bg-[#424D32] text-white rounded-xl font-bold transition-colors shadow-xs"
                >
                  Create Service
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CUSTOM PROPER REMOVE SERVICE POPUP */}
      {serviceToDelete && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl max-w-sm w-full p-6 border border-[#E5E1D6] shadow-2xl text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center mx-auto border border-red-100">
              <Trash2 className="w-6 h-6" />
            </div>

            <div>
              <h3 className="font-bold text-base text-[#424D32] font-serif-accent">
                Remove Service
              </h3>
              <p className="text-xs text-[#77786D] mt-2 leading-relaxed">
                Are you sure you want to remove service <strong className="text-[#424D32]">"{serviceToDelete.name}"</strong>?
              </p>
            </div>

            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setServiceToDelete(null)}
                className="flex-1 py-2.5 px-4 border border-[#E5E1D6] text-[#424D32] hover:bg-[#F8F6F0] rounded-xl text-xs font-bold transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDeleteService}
                className="flex-1 py-2.5 px-4 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold transition-colors shadow-sm"
              >
                Remove
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
