import React, { useState, useEffect, useRef } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  QrCode,
  Download,
  Printer,
  Copy,
  Check,
  Edit2,
  ExternalLink,
  ShieldAlert,
  Sparkles,
  Info,
} from 'lucide-react';
import { qrApi, serviceApi, getCustomApiUrl } from '../../services/api';
import { getSocket } from '../../services/socket';

export default function QRCodeDashboard() {
  const computeDefaultQrUrl = () => {
    if (typeof window === 'undefined') return 'https://xerox-lovat.vercel.app/';
    const origin = window.location.origin;
    const customApi = localStorage.getItem('yx_api_url');
    const hasEnvApi = Boolean(import.meta.env.VITE_API_URL && import.meta.env.VITE_API_URL.trim());
    if (!hasEnvApi && customApi && customApi.trim()) {
      return `${origin}/?backend=${encodeURIComponent(customApi.trim().replace(/\/+$/, ''))}`;
    }
    return origin;
  };

  const [qrSettings, setQrSettings] = useState({
    qr_destination_url: computeDefaultQrUrl(),
    label: 'Permanent Counter QR Code',
  });
  const [networkFrontendUrl, setNetworkFrontendUrl] = useState('');
  const [shopName, setShopName] = useState('Yash Xerox');
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);

  // Edit Destination URL state
  const [showEditModal, setShowEditModal] = useState(false);
  const [newUrl, setNewUrl] = useState('');
  const [confirmEdit, setConfirmEdit] = useState(false);

  const posterRef = useRef(null);

  useEffect(() => {
    fetchQR();

    const socket = getSocket();
    const handleSettingsUpdate = (data) => {
      if (data?.shop_name) {
        setShopName(data.shop_name);
      }
    };
    socket.on('shop_settings:updated', handleSettingsUpdate);

    return () => {
      socket.off('shop_settings:updated', handleSettingsUpdate);
    };
  }, []);

  const fetchQR = async () => {
    try {
      setLoading(true);
      const [qrRes, settingsRes] = await Promise.allSettled([
        qrApi.getQRSettings(),
        serviceApi.getSettings(),
      ]);
      if (qrRes.status === 'fulfilled' && qrRes.value?.data?.success) {
        const qrData = qrRes.value.data.qr || qrRes.value.data.qrSettings || {};
        let destUrl = qrData.qr_destination_url || window.location.origin;
        // If running Vercel without VITE_API_URL, append active custom backend so customer phones auto-connect when scanning QR
        const customApi = getCustomApiUrl();
        const hasEnvApi = Boolean(import.meta.env.VITE_API_URL && import.meta.env.VITE_API_URL.trim());
        if (!hasEnvApi && customApi && destUrl.includes('vercel.app') && !destUrl.includes('backend=')) {
          const sep = destUrl.includes('?') ? '&' : '?';
          destUrl = `${destUrl}${sep}backend=${encodeURIComponent(customApi.replace(/\/+$/, ''))}`;
        }
        setQrSettings({
          ...qrData,
          qr_destination_url: destUrl,
          label: qrData.label || 'Permanent Counter QR Code',
        });
        setNewUrl(destUrl);
        if (qrRes.value.data.networkFrontendUrl) {
          setNetworkFrontendUrl(qrRes.value.data.networkFrontendUrl);
        }
      }
      if (settingsRes.status === 'fulfilled' && settingsRes.value.data.success) {
        setShopName(settingsRes.value.data.settings.shop_name || 'Yash Xerox');
      }
    } catch (e) {
      console.warn('Could not fetch QR settings:', e);
    } finally {
      setLoading(false);
    }
  };

  const handleQuickSwitchToNetwork = async () => {
    if (!networkFrontendUrl) return;
    try {
      const res = await qrApi.updateQRSettings({ qrDestinationUrl: networkFrontendUrl });
      if (res.data.success) {
        setQrSettings(res.data.qr);
        alert(`QR destination updated to Shop Wi-Fi URL: ${networkFrontendUrl}`);
      }
    } catch (e) {
      alert('Failed to update URL');
    }
  };

  const copyUrl = () => {
    navigator.clipboard.writeText(qrSettings.qr_destination_url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownloadSVG = () => {
    const svgElement = document.getElementById('permanent-qr-svg');
    if (!svgElement) return;

    const svgData = new XMLSerializer().serializeToString(svgElement);
    const blob = new Blob([svgData], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);

    const downloadLink = document.createElement('a');
    downloadLink.href = url;
    downloadLink.download = `YashXerox-Counter-QR-${Date.now()}.svg`;
    document.body.appendChild(downloadLink);
    downloadLink.click();
    document.body.removeChild(downloadLink);
  };

  const handlePrintPoster = () => {
    window.print();
  };

  const handleUrlSubmit = async (e) => {
    e.preventDefault();
    if (!confirmEdit) {
      alert('Please check the confirmation box acknowledging this modifies the counter destination.');
      return;
    }
    try {
      const res = await qrApi.updateQRSettings({ qrDestinationUrl: newUrl });
      if (res.data.success) {
        setQrSettings(res.data.qr);
        setShowEditModal(false);
        setConfirmEdit(false);
        alert('Permanent QR destination URL successfully updated!');
      }
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to update QR destination.');
    }
  };

  return (
    <div className="space-y-8">
      {/* Page Title */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#424D32] font-serif-accent tracking-tight">
            Permanent Counter QR Code
          </h1>
          <p className="text-xs text-[#77786D] mt-0.5">
            This QR code never expires. Place it on your counter, front door, or poster stand.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleDownloadSVG}
            className="px-3.5 py-2 bg-white border border-[#E5E1D6] hover:bg-[#F8F6F0] text-xs font-semibold text-[#424D32] rounded-xl flex items-center gap-1.5 transition-colors shadow-2xs"
          >
            <Download className="w-4 h-4 text-[#65734A]" />
            <span>Download SVG</span>
          </button>
          <button
            onClick={handlePrintPoster}
            className="px-3.5 py-2 bg-[#65734A] hover:bg-[#424D32] text-white text-xs font-bold rounded-xl flex items-center gap-1.5 transition-colors shadow-xs"
          >
            <Printer className="w-4 h-4" />
            <span>Print Counter Poster</span>
          </button>
        </div>
      </div>

      {/* Main Grid: QR Preview + Destination Control */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left: QR Code Card */}
        <div className="bg-white p-6 sm:p-8 rounded-2xl border border-[#E5E1D6] shadow-2xs text-center flex flex-col items-center justify-center">
          <div className="p-4 bg-white rounded-2xl border-2 border-[#E7EBD9] shadow-xs mb-4">
            <QRCodeSVG
              id="permanent-qr-svg"
              value={qrSettings.qr_destination_url}
              size={220}
              level="H"
              includeMargin={true}
              fgColor="#424D32"
            />
          </div>

          <span className="text-xs font-bold text-[#424D32] uppercase tracking-wider block mb-1">
            Permanent Counter Code
          </span>
          <p className="text-[11px] text-[#77786D] max-w-xs mb-4">
            Customers point their mobile camera at this code to immediately start uploading.
          </p>

          <div className="flex items-center gap-2 w-full max-w-sm">
            <div className="flex-1 px-3 py-2 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs text-[#424D32] font-mono truncate text-left">
              {qrSettings.qr_destination_url}
            </div>
            <button
              onClick={copyUrl}
              className="p-2 bg-[#E7EBD9] hover:bg-[#d9decb] text-[#424D32] rounded-xl border border-[#65734A] text-xs font-semibold"
              title="Copy URL"
            >
              {copied ? <Check className="w-4 h-4 text-green-700" /> : <Copy className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Right: Destination Details & Security Controls */}
        <div className="lg:col-span-2 bg-white p-6 sm:p-8 rounded-2xl border border-[#E5E1D6] shadow-2xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between pb-3 border-b border-[#E5E1D6] mb-4">
              <div>
                <h3 className="font-bold text-sm text-[#424D32]">QR Destination Configuration</h3>
                <span className="text-xs text-[#77786D]">Controls where the counter code routes customer phones</span>
              </div>
              <button
                onClick={() => setShowEditModal(true)}
                className="px-3 py-1.5 border border-[#E5E1D6] hover:bg-[#F8F6F0] text-[#424D32] rounded-xl text-xs font-semibold flex items-center gap-1.5"
              >
                <Edit2 className="w-3.5 h-3.5 text-[#65734A]" />
                <span>Change Target URL</span>
              </button>
            </div>

            <div className="space-y-4 text-xs">
              <div className="p-4 bg-[#F8F6F0] rounded-xl border border-[#E5E1D6]">
                <span className="text-[10px] uppercase font-bold text-[#77786D] tracking-wider block mb-1">
                  Current Destination Target
                </span>
                <a
                  href={qrSettings.qr_destination_url}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-sm font-bold text-[#65734A] hover:underline flex items-center gap-1"
                >
                  <span>{qrSettings.qr_destination_url}</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>

              {networkFrontendUrl && qrSettings.qr_destination_url !== networkFrontendUrl && (
                <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl flex items-center justify-between gap-3 text-blue-900">
                  <div className="min-w-0">
                    <span className="font-bold block text-xs">Shop Wi-Fi Network URL Detected</span>
                    <span className="text-[11px] text-blue-700 block truncate">
                      Allows customer phones on shop Wi-Fi to open the upload portal: <strong>{networkFrontendUrl}</strong>
                    </span>
                  </div>
                  <button
                    onClick={handleQuickSwitchToNetwork}
                    className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold text-xs flex-shrink-0 transition-colors shadow-2xs"
                  >
                    Use Wi-Fi URL
                  </button>
                </div>
              )}

              <div className="p-4 bg-[#E7EBD9]/60 rounded-xl border border-[#65734A]/20 text-[#424D32] space-y-2">
                <div className="font-bold flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-[#65734A]" />
                  <span>Permanent Reliability Guarantee</span>
                </div>
                <p className="text-[11px] leading-relaxed">
                  Even if prices are updated, new services are added, or dashboard designs are modified, this permanent counter QR code will continue to function seamlessly. You only need to print and laminate the counter poster once!
                </p>
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-[#E5E1D6] flex justify-end">
            <button
              onClick={handlePrintPoster}
              className="px-5 py-2.5 bg-[#424D32] hover:bg-[#424D32] text-white text-xs font-bold rounded-xl flex items-center gap-2 shadow-xs"
            >
              <Printer className="w-4 h-4" />
              <span>Preview & Print A4 Counter Poster</span>
            </button>
          </div>
        </div>
      </div>

      {/* PRINTABLE A4 COUNTER POSTER PREVIEW */}
      <div className="bg-white rounded-2xl border border-[#E5E1D6] p-6 sm:p-8 shadow-2xs">
        <h2 className="text-base font-bold text-[#424D32] font-serif-accent mb-1">
          Printable A4 Shop Counter Poster
        </h2>
        <p className="text-xs text-[#77786D] mb-6">
          High-resolution poster designed for your front shop window or counter stand.
        </p>

        {/* Poster Canvas container */}
        <div
          id="printable-poster"
          ref={posterRef}
          className="max-w-xl mx-auto bg-white p-8 sm:p-12 border-4 border-[#65734A] rounded-3xl text-center shadow-md"
        >
          {/* Shop Header */}
          <div className="inline-block px-4 py-1.5 bg-[#E7EBD9] text-[#424D32] rounded-full text-xs font-bold uppercase tracking-widest mb-3">
            Digital Xerox Counter
          </div>
          <h1 className="text-4xl sm:text-5xl font-black text-[#424D32] font-serif-accent tracking-tight">
            {shopName.toUpperCase()}
          </h1>
          <p className="text-sm font-semibold text-[#65734A] mt-1 tracking-wide uppercase">
            Scan & Upload Your Documents
          </p>

          {/* Large Center QR Code */}
          <div className="my-8 inline-block p-6 bg-white border-2 border-[#65734A] rounded-3xl shadow-sm">
            <QRCodeSVG
              value={qrSettings.qr_destination_url}
              size={240}
              level="H"
              includeMargin={false}
              fgColor="#424D32"
            />
          </div>

          {/* 5-Step Instructions */}
          <div className="text-left bg-[#F8F6F0] p-6 rounded-2xl border border-[#E5E1D6] mb-6">
            <h4 className="font-bold text-xs uppercase tracking-wider text-[#424D32] mb-3 text-center">
              Simple 5-Step Order Flow
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-[#424D32]">
              <div className="flex items-center gap-2.5">
                <span className="w-5 h-5 rounded-full bg-[#65734A] text-white flex items-center justify-center font-bold text-[10px]">1</span>
                <span>Scan this QR code</span>
              </div>
              <div className="flex items-center gap-2.5">
                <span className="w-5 h-5 rounded-full bg-[#65734A] text-white flex items-center justify-center font-bold text-[10px]">2</span>
                <span>Upload your documents</span>
              </div>
              <div className="flex items-center gap-2.5">
                <span className="w-5 h-5 rounded-full bg-[#65734A] text-white flex items-center justify-center font-bold text-[10px]">3</span>
                <span>Select print & binding options</span>
              </div>
              <div className="flex items-center gap-2.5">
                <span className="w-5 h-5 rounded-full bg-[#65734A] text-white flex items-center justify-center font-bold text-[10px]">4</span>
                <span>Receive your live token</span>
              </div>
              <div className="flex items-center gap-2.5 sm:col-span-2 justify-center pt-1 border-t border-[#E5E1D6]">
                <span className="w-5 h-5 rounded-full bg-[#424D32] text-white flex items-center justify-center font-bold text-[10px]">5</span>
                <span className="font-bold text-[#424D32]">Collect prints directly at the counter</span>
              </div>
            </div>
          </div>

          <div className="text-[11px] text-[#77786D]">
            Instant automated queueing • No manual WhatsApp downloads needed • High speed Xerox
          </div>
        </div>
      </div>

      {/* EDIT DESTINATION URL MODAL */}
      {showEditModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 border border-[#E5E1D6] shadow-xl">
            <h3 className="font-bold text-base text-[#424D32] font-serif-accent mb-1">
              Change QR Destination Target
            </h3>
            <p className="text-xs text-[#77786D] mb-4">
              Enter the full domain or IP address where your customer website is hosted.
            </p>

            <form onSubmit={handleUrlSubmit} className="space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-[#77786D] mb-1">
                  Destination URL *
                </label>
                <input
                  type="url"
                  required
                  placeholder="https://yashxerox.com/ or http://192.168.1.100:5173/"
                  value={newUrl}
                  onChange={(e) => setNewUrl(e.target.value)}
                  className="w-full p-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl font-mono text-xs focus:ring-2 focus:ring-[#65734A]"
                />
              </div>

              <div className="p-3 bg-amber-50 text-amber-900 border border-amber-200 rounded-xl space-y-1">
                <div className="font-bold flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-amber-700" />
                  <span>Important Confirmation</span>
                </div>
                <p className="text-[11px]">
                  Changing this URL will change the destination of newly scanned prints. Ensure the destination is live and accessible on mobile browsers.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="confirmEdit"
                  checked={confirmEdit}
                  onChange={(e) => setConfirmEdit(e.target.checked)}
                  className="rounded text-[#65734A]"
                />
                <label htmlFor="confirmEdit" className="text-[#424D32] font-medium">
                  I understand and confirm changing the counter QR destination
                </label>
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowEditModal(false)}
                  className="flex-1 py-2.5 border border-[#E5E1D6] text-[#424D32] rounded-xl font-semibold hover:bg-[#F8F6F0]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!confirmEdit}
                  className="flex-1 py-2.5 bg-[#65734A] hover:bg-[#424D32] disabled:opacity-50 text-white rounded-xl font-bold transition-colors shadow-xs"
                >
                  Save URL
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
