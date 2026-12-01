import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Printer,
  Plus,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Wifi,
  Usb,
  Network,
  Computer,
  Sparkles,
  KeyRound,
  FileText,
  Clock,
  HelpCircle,
  Play,
  ArrowRight,
  ArrowLeft,
  ShieldCheck,
  Check,
  Copy,
  Power,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  Sliders,
  Trash2,
  Globe,
  Radio,
} from 'lucide-react';
import { printerApi } from '../../services/api';
import { getSocket } from '../../services/socket';

export default function PrinterDashboard() {
  const [printers, setPrinters] = useState([]);
  const [agents, setAgents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [testingPrinterId, setTestingPrinterId] = useState(null);
  const [togglingPrinterId, setTogglingPrinterId] = useState(null);
  const [testResult, setTestResult] = useState(null);

  // Rename Printer Modal state
  const [renameTarget, setRenameTarget] = useState(null); // { id, name }
  const [renameValue, setRenameValue] = useState('');
  const [isRenaming, setIsRenaming] = useState(false);

  // Custom Delete Printer Modal state
  const [printerToDelete, setPrinterToDelete] = useState(null);
  const [isDeletingPrinter, setIsDeletingPrinter] = useState(false);

  // Pairing Modal state
  const [showPairModal, setShowPairModal] = useState(false);
  const [pairingCode, setPairingCode] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [pairingExpiresAt, setPairingExpiresAt] = useState('');

  // 3-Step "Add New Printer" Wizard State
  const [showAddWizard, setShowAddWizard] = useState(false);
  const [wizardStep, setWizardStep] = useState(1); // 1: Connection Type, 2: Auto-Scan & Select, 3: Nickname & Capabilities
  const [connectionType, setConnectionType] = useState('auto'); // 'usb', 'wifi', 'auto'
  const [detectedPrinters, setDetectedPrinters] = useState([]);
  const [discoveryMessage, setDiscoveryMessage] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [selectedDiscoveredPrinter, setSelectedDiscoveredPrinter] = useState(null);
  const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);

  // Wi-Fi / Network Direct Setup State
  const [wifiMode, setWifiMode] = useState('scan'); // 'scan' | 'manual'
  const [manualIp, setManualIp] = useState('');
  const [manualPort, setManualPort] = useState('9100');
  const [isTestingNetwork, setIsTestingNetwork] = useState(false);
  const [networkTestResult, setNetworkTestResult] = useState(null);

  // New Printer Form State
  const [newPrinterForm, setNewPrinterForm] = useState({
    name: '',
    model: '',
    windowsPrinterName: '',
    ppmSpeed: 25,
    isDefault: false,
    isDefaultBw: false,
    isDefaultColour: false,
    role: 'both',
    supportedSizes: ['A4', 'A3', 'Legal', 'A5'],
    capabilityMode: 'both', // 'bw', 'colour', 'both'
    connectionType: 'usb',
  });

  useEffect(() => {
    fetchPrinters();
    fetchAgents();

    const socket = getSocket();
    const handleUpdate = () => {
      fetchPrinters();
      fetchAgents();
    };
    const handleTestResult = (data) => {
      setTestResult(data);
      setTestingPrinterId(null);
      setTimeout(() => setTestResult(null), 6000);
    };

    socket.on('printers:updated', handleUpdate);
    socket.on('agents:updated', handleUpdate);
    socket.on('printer:status_change', handleUpdate);
    socket.on('printer:test_result', handleTestResult);

    const intervalId = setInterval(() => {
      if (!socket.connected || socket.isFallback) {
        fetchPrinters(true);
        fetchAgents();
      }
    }, 3000);

    return () => {
      clearInterval(intervalId);
      socket.off('printers:updated', handleUpdate);
      socket.off('agents:updated', handleUpdate);
      socket.off('printer:status_change', handleUpdate);
      socket.off('printer:test_result', handleTestResult);
    };
  }, []);

  const fetchPrinters = async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      const res = await printerApi.getPrinters();
      if (res.data.success) {
        setPrinters(res.data.printers || []);
      }
    } catch (err) {
      console.error('Fetch Printers Error:', err);
    } finally {
      setLoading(false);
    }
  };

  const fetchAgents = async () => {
    try {
      const res = await printerApi.getAgents();
      if (res.data.success) {
        setAgents(res.data.agents || []);
      }
    } catch (err) {
      console.warn('Could not fetch paired PCs:', err);
    }
  };

  const handleRevokeAgent = async (agent) => {
    try {
      await printerApi.revokeAgent(agent.id);
      fetchAgents();
      fetchPrinters();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to revoke PC access.');
    }
  };

  const handleRenameSubmit = async (e) => {
    e.preventDefault();
    if (!renameTarget || !renameValue.trim()) return;
    setIsRenaming(true);
    try {
      await printerApi.updatePrinter(renameTarget.id, { name: renameValue.trim() });
      setRenameTarget(null);
      fetchPrinters();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to rename printer.');
    } finally {
      setIsRenaming(false);
    }
  };

  // Auto-scan system printers using genuine hardware discovery from paired Windows Agent
  const handleAutoScanPrinters = async (specificType = null) => {
    setIsScanning(true);
    setDiscoveryMessage('');
    fetchAgents();
    const typeToScan = specificType || connectionType;
    try {
      const res = await printerApi.getSystemPrinters({ type: typeToScan });
      if (res.data?.success && Array.isArray(res.data.printers)) {
        let validPrinters = res.data.printers;
        if (typeToScan === 'wifi') {
          validPrinters = validPrinters.filter(
            (p) =>
              p.suggestedType === 'network' ||
              p.suggestedType === 'wifi' ||
              (p.portName &&
                (p.portName.toUpperCase().includes('IP_') ||
                  p.portName.includes('.') ||
                  p.portName.toUpperCase().startsWith('WSD') ||
                  p.portName.toUpperCase().startsWith('TCP')))
          );
        } else if (typeToScan === 'usb') {
          validPrinters = validPrinters.filter(
            (p) =>
              p.suggestedType === 'usb' ||
              (p.portName &&
                (p.portName.toUpperCase().startsWith('USB') ||
                  p.portName.toUpperCase().startsWith('DOT4') ||
                  p.portName.toUpperCase().startsWith('LPT')))
          );
        }
        setDetectedPrinters(validPrinters);
        if (res.data.message) setDiscoveryMessage(res.data.message);
      } else {
        setDetectedPrinters([]);
        if (res.data?.message) setDiscoveryMessage(res.data.message);
      }
    } catch (err) {
      console.error('Scan error:', err);
      setDetectedPrinters([]);
      setDiscoveryMessage(err.response?.data?.message || 'Could not query connected Windows printers.');
    } finally {
      setIsScanning(false);
    }
  };

  // Test Network / Wi-Fi IP directly
  const handleTestNetworkPrinter = async (e) => {
    if (e) e.preventDefault();
    if (!manualIp || !manualIp.trim()) {
      alert('Please enter printer IP address or hostname.');
      return;
    }
    setIsTestingNetwork(true);
    setNetworkTestResult(null);
    try {
      const res = await printerApi.testNetworkPrinter({
        host: manualIp.trim(),
        port: manualPort || 9100,
      });
      setNetworkTestResult({ success: true, message: res.data.message });
    } catch (err) {
      setNetworkTestResult({
        success: false,
        message: err.response?.data?.message || 'Network test failed. Printer unreachable.',
      });
    } finally {
      setIsTestingNetwork(false);
    }
  };

  // Select printer from discovered list
  const handleSelectDiscoveredPrinter = (printer) => {
    setSelectedDiscoveredPrinter(printer);
    setNewPrinterForm((prev) => ({
      ...prev,
      name: printer.name,
      model: printer.driverName || 'Standard Office Printer',
      windowsPrinterName: printer.name,
      driverName: printer.driverName || '',
      portName: printer.portName || '',
      agentId: printer.agentId || null,
      connectionType: printer.suggestedType || connectionType,
    }));
    setWizardStep(3);
  };

  // Select printer from manual IP setup
  const handleSelectManualNetworkPrinter = () => {
    const printerName = `Network Xerox (${manualIp.trim()})`;
    setSelectedDiscoveredPrinter({
      name: printerName,
      driverName: 'Generic Network PCL6 / RAW',
      portName: `IP_${manualIp.trim()}`,
      suggestedType: 'wifi',
    });
    setNewPrinterForm((prev) => ({
      ...prev,
      name: printerName,
      model: 'Network Office Xerox / Multi-Function',
      windowsPrinterName: printerName,
      connectionType: 'wifi',
    }));
    setWizardStep(3);
  };

  // Toggle Printer Online / Disconnected (Paused)
  const handleToggleOnlineStatus = async (printerId, currentOnline) => {
    setTogglingPrinterId(printerId);
    try {
      const res = await printerApi.toggleStatus(printerId);
      if (res.data.success) {
        setPrinters((prev) =>
          prev.map((p) =>
            p.id === printerId
              ? {
                  ...p,
                  is_online: res.data.printer.is_online,
                  status: res.data.printer.status,
                }
              : p
          )
        );
      }
    } catch (err) {
      console.error('Toggle status error:', err);
      alert('Failed to update printer connection status.');
    } finally {
      setTogglingPrinterId(null);
    }
  };

  const handleTestPrint = async (printerId) => {
    setTestingPrinterId(printerId);
    setTestResult(null);
    try {
      const res = await printerApi.testPrint(printerId);
      setTestResult({ success: true, message: res.data.message });
    } catch (err) {
      setTestResult({ success: false, message: err.response?.data?.message || 'Test print failed.' });
      setTestingPrinterId(null);
    }
  };

  const handleGeneratePairing = async () => {
    try {
      const res = await printerApi.generatePairing();
      if (res.data.success) {
        setPairingCode(res.data.pairingCode);
        setPairingExpiresAt(res.data.expiresAt);
        setShowPairModal(true);
      }
    } catch (err) {
      alert('Failed to generate pairing code.');
    }
  };

  const handleSetDefault = async (printerId) => {
    try {
      await printerApi.updatePrinter(printerId, { isDefault: true });
      fetchPrinters();
    } catch (err) {
      alert('Failed to set default printer.');
    }
  };

  const handleSetDefaultBw = async (printerId) => {
    try {
      await printerApi.updatePrinter(printerId, { isDefaultBw: true });
      fetchPrinters();
    } catch (err) {
      alert('Failed to set Default B&W printer.');
    }
  };

  const handleSetDefaultColour = async (printerId) => {
    try {
      await printerApi.updatePrinter(printerId, { isDefaultColour: true });
      fetchPrinters();
    } catch (err) {
      alert('Failed to set Default Color printer.');
    }
  };

  const handleToggleSupportedSize = async (printerId, currentSizes, sizeToToggle) => {
    try {
      const sizes = Array.isArray(currentSizes) ? [...currentSizes] : ['A4', 'A3', 'Legal', 'A5'];
      const nextSizes = sizes.includes(sizeToToggle)
        ? sizes.filter(s => s !== sizeToToggle)
        : [...sizes, sizeToToggle];
      if (nextSizes.length === 0) {
        alert('Printer must support at least one paper size.');
        return;
      }
      await printerApi.updatePrinter(printerId, { supportedSizes: nextSizes });
      fetchPrinters();
    } catch (err) {
      alert('Failed to update supported paper sizes.');
    }
  };

  // Open custom modal for printer removal (replaces browser confirm)
  const handleDisconnect = (printerId, printerName) => {
    setPrinterToDelete({ id: printerId, name: printerName });
  };

  // Confirm delete printer from custom modal
  const confirmDeletePrinter = async () => {
    if (!printerToDelete) return;
    setIsDeletingPrinter(true);
    try {
      await printerApi.deletePrinter(printerToDelete.id);
      setPrinterToDelete(null);
      fetchPrinters();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to remove printer.');
    } finally {
      setIsDeletingPrinter(false);
    }
  };

  // Submit Add Printer Wizard
  const handleWizardSubmit = async (e) => {
    e.preventDefault();
    try {
      const capabilities = {
        bw: newPrinterForm.capabilityMode === 'bw' || newPrinterForm.capabilityMode === 'both',
        colour: newPrinterForm.capabilityMode === 'colour' || newPrinterForm.capabilityMode === 'both',
        duplex: true,
        sizes: newPrinterForm.supportedSizes || ['A4', 'A3', 'A5', 'Legal'],
      };

      await printerApi.addPrinter({
        name: newPrinterForm.name.trim() || newPrinterForm.windowsPrinterName,
        model: newPrinterForm.model.trim() || 'Standard Printer',
        windowsPrinterName: newPrinterForm.windowsPrinterName.trim(),
        driverName: newPrinterForm.driverName || undefined,
        portName: newPrinterForm.portName || undefined,
        agentId: newPrinterForm.agentId || undefined,
        connectionType: newPrinterForm.connectionType || 'usb',
        ppmSpeed: parseInt(newPrinterForm.ppmSpeed, 10) || 25,
        isDefault: newPrinterForm.isDefault,
        isDefaultBw: newPrinterForm.isDefaultBw,
        isDefaultColour: newPrinterForm.isDefaultColour,
        role: newPrinterForm.role || newPrinterForm.capabilityMode || 'both',
        supportedSizes: newPrinterForm.supportedSizes || ['A4', 'A3', 'Legal', 'A5'],
        capabilities,
      });

      setShowAddWizard(false);
      setWizardStep(1);
      setSelectedDiscoveredPrinter(null);
      fetchPrinters();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to register printer.');
    }
  };

  const copyCodeToClipboard = () => {
    navigator.clipboard.writeText(pairingCode);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  };

  const getConnectionIcon = (type) => {
    switch (type) {
      case 'usb':
        return <Usb className="w-4 h-4 text-[#65734A]" />;
      case 'wifi':
        return <Wifi className="w-4 h-4 text-blue-600" />;
      case 'network':
      case 'lan':
        return <Network className="w-4 h-4 text-purple-600" />;
      default:
        return <Computer className="w-4 h-4 text-[#77786D]" />;
    }
  };

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#424D32] font-serif-accent tracking-tight">
            Connected Printer Management
          </h1>
          <p className="text-xs text-[#77786D] mt-0.5">
            Auto-detect printers, manage USB & Wi-Fi queues, and toggle active printer routing.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {/* Pairing Code Generator */}
          <button
            onClick={handleGeneratePairing}
            className="px-3.5 py-2 bg-[#E7EBD9] hover:bg-[#d9decb] text-[#424D32] border border-[#65734A] text-xs font-bold rounded-xl flex items-center gap-1.5 transition-colors shadow-2xs"
          >
            <KeyRound className="w-4 h-4" />
            <span>Pair Windows Agent</span>
          </button>

          {/* Add Printer Guided Wizard */}
          <button
            onClick={() => {
              setShowAddWizard(true);
              setWizardStep(1);
              handleAutoScanPrinters();
            }}
            className="px-3.5 py-2 bg-[#65734A] hover:bg-[#424D32] text-white text-xs font-bold rounded-xl flex items-center gap-1.5 transition-colors shadow-xs"
          >
            <Plus className="w-4 h-4" />
            <span>Add New Printer</span>
          </button>
        </div>
      </div>

      {/* Test Print Toast Notification */}
      {testResult && (
        <motion.div
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          className={`p-4 rounded-xl border text-xs font-semibold flex items-center justify-between ${
            testResult.success
              ? 'bg-green-50 border-green-200 text-green-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {testResult.success ? <CheckCircle2 className="w-4 h-4 text-green-600" /> : <AlertCircle className="w-4 h-4 text-red-600" />}
            <span>{testResult.message || (testResult.success ? 'Test print successfully spooled!' : 'Test print failed')}</span>
          </div>
          <button onClick={() => setTestResult(null)} className="text-xs font-bold">✕</button>
        </motion.div>
      )}

      {/* Connected Windows Shop PCs (Agents) Section */}
      <div className="bg-white rounded-2xl border border-[#E5E1D6] p-4 sm:p-5 shadow-2xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Computer className="w-4 h-4 text-[#65734A]" />
            <h2 className="text-sm font-bold text-[#424D32]">
              Shop Windows PC Agents ({agents.filter((a) => !a.isRevoked).length})
            </h2>
          </div>
          <span className="text-[11px] text-[#77786D]">
            {agents.some((a) => a.isActive && !a.isRevoked)
              ? '🟢 Windows Print Spooler Agent Online'
              : '🟠 No Windows Agent Online — Click "Pair Windows Agent" or start the agent on your shop PC'}
          </span>
        </div>

        {agents.filter((a) => !a.isRevoked).length === 0 ? (
          <div className="p-3 bg-[#F8F6F0] rounded-xl border border-[#E5E1D6] text-xs text-[#77786D] flex items-center justify-between gap-3">
            <span>No Windows shop PC paired yet. Pair Yash Xerox&apos;s PC to discover real USB &amp; Wi-Fi printers.</span>
            <button
              type="button"
              onClick={handleGeneratePairing}
              className="px-3 py-1.5 bg-[#65734A] text-white rounded-lg font-bold text-[11px] flex-shrink-0"
            >
              Pair PC Now
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {agents
              .filter((a) => !a.isRevoked)
              .map((ag) => (
                <div
                  key={ag.id}
                  className={`p-3 rounded-xl border flex items-center justify-between gap-3 text-xs ${
                    ag.isActive ? 'bg-[#F8F6F0] border-[#65734A]/40' : 'bg-amber-50/40 border-amber-200'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-2 h-2 rounded-full flex-shrink-0 ${
                          ag.isActive ? 'bg-green-600 animate-pulse' : 'bg-amber-500'
                        }`}
                      />
                      <span className="font-bold text-[#424D32] truncate">{ag.machineName}</span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          ag.isActive ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {ag.isActive ? 'Online' : 'Offline'}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#77786D] mt-0.5 truncate">
                      {ag.installedPrinters?.length || 0} Windows printer(s) detected
                      {ag.lastHeartbeatAt
                        ? ` • Last seen ${new Date(ag.lastHeartbeatAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}`
                        : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRevokeAgent(ag)}
                    className="px-2.5 py-1 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-lg text-[11px] font-bold flex-shrink-0"
                    title="Immediately revoke this Windows PC's access"
                  >
                    Revoke PC
                  </button>
                </div>
              ))}
          </div>
        )}
      </div>

      {/* Printers Fleet Grid */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold uppercase tracking-wider text-[#77786D]">
            Registered Physical Printers ({printers.length})
          </h2>
          <span className="text-[11px] text-[#77786D]">
            Use toggle to Pause / Resume routing
          </span>
        </div>

        {loading ? (
          <div className="text-center py-12">
            <RefreshCw className="w-6 h-6 text-[#65734A] animate-spin mx-auto mb-2" />
            <p className="text-xs text-[#77786D]">Querying printer spoolers...</p>
          </div>
        ) : printers.length === 0 ? (
          <div className="bg-white rounded-2xl border border-[#E5E1D6] p-8 text-center">
            <Printer className="w-10 h-10 text-[#C7C3B7] mx-auto mb-2" />
            <p className="text-sm font-bold text-[#424D32]">No printers registered yet</p>
            <p className="text-xs text-[#77786D] mt-1 mb-4">Click "Add New Printer" to auto-detect and connect your shop printer.</p>
            <button
              onClick={() => {
                setShowAddWizard(true);
                setWizardStep(1);
                handleAutoScanPrinters();
              }}
              className="px-4 py-2 bg-[#65734A] text-white text-xs font-bold rounded-xl"
            >
              Start Printer Setup Wizard
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {printers.map((printer) => {
              const isDefault = printer.is_default;
              const isOnline = printer.is_online !== false && printer.status !== 'disconnected';
              const isBusy = printer.status === 'busy' || printer.status === 'printing';

              return (
                <div
                  key={printer.id}
                  className={`bg-white rounded-2xl border p-5 shadow-2xs relative flex flex-col justify-between transition-all ${
                    !isOnline ? 'border-amber-200 bg-amber-50/20' : isDefault ? 'border-[#65734A] ring-1 ring-[#E7EBD9]' : 'border-[#E5E1D6]'
                  }`}
                >
                  <div className="absolute -top-2.5 right-4 flex items-center gap-1.5 flex-wrap justify-end">
                    {isDefault && (
                      <span className="bg-[#65734A] text-white text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full shadow-2xs">
                        Default
                      </span>
                    )}
                    {printer.is_default_bw && (
                      <span className="bg-slate-800 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow-2xs">
                        B&W Default
                      </span>
                    )}
                    {printer.is_default_colour && (
                      <span className="bg-amber-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow-2xs">
                        Color Default
                      </span>
                    )}
                  </div>

                  <div>
                    {/* Header: Icon, Name & Online Toggle */}
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div className="flex items-center gap-2.5">
                        <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${
                          isOnline ? 'bg-[#E7EBD9] text-[#65734A]' : 'bg-gray-100 text-gray-400'
                        }`}>
                          <Printer className="w-5 h-5" />
                        </div>
                        <div>
                          <h3 className="font-bold text-sm text-[#424D32] leading-tight line-clamp-1">
                            {printer.name}
                          </h3>
                          <span className="text-[11px] text-[#77786D]">{printer.model}</span>
                        </div>
                      </div>

                      {/* Connect / Disconnect Authority Switch */}
                      <button
                        type="button"
                        disabled={togglingPrinterId === printer.id}
                        onClick={() => handleToggleOnlineStatus(printer.id, isOnline)}
                        className={`text-[10px] font-bold px-2.5 py-1 rounded-full uppercase tracking-wider flex items-center gap-1.5 transition-all shadow-2xs ${
                          togglingPrinterId === printer.id
                            ? 'bg-gray-100 text-gray-500'
                            : isOnline
                            ? 'bg-green-100 hover:bg-green-200 text-green-800'
                            : 'bg-amber-100 hover:bg-amber-200 text-amber-800'
                        }`}
                        title={isOnline ? 'Click to Disconnect / Pause queue' : 'Click to Reconnect (Online)'}
                      >
                        <span
                          className={`w-2 h-2 rounded-full ${
                            isOnline ? 'bg-green-600 animate-pulse' : 'bg-amber-600'
                          }`}
                        />
                        <span>{isOnline ? 'Online' : 'Disconnected'}</span>
                      </button>
                    </div>

                    {/* Details Info */}
                    <div className="bg-[#F8F6F0] rounded-xl p-3 my-3 text-xs space-y-2 border border-[#E5E1D6]">
                      <div className="flex items-center justify-between text-[#77786D]">
                        <span>Connection:</span>
                        <span className="font-semibold text-[#424D32] flex items-center gap-1 capitalize">
                          {getConnectionIcon(printer.connection_type)}
                          {printer.connection_type}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[#77786D]">
                        <span>System Driver:</span>
                        <span className="font-semibold text-[#424D32] truncate max-w-[150px]">
                          {printer.windows_printer_name}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[#77786D]">
                        <span>Status:</span>
                        <span className={`font-bold ${isOnline ? 'text-[#424D32]' : 'text-amber-700'}`}>
                          {isOnline ? (isBusy ? 'Printing / Busy' : 'Ready / Idle') : 'Offline / Disconnected'}
                        </span>
                      </div>

                      {printer.last_error && (
                        <div className="p-2 bg-red-50 border border-red-200 rounded-lg text-[11px] text-red-700 font-medium">
                          {printer.last_error}
                        </div>
                      )}

                      {/* Smart Routing & Supported Sizes */}
                      <div className="pt-2 border-t border-[#E5E1D6] space-y-1.5">
                        <div className="flex items-center justify-between text-[#77786D]">
                          <span className="text-[11px] font-semibold">Smart Routing:</span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleSetDefaultBw(printer.id)}
                              className={`px-2 py-0.5 rounded text-[10px] font-bold transition-all ${
                                printer.is_default_bw ? 'bg-slate-800 text-white' : 'bg-white text-gray-600 border border-[#E5E1D6] hover:bg-gray-100'
                              }`}
                              title="Set as Default B&W Printer"
                            >
                              {printer.is_default_bw ? '✓ B&W Default' : '+ Set B&W'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSetDefaultColour(printer.id)}
                              className={`px-2 py-0.5 rounded text-[10px] font-bold transition-all ${
                                printer.is_default_colour ? 'bg-amber-600 text-white' : 'bg-white text-gray-600 border border-[#E5E1D6] hover:bg-gray-100'
                              }`}
                              title="Set as Default Color Printer"
                            >
                              {printer.is_default_colour ? '✓ Color Default' : '+ Set Color'}
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center justify-between text-[#77786D]">
                          <span className="text-[11px] font-semibold">Sizes:</span>
                          <div className="flex items-center gap-1">
                            {['A4', 'A3', 'Legal', 'A5'].map((sz) => {
                              const supported = (printer.supported_sizes || ['A4', 'A3', 'Legal', 'A5']).includes(sz);
                              return (
                                <button
                                  key={sz}
                                  type="button"
                                  onClick={() => handleToggleSupportedSize(printer.id, printer.supported_sizes, sz)}
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold transition-all ${
                                    supported
                                      ? sz === 'A3' ? 'bg-red-100 text-red-800 border border-red-300 font-extrabold' : 'bg-[#E7EBD9] text-[#424D32] border border-[#65734A]/30'
                                      : 'bg-white text-gray-400 border border-gray-200'
                                  }`}
                                  title={`Click to toggle ${sz} support`}
                                >
                                  {sz}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-[#77786D] pt-1.5 border-t border-[#E5E1D6]">
                        <span>Jobs Done / Queued:</span>
                        <span className="font-bold text-[#424D32]">
                          {printer.total_jobs_completed} done / {printer.queued_jobs_count || 0} in queue
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Action Buttons */}
                  <div className="pt-2 flex flex-wrap items-center gap-2 border-t border-[#E5E1D6]">
                    <button
                      type="button"
                      disabled={testingPrinterId === printer.id || !isOnline}
                      onClick={() => handleTestPrint(printer.id)}
                      className="flex-1 py-1.5 bg-[#F8F6F0] hover:bg-[#E7EBD9] text-[#424D32] border border-[#E5E1D6] rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>{testingPrinterId === printer.id ? 'Printing...' : 'Test Print'}</span>
                    </button>

                    {!isDefault && isOnline && (
                      <button
                        type="button"
                        onClick={() => handleSetDefault(printer.id)}
                        className="py-1.5 px-3 border border-[#E5E1D6] hover:bg-[#F8F6F0] text-[#77786D] rounded-xl text-xs font-medium"
                        title="Make Default"
                      >
                        Set Default
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setRenameTarget({ id: printer.id, name: printer.name });
                        setRenameValue(printer.name);
                      }}
                      className="py-1.5 px-2.5 border border-[#E5E1D6] hover:bg-[#F8F6F0] text-[#424D32] rounded-xl text-xs font-medium"
                      title="Rename printer"
                    >
                      Rename
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDisconnect(printer.id, printer.name)}
                      className="py-1.5 px-2.5 text-red-600 hover:bg-red-50 rounded-xl text-xs font-semibold"
                      title="Remove printer"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 3-STEP BEGINNER FRIENDLY "ADD NEW PRINTER" WIZARD MODAL */}
      {showAddWizard && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 sm:p-7 border border-[#E5E1D6] shadow-2xl relative my-8">
            {/* Wizard Step Progress Tracker */}
            <div className="flex items-center justify-between mb-5 pb-3 border-b border-[#E5E1D6]">
              <div>
                <span className="text-[10px] uppercase font-bold tracking-wider text-[#65734A] block">
                  Add Printer Wizard • Step {wizardStep} of 3
                </span>
                <h3 className="font-bold text-lg text-[#424D32] font-serif-accent">
                  {wizardStep === 1 && 'Step 1: Choose Connection Type'}
                  {wizardStep === 2 && 'Step 2: Auto-Detect & Select Printer'}
                  {wizardStep === 3 && 'Step 3: Nickname & Preferences'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowAddWizard(false)}
                className="text-[#77786D] hover:text-[#424D32] p-1.5 rounded-lg text-sm font-bold"
              >
                ✕
              </button>
            </div>

            {/* STEP 1: CONNECTION TYPE SELECTION */}
            {wizardStep === 1 && (
              <div className="space-y-3.5 text-xs">
                <p className="text-[#77786D]">
                  How is your printer connected to this shop computer? Choose an option:
                </p>

                <div className="grid grid-cols-1 gap-2.5">
                  {/* Card 1: USB */}
                  <div
                    onClick={() => {
                      setConnectionType('usb');
                      setWizardStep(2);
                      handleAutoScanPrinters('usb');
                    }}
                    className="p-4 rounded-2xl border-2 border-[#E5E1D6] hover:border-[#65734A] bg-[#F8F6F0] hover:bg-[#E7EBD9]/40 cursor-pointer transition-all flex items-start gap-3.5"
                  >
                    <div className="w-10 h-10 rounded-xl bg-white text-[#65734A] flex items-center justify-center flex-shrink-0 shadow-2xs">
                      <Usb className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="font-bold text-sm text-[#424D32]">USB Cable Printer</h4>
                        <span className="text-[10px] bg-[#E7EBD9] text-[#424D32] px-2 py-0.5 rounded-full font-bold">
                          Plug & Play
                        </span>
                      </div>
                      <p className="text-[#77786D] text-xs mt-0.5">
                        Printer is plugged directly into this computer via USB cable (USB001 / DOT4).
                      </p>
                    </div>
                  </div>

                  {/* Card 2: Wi-Fi / Network */}
                  <div
                    onClick={() => {
                      setConnectionType('wifi');
                      setWifiMode('scan');
                      setWizardStep(2);
                      handleAutoScanPrinters('wifi');
                    }}
                    className="p-4 rounded-2xl border-2 border-[#E5E1D6] hover:border-blue-500 bg-[#F8F6F0] hover:bg-blue-50/40 cursor-pointer transition-all flex items-start gap-3.5"
                  >
                    <div className="w-10 h-10 rounded-xl bg-white text-blue-600 flex items-center justify-center flex-shrink-0 shadow-2xs">
                      <Wifi className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="font-bold text-sm text-[#424D32]">Wi-Fi / Office Network Printer</h4>
                        <span className="text-[10px] bg-blue-100 text-blue-800 px-2 py-0.5 rounded-full font-bold">
                          LAN / Wi-Fi IP
                        </span>
                      </div>
                      <p className="text-[#77786D] text-xs mt-0.5">
                        Connect via local Wi-Fi router, WSD network discovery, or direct printer IP address.
                      </p>
                    </div>
                  </div>

                  {/* Card 3: Auto-Detect (Recommended) */}
                  <div
                    onClick={() => {
                      setConnectionType('auto');
                      setWizardStep(2);
                      handleAutoScanPrinters('auto');
                    }}
                    className="p-4 rounded-2xl border-2 border-[#65734A] bg-[#E7EBD9]/30 hover:bg-[#E7EBD9]/60 cursor-pointer transition-all flex items-start gap-3.5"
                  >
                    <div className="w-10 h-10 rounded-xl bg-[#65734A] text-white flex items-center justify-center flex-shrink-0 shadow-2xs">
                      <Sparkles className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="font-bold text-sm text-[#424D32]">Auto-Detect All Printers</h4>
                        <span className="text-[10px] bg-[#65734A] text-white px-2 py-0.5 rounded-full font-bold">
                          Recommended
                        </span>
                      </div>
                      <p className="text-[#424D32] text-xs mt-0.5">
                        Automatically scan this Windows PC Spooler for all ready and installed printers.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* STEP 2: AUTO-SCAN & SELECT PRINTER */}
            {wizardStep === 2 && (
              <div className="space-y-4 text-xs">
                {/* Mode Indicator & Switcher for Wi-Fi */}
                {connectionType === 'wifi' ? (
                  <div className="space-y-3">
                    <div className="flex bg-[#F8F6F0] p-1 rounded-xl border border-[#E5E1D6]">
                      <button
                        type="button"
                        onClick={() => {
                          setWifiMode('scan');
                          handleAutoScanPrinters('wifi');
                        }}
                        className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all ${
                          wifiMode === 'scan' ? 'bg-[#65734A] text-white shadow-2xs' : 'text-[#77786D]'
                        }`}
                      >
                        Auto-Scan Network
                      </button>
                      <button
                        type="button"
                        onClick={() => setWifiMode('manual')}
                        className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-all ${
                          wifiMode === 'manual' ? 'bg-[#65734A] text-white shadow-2xs' : 'text-[#77786D]'
                        }`}
                      >
                        Enter Printer IP Address
                      </button>
                    </div>

                    {wifiMode === 'manual' && (
                      <div className="bg-[#FFFFFF] p-4 rounded-2xl border border-[#E5E1D6] space-y-3">
                        <div className="flex items-center gap-2 text-[#424D32] font-bold">
                          <Globe className="w-4 h-4 text-blue-600" />
                          <span>Direct IP / RAW Port 9100 Connection</span>
                        </div>
                        <p className="text-[#77786D] text-[11px]">
                          Enter the static or DHCP IP assigned to your Xerox/network printer on your Wi-Fi router.
                        </p>

                        <div className="grid grid-cols-3 gap-2">
                          <div className="col-span-2">
                            <label className="block text-[10px] font-bold text-[#77786D] mb-1">
                              Printer IP Address *
                            </label>
                            <input
                              type="text"
                              placeholder="e.g. 192.168.1.100"
                              value={manualIp}
                              onChange={(e) => setManualIp(e.target.value)}
                              className="w-full p-2 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs font-mono font-bold text-[#424D32]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-[#77786D] mb-1">Port</label>
                            <input
                              type="text"
                              value={manualPort}
                              onChange={(e) => setManualPort(e.target.value)}
                              className="w-full p-2 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs font-mono font-bold text-[#424D32]"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={handleTestNetworkPrinter}
                            disabled={isTestingNetwork || !manualIp.trim()}
                            className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl font-bold flex items-center gap-1.5 text-xs transition-colors cursor-pointer"
                          >
                            <Radio className={`w-3.5 h-3.5 ${isTestingNetwork ? 'animate-pulse' : ''}`} />
                            <span>{isTestingNetwork ? 'Testing Ping...' : 'Test Connection'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={handleSelectManualNetworkPrinter}
                            disabled={!manualIp.trim()}
                            className="px-3.5 py-2 bg-[#65734A] hover:bg-[#424D32] disabled:opacity-50 text-white rounded-xl font-bold flex items-center gap-1.5 text-xs transition-colors cursor-pointer shadow-xs"
                          >
                            <Wifi className="w-3.5 h-3.5" />
                            <span>Connect This Wi-Fi Printer →</span>
                          </button>
                        </div>

                        {networkTestResult && (
                          <div
                            className={`p-2.5 rounded-xl text-[11px] font-semibold flex items-start gap-2 ${
                              networkTestResult.success
                                ? 'bg-green-50 text-green-800 border border-green-200'
                                : 'bg-red-50 text-red-800 border border-red-200'
                            }`}
                          >
                            {networkTestResult.success ? (
                              <CheckCircle2 className="w-4 h-4 text-green-600 flex-shrink-0 mt-0.5" />
                            ) : (
                              <AlertCircle className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5" />
                            )}
                            <span>{networkTestResult.message}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : connectionType === 'usb' ? (
                  <div className="p-3 bg-amber-50/60 border border-amber-200 rounded-2xl flex items-center gap-2.5 text-[#424D32]">
                    <Usb className="w-5 h-5 text-amber-700 flex-shrink-0" />
                    <div>
                      <span className="font-bold block">USB Direct Plug & Play Mode</span>
                      <span className="text-[11px] text-[#77786D]">
                        Filtering Windows spooler for USB / DOT4 ports. Ensure USB cable is plugged in firmly.
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="p-3 bg-[#E7EBD9] border border-[#65734A]/30 rounded-2xl flex items-center gap-2.5 text-[#424D32]">
                    <Sparkles className="w-5 h-5 text-[#65734A] flex-shrink-0" />
                    <div>
                      <span className="font-bold block">Auto-Detecting All Connected Printers</span>
                      <span className="text-[11px] text-[#77786D]">
                        Querying Windows Print Spooler for all active local and network queues.
                      </span>
                    </div>
                  </div>
                )}

                {/* Windows Printer Agent Status Pill */}
                <div className="p-3 bg-[#F8F6F0] border border-[#E5E1D6] rounded-2xl flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-[#424D32]">Shop PC Agent:</span>
                    <span
                      className={`px-2 py-0.5 rounded-full font-bold text-[10px] flex items-center gap-1 ${
                        agents.some((a) => a.isActive && !a.isRevoked)
                          ? 'bg-green-100 text-green-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          agents.some((a) => a.isActive && !a.isRevoked) ? 'bg-green-600' : 'bg-amber-600'
                        }`}
                      />
                      {agents.some((a) => a.isActive && !a.isRevoked) ? 'Agent Online' : 'Agent Offline'}
                    </span>
                  </div>

                  {!agents.some((a) => a.isActive && !a.isRevoked) && (
                    <button
                      type="button"
                      onClick={handleGeneratePairing}
                      className="text-[11px] text-[#65734A] font-bold hover:underline"
                    >
                      Pair Windows PC →
                    </button>
                  )}
                </div>

                {discoveryMessage && (
                  <div className="p-2.5 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl text-[11px] font-medium">
                    {discoveryMessage}
                  </div>
                )}

                {/* List Header and Scan Button */}
                {!(connectionType === 'wifi' && wifiMode === 'manual') && (
                  <>
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-xs text-[#424D32]">
                        Detected {connectionType.toUpperCase()} Printers ({detectedPrinters.length}):
                      </span>
                      <button
                        type="button"
                        onClick={() => handleAutoScanPrinters(connectionType)}
                        disabled={isScanning}
                        className="px-3 py-1.5 bg-[#E7EBD9] hover:bg-[#d8ddca] text-[#424D32] rounded-lg font-bold flex items-center gap-1 text-[11px]"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                        <span>{isScanning ? 'Scanning...' : 'Re-Scan Printers'}</span>
                      </button>
                    </div>

                    {/* Discovered Printers List */}
                    <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
                      {isScanning ? (
                        <div className="text-center py-8 bg-[#F8F6F0] rounded-xl">
                          <Loader2 className="w-6 h-6 animate-spin text-[#65734A] mx-auto mb-2" />
                          <p className="font-medium text-[#77786D]">Scanning Windows for connected printers...</p>
                        </div>
                      ) : detectedPrinters.length === 0 ? (
                        <div className="text-center py-6 bg-[#F8F6F0] rounded-xl border border-dashed border-[#E5E1D6]">
                          <Printer className="w-6 h-6 text-gray-400 mx-auto mb-1" />
                          <p className="font-bold text-[#424D32]">No {connectionType} printers found</p>
                          <p className="text-[11px] text-[#77786D] mt-0.5">
                            Ensure printer is powered ON and driver is installed in Windows.
                          </p>
                        </div>
                      ) : (
                        detectedPrinters.map((dp, idx) => (
                          <div
                            key={idx}
                            onClick={() => handleSelectDiscoveredPrinter(dp)}
                            className="p-3 bg-[#F8F6F0] hover:bg-[#E7EBD9]/60 border border-[#E5E1D6] hover:border-[#65734A] rounded-xl cursor-pointer transition-all flex items-center justify-between"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className="w-8 h-8 rounded-lg bg-white text-[#65734A] flex items-center justify-center flex-shrink-0 shadow-2xs">
                                <Printer className="w-4 h-4" />
                              </div>
                              <div className="min-w-0">
                                <h4 className="font-bold text-xs text-[#424D32] truncate">{dp.name}</h4>
                                <p className="text-[10px] text-[#77786D] truncate">
                                  {dp.driverName} {dp.portName ? `• Port: ${dp.portName}` : ''}
                                </p>
                              </div>
                            </div>

                            <span className="px-2.5 py-1 bg-[#65734A] text-white rounded-lg text-[10px] font-bold flex items-center gap-1 flex-shrink-0">
                              <span>Select</span>
                              <ArrowRight className="w-3 h-3" />
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  </>
                )}

                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setWizardStep(1)}
                    className="py-2.5 px-4 border border-[#E5E1D6] text-[#424D32] rounded-xl font-semibold flex items-center gap-1"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back</span>
                  </button>
                </div>
              </div>
            )}

            {/* STEP 3: FRIENDLY NICKNAME & CAPABILITY PREFERENCES */}
            {wizardStep === 3 && (
              <form onSubmit={handleWizardSubmit} className="space-y-3.5 text-xs">
                {/* Auto-selected printer banner */}
                <div className="p-3 bg-[#E7EBD9] border border-[#65734A]/30 rounded-xl flex items-center gap-2.5">
                  <CheckCircle2 className="w-5 h-5 text-[#65734A] flex-shrink-0" />
                  <div className="min-w-0">
                    <span className="text-[10px] uppercase font-bold text-[#424D32] block">Selected System Printer</span>
                    <span className="font-bold text-xs text-[#424D32] truncate block">
                      {newPrinterForm.windowsPrinterName || 'Universal Printer'}
                    </span>
                  </div>
                </div>

                {/* Friendly Nickname */}
                <div>
                  <label className="block font-bold text-[#424D32] mb-1">
                    Printer Friendly Nickname *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Counter 1 — HP LaserJet, Color Xerox"
                    value={newPrinterForm.name}
                    onChange={(e) => setNewPrinterForm({ ...newPrinterForm, name: e.target.value })}
                    className="w-full p-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs font-semibold text-[#424D32] focus:outline-none focus:ring-2 focus:ring-[#65734A]"
                  />
                </div>

                {/* Capability Selector */}
                <div>
                  <label className="block font-bold text-[#424D32] mb-1">
                    Printing Capability
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { mode: 'bw', label: 'Black & White' },
                      { mode: 'colour', label: 'Color Only' },
                      { mode: 'both', label: 'B&W + Color' },
                    ].map((item) => (
                      <button
                        key={item.mode}
                        type="button"
                        onClick={() => setNewPrinterForm({ ...newPrinterForm, capabilityMode: item.mode })}
                        className={`p-2.5 rounded-xl border font-bold text-center transition-all ${
                          newPrinterForm.capabilityMode === item.mode
                            ? 'border-[#65734A] bg-[#65734A] text-white shadow-2xs'
                            : 'border-[#E5E1D6] bg-[#F8F6F0] text-[#77786D] hover:bg-[#E7EBD9]'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Smart Role & Routing Assignments */}
                <div className="p-3 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl space-y-2.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#424D32] block">
                    Smart Printer Roles & Paper Routing
                  </span>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex items-center gap-2 p-2 bg-white rounded-lg border border-[#E5E1D6] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newPrinterForm.isDefaultBw}
                        onChange={(e) => setNewPrinterForm({ ...newPrinterForm, isDefaultBw: e.target.checked })}
                        className="w-4 h-4 text-slate-800 rounded"
                      />
                      <span className="font-bold text-xs text-[#424D32]">Default B&W Printer</span>
                    </label>

                    <label className="flex items-center gap-2 p-2 bg-white rounded-lg border border-[#E5E1D6] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newPrinterForm.isDefaultColour}
                        onChange={(e) => setNewPrinterForm({ ...newPrinterForm, isDefaultColour: e.target.checked })}
                        className="w-4 h-4 text-amber-600 rounded"
                      />
                      <span className="font-bold text-xs text-[#424D32]">Default Color Printer</span>
                    </label>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-[#424D32] mb-1">
                      Supported Paper Sizes:
                    </label>
                    <div className="grid grid-cols-4 gap-1.5">
                      {['A4', 'A3', 'Legal', 'A5'].map((sz) => {
                        const checked = (newPrinterForm.supportedSizes || []).includes(sz);
                        return (
                          <button
                            key={sz}
                            type="button"
                            onClick={() => {
                              const curr = newPrinterForm.supportedSizes || [];
                              const next = checked ? curr.filter(s => s !== sz) : [...curr, sz];
                              setNewPrinterForm({ ...newPrinterForm, supportedSizes: next.length ? next : ['A4'] });
                            }}
                            className={`py-1 px-2 rounded-lg text-xs font-bold text-center border transition-all ${
                              checked
                                ? sz === 'A3' ? 'bg-red-50 text-red-700 border-red-300' : 'bg-[#E7EBD9] text-[#424D32] border-[#65734A]'
                                : 'bg-white text-gray-400 border-gray-200'
                            }`}
                          >
                            {sz}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Set as Global Default Switch */}
                <div className="p-3 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl flex items-center justify-between">
                  <div>
                    <label htmlFor="wizardDefault" className="font-bold text-[#424D32] block cursor-pointer">
                      Make Primary Default Printer
                    </label>
                    <span className="text-[10px] text-[#77786D]">
                      General fallback printer for all incoming documents.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    id="wizardDefault"
                    checked={newPrinterForm.isDefault}
                    onChange={(e) => setNewPrinterForm({ ...newPrinterForm, isDefault: e.target.checked })}
                    className="w-4 h-4 text-[#65734A] rounded cursor-pointer"
                  />
                </div>

                {/* Collapsible Advanced Settings (Hides Driver / Ports for Zero Technical Confusion) */}
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedSettings(!showAdvancedSettings)}
                    className="text-[11px] font-bold text-[#77786D] hover:text-[#424D32] flex items-center gap-1"
                  >
                    {showAdvancedSettings ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    <span>Advanced Settings (Optional)</span>
                  </button>

                  {showAdvancedSettings && (
                    <div className="mt-2 p-3 bg-white border border-[#E5E1D6] rounded-xl space-y-2">
                      <div>
                        <label className="block text-[10px] font-semibold text-[#77786D] mb-0.5">Windows Driver Name</label>
                        <input
                          type="text"
                          value={newPrinterForm.windowsPrinterName}
                          onChange={(e) => setNewPrinterForm({ ...newPrinterForm, windowsPrinterName: e.target.value })}
                          className="w-full p-2 bg-[#F8F6F0] border border-[#E5E1D6] rounded-lg text-xs font-mono"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] font-semibold text-[#77786D] mb-0.5">Hardware Model</label>
                          <input
                            type="text"
                            value={newPrinterForm.model}
                            onChange={(e) => setNewPrinterForm({ ...newPrinterForm, model: e.target.value })}
                            className="w-full p-2 bg-[#F8F6F0] border border-[#E5E1D6] rounded-lg text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-semibold text-[#77786D] mb-0.5">PPM Speed</label>
                          <input
                            type="number"
                            min="5"
                            max="100"
                            value={newPrinterForm.ppmSpeed}
                            onChange={(e) => setNewPrinterForm({ ...newPrinterForm, ppmSpeed: parseInt(e.target.value, 10) || 25 })}
                            className="w-full p-2 bg-[#F8F6F0] border border-[#E5E1D6] rounded-lg text-xs"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex gap-2.5 pt-3">
                  <button
                    type="button"
                    onClick={() => setWizardStep(2)}
                    className="py-3 px-4 border border-[#E5E1D6] text-[#424D32] rounded-xl font-semibold flex items-center gap-1"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back</span>
                  </button>
                  <button
                    type="submit"
                    className="flex-1 py-3 bg-[#65734A] hover:bg-[#424D32] text-white rounded-xl font-bold transition-colors shadow-md text-xs sm:text-sm"
                  >
                    Connect & Save Printer
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* PAIRING MODAL */}
      {showPairModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 border border-[#E5E1D6] shadow-xl text-center">
            <div className="w-12 h-12 bg-[#E7EBD9] text-[#65734A] rounded-xl flex items-center justify-center mx-auto mb-3">
              <KeyRound className="w-6 h-6" />
            </div>

            <h3 className="font-bold text-lg text-[#424D32] font-serif-accent">
              Windows Printer Agent Pairing
            </h3>
            <p className="text-xs text-[#77786D] mt-1 mb-5">
              Enter this temporary pairing code into your Windows Printer Agent terminal.
            </p>

            <div className="bg-[#F8F6F0] border-2 border-dashed border-[#65734A] rounded-2xl p-4 mb-4 flex items-center justify-between">
              <div className="text-3xl font-black text-[#424D32] tracking-widest font-mono">
                {pairingCode}
              </div>
              <button
                type="button"
                onClick={copyCodeToClipboard}
                className="p-2 bg-white rounded-lg border border-[#E5E1D6] text-xs font-semibold text-[#424D32] flex items-center gap-1 shadow-2xs hover:bg-[#E7EBD9]"
              >
                {copiedCode ? <Check className="w-4 h-4 text-green-600" /> : <Copy className="w-4 h-4" />}
                <span>{copiedCode ? 'Copied' : 'Copy'}</span>
              </button>
            </div>

            <div className="text-left text-xs text-[#77786D] space-y-1 mb-5 bg-[#FFFFFF] p-3 rounded-xl border border-[#E5E1D6]">
              <p>1. Open PowerShell or Command Prompt</p>
              <p>2. Navigate to: <code className="bg-[#F8F6F0] px-1 rounded">printer-agent/</code></p>
              <p>3. Run command: <code className="bg-[#F8F6F0] font-bold text-[#424D32] px-1 rounded">npm run pair</code></p>
              <p>4. Paste code: <code className="bg-[#F8F6F0] font-bold text-[#65734A] px-1 rounded">{pairingCode}</code></p>
            </div>

            <button
              onClick={() => setShowPairModal(false)}
              className="w-full py-2.5 bg-[#424D32] text-white rounded-xl text-xs font-bold hover:bg-[#424D32]"
            >
              Done
            </button>
          </div>
        </div>
      )}

      {/* RENAME PRINTER MODAL */}
      {renameTarget && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl max-w-sm w-full p-6 border border-[#E5E1D6] shadow-2xl space-y-4">
            <h3 className="font-bold text-base text-[#424D32] font-serif-accent">
              Rename Printer
            </h3>
            <form onSubmit={handleRenameSubmit} className="space-y-3">
              <input
                type="text"
                required
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                placeholder="Enter friendly printer nickname..."
                className="w-full p-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs font-semibold text-[#424D32]"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setRenameTarget(null)}
                  className="flex-1 py-2 border border-[#E5E1D6] rounded-xl text-xs font-bold text-[#424D32]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isRenaming || !renameValue.trim()}
                  className="flex-1 py-2 bg-[#65734A] text-white rounded-xl text-xs font-bold"
                >
                  {isRenaming ? 'Saving...' : 'Save Name'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CUSTOM PROPER REMOVE PRINTER POPUP (REPLACES BROWSER CONFIRM) */}
      {printerToDelete && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl max-w-sm w-full p-6 border border-[#E5E1D6] shadow-2xl text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center mx-auto border border-red-100">
              <Trash2 className="w-6 h-6" />
            </div>

            <div>
              <h3 className="font-bold text-base text-[#424D32] font-serif-accent">
                Remove Printer
              </h3>
              <p className="text-xs text-[#77786D] mt-2 leading-relaxed">
                Are you sure you want to remove printer <strong className="text-[#424D32]">"{printerToDelete.name}"</strong>? Historical job records will be retained.
              </p>
            </div>

            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setPrinterToDelete(null)}
                disabled={isDeletingPrinter}
                className="flex-1 py-2.5 px-4 border border-[#E5E1D6] text-[#424D32] hover:bg-[#F8F6F0] rounded-xl text-xs font-bold transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDeletePrinter}
                disabled={isDeletingPrinter}
                className="flex-1 py-2.5 px-4 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold transition-colors shadow-sm"
              >
                {isDeletingPrinter ? 'Removing...' : 'Remove'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
