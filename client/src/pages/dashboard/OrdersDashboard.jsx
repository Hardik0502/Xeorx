import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import confetti from 'canvas-confetti';
import {
  ShoppingBag,
  Search,
  Filter,
  CheckCircle2,
  XCircle,
  Clock,
  Printer,
  Eye,
  Download,
  Trash2,
  AlertTriangle,
  RotateCcw,
  Check,
  PackageCheck,
  FileText,
  User,
  Phone,
  ArrowUpDown,
  FileSpreadsheet,
  ChevronDown,
  ChevronUp,
  Sparkles,
  Loader2,
  Play,
  Layers,
} from 'lucide-react';
import { orderApi, printerApi, getApiBaseUrl } from '../../services/api';
import { getSocket, joinOwnerMonitoring } from '../../services/socket';

export default function OrdersDashboard() {
  const [orders, setOrders] = useState([]);
  const [cloudStorageWarning, setCloudStorageWarning] = useState(null);
  const [summary, setSummary] = useState({
    total_today: 0,
    pending_count: 0,
    accepted_count: 0,
    printing_count: 0,
    completed_count: 0,
    rejected_count: 0,
  });
  const [printers, setPrinters] = useState([]);
  const [failedJobs, setFailedJobs] = useState([]);
  const [livePrinterAlert, setLivePrinterAlert] = useState(null);
  const [loading, setLoading] = useState(true);

  // Filters & Search
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('newest');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [dateScope, setDateScope] = useState('today'); // 'today' (fresh 24h reset) | 'all' (archive)

  // Expandable files state (orderId -> boolean)
  const [expandedOrderIds, setExpandedOrderIds] = useState(new Set());

  // Real-time Printing Progress Map (orderId -> { currentFile, totalFiles, documentName })
  const [printProgressMap, setPrintProgressMap] = useState({});

  // Smart Routing maps: orderId -> special size printerId; docId -> specific printerId
  const [specialPrinterMap, setSpecialPrinterMap] = useState({});
  const [docPrinterOverrideMap, setDocPrinterOverrideMap] = useState({});

  // Modals state
  const [selectedOrder, setSelectedOrder] = useState(null); // for Details modal
  const [acceptingOrder, setAcceptingOrder] = useState(null); // for Accept modal
  const [selectedPrinterId, setSelectedPrinterId] = useState('');
  const [rejectingOrder, setRejectingOrder] = useState(null); // for Reject modal
  const [rejectionReason, setRejectionReason] = useState('');
  const [reacceptingOrder, setReacceptingOrder] = useState(null); // for Re-accept modal

  // Delete Operational History Modal
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteConfirmationText, setDeleteConfirmationText] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteFilterType, setDeleteFilterType] = useState('all');
  const [deleteStartDate, setDeleteStartDate] = useState('');
  const [deleteEndDate, setDeleteEndDate] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);

  // Real-time Incoming Order Alert Popup
  const [incomingOrderPopup, setIncomingOrderPopup] = useState(null);
  const knownOrderIdsRef = useRef(new Set());
  const processedEventIdsRef = useRef(new Set());
  const isInitialLoadRef = useRef(true);
  const filtersRef = useRef({ statusFilter, searchQuery, sortBy, page, dateScope });
  filtersRef.current = { statusFilter, searchQuery, sortBy, page, dateScope };

  // Audio tone generator for real-time alert chime
  const playAlertTone = () => {
    try {
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, audioCtx.currentTime); // D5
      osc.frequency.setValueAtTime(880, audioCtx.currentTime + 0.12); // A5

      gain.gain.setValueAtTime(0.3, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.45);

      osc.connect(gain);
      gain.connect(audioCtx.destination);

      osc.start();
      osc.stop(audioCtx.currentTime + 0.45);
    } catch (e) {
      console.warn('Audio tone could not play:', e);
    }
  };

  // Real-time "Token Printed!" Popup Modal
  const [printedPopup, setPrintedPopup] = useState(null);

  const normalizeOrder = (o) => ({
    ...o,
    token_number: o.token_number || o.tokenNumber,
    customer_name: o.customer_name || o.customerName || 'Walk-in Customer',
    total_pages: o.total_pages ?? o.totalPages ?? 1,
    total_copies: o.total_copies ?? o.totalCopies ?? 1,
    total_estimated_price: o.total_estimated_price ?? o.totalCost ?? o.total_cost ?? '0.00',
    created_at: o.created_at || o.createdAt || new Date().toISOString(),
  });

  const isDuplicateEvent = (eventId) => {
    if (!eventId) return false;
    if (processedEventIdsRef.current.has(eventId)) return true;
    processedEventIdsRef.current.add(eventId);
    if (processedEventIdsRef.current.size > 400) {
      const first = processedEventIdsRef.current.values().next().value;
      processedEventIdsRef.current.delete(first);
    }
    return false;
  };

  const fetchOrders = async () => {
    const f = filtersRef.current;
    try {
      const res = await orderApi.getOrders({
        status: f.statusFilter,
        search: f.searchQuery,
        sortBy: f.sortBy,
        page: f.page,
        limit: 30,
        date: f.dateScope === 'all' ? 'all' : undefined,
      });
      if (res.data?.success) {
        const fetchedOrders = (res.data.orders || []).map(normalizeOrder);

        if (!isInitialLoadRef.current) {
          const freshPending = fetchedOrders.find(
            (o) =>
              (o.status === 'pending' || !o.status) &&
              !knownOrderIdsRef.current.has(String(o.id))
          );
          if (freshPending) {
            setIncomingOrderPopup(freshPending);
            playAlertTone();
          }
        } else {
          isInitialLoadRef.current = false;
        }

        fetchedOrders.forEach((o) => knownOrderIdsRef.current.add(String(o.id)));
        setOrders(fetchedOrders);
        if (res.data.summary) setSummary(res.data.summary);
        setTotalPages(res.data.pagination?.totalPages || 1);
      }
    } catch (err) {
      console.error('Fetch Orders Error:', err);
    } finally {
      setLoading(false);
    }
  };

  const fetchFailedJobs = async () => {
    try {
      const res = await orderApi.getFailedJobs();
      if (res.data?.success) {
        setFailedJobs(res.data.jobs || []);
      }
    } catch (e) {}
  };

  const fetchPrinters = async () => {
    try {
      const res = await printerApi.getPrinters();
      if (res.data?.success) {
        setPrinters(res.data.printers || []);
        const defaultP =
          res.data.printers.find((p) => p.is_default && p.is_enabled && p.is_online) ||
          res.data.printers.find((p) => p.is_enabled && p.is_online) ||
          res.data.printers[0];
        if (defaultP) setSelectedPrinterId(defaultP.id);
      }
    } catch (e) {
      console.warn('Could not fetch printers:', e);
    }
  };

  // Single-mount Socket.IO subscription (prevents duplicate listeners on filter/tab switches)
  useEffect(() => {
    joinOwnerMonitoring();
    fetchPrinters();
    fetchFailedJobs();

    // Inspect backend storage/persistence readiness so owner gets clear notice if running in temporary fallback mode
    fetch(`${getApiBaseUrl()}/health`)
      .then((r) => r.json())
      .then((h) => {
        if (h?.mode === 'vercel_serverless' && h?.stateStoreMode === 'cloud_store_fallback') {
          setCloudStorageWarning({
            lastError: h.lastCloudSyncError || null,
            kvConfigured: Boolean(h.kvConfigured),
            blobConfigured: Boolean(h.blobConfigured),
            s3Configured: Boolean(h.s3Configured),
          });
        } else {
          setCloudStorageWarning(null);
        }
      })
      .catch(() => {});

    const socket = getSocket();

    const handleConnect = () => {
      joinOwnerMonitoring();
      fetchOrders();
      fetchPrinters();
      fetchFailedJobs();
    };

    const handleSummarySync = (payload) => {
      if (isDuplicateEvent(payload?.eventId)) return;
      if (payload?.summary) {
        setSummary(payload.summary);
      }
      fetchOrders();
    };

    const handleNewOrder = (payload) => {
      if (isDuplicateEvent(payload?.eventId)) return;
      if (payload?.summary) {
        setSummary(payload.summary);
      }
      if (payload?.order) {
        const ord = normalizeOrder(payload.order);
        knownOrderIdsRef.current.add(String(ord.id));
        setIncomingOrderPopup(ord);
        playAlertTone();
      }
      fetchOrders();
    };

    const handleStatusUpdate = (payload) => {
      if (isDuplicateEvent(payload?.eventId)) return;
      if (payload?.summary) {
        setSummary(payload.summary);
      }
      if (payload?.order) {
        const updatedOrd = normalizeOrder(payload.order);
        setOrders((prev) => {
          const exists = prev.some((o) => String(o.id) === String(updatedOrd.id));
          if (!exists) return prev;
          return prev.map((o) => (String(o.id) === String(updatedOrd.id) ? updatedOrd : o));
        });
      }
      fetchOrders();
      fetchFailedJobs();
    };

    const handlePrintProgress = (data) => {
      if (data?.orderId) {
        setPrintProgressMap((prev) => ({
          ...prev,
          [data.orderId]: data,
        }));
      }
    };

    const handlePrintedPopup = (data) => {
      if (isDuplicateEvent(data?.eventId)) return;
      if (data) {
        setPrintedPopup(data);
        confetti({
          particleCount: 90,
          spread: 70,
          origin: { y: 0.5 },
          colors: ['#65734A', '#424D32', '#E7EBD9', '#F3EFE5'],
        });
      }
      fetchOrders();
      fetchPrinters();
      fetchFailedJobs();
    };

    const handlePrinterError = (data) => {
      if (isDuplicateEvent(data?.eventId)) return;
      setLivePrinterAlert({
        printerName: data?.printerName || 'Printer',
        message: data?.errorMessage || 'Printer error occurred.',
        documentName: data?.documentName,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });
      fetchPrinters();
      fetchFailedJobs();
    };

    const handlePrintersUpdated = () => {
      fetchPrinters();
    };

    socket.on('connect', handleConnect);
    socket.on('orders:summary_sync', handleSummarySync);
    socket.on('order:new', handleNewOrder);
    socket.on('order:status_updated', handleStatusUpdate);
    socket.on('order:print_progress', handlePrintProgress);
    socket.on('order:printed_popup', handlePrintedPopup);
    socket.on('printer:error', handlePrinterError);
    socket.on('printers:updated', handlePrintersUpdated);

    // Fallback polling when Socket.IO is disconnected or running in serverless mode
    let pollTick = 0;
    const intervalId = setInterval(() => {
      if (!socket.connected || socket.isFallback) {
        pollTick += 1;
        fetchOrders();
        if (pollTick % 3 === 0) {
          fetchFailedJobs();
          fetchPrinters();
        }
      }
    }, 6000);

    return () => {
      clearInterval(intervalId);
      socket.off('connect', handleConnect);
      socket.off('orders:summary_sync', handleSummarySync);
      socket.off('order:new', handleNewOrder);
      socket.off('order:status_updated', handleStatusUpdate);
      socket.off('order:print_progress', handlePrintProgress);
      socket.off('order:printed_popup', handlePrintedPopup);
      socket.off('printer:error', handlePrinterError);
      socket.off('printers:updated', handlePrintersUpdated);
    };
  }, []);

  // Re-fetch when filter controls change
  useEffect(() => {
    fetchOrders();
  }, [statusFilter, searchQuery, sortBy, page, dateScope]);

  const toggleExpandOrder = (orderId) => {
    setExpandedOrderIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  };

  // Calculate exact job breakdown string
  const getOrderJobBreakdown = (order) => {
    const docs = order.documents || [];
    let colorCount = 0;
    let a3Count = 0;
    let legalCount = 0;
    let bindingCounts = {};

    for (const doc of docs) {
      let s = {};
      try {
        s = typeof doc.print_settings === 'string' ? JSON.parse(doc.print_settings) : (doc.print_settings || {});
      } catch (e) {}

      if (s.colour === 'colour') colorCount += 1;
      const size = ((s.paperSize || 'A4') + '').toUpperCase();
      if (size === 'A3') a3Count += 1;
      else if (size === 'LEGAL') legalCount += 1;

      if (s.binding && s.binding !== 'none') {
        const bKey = s.binding.replace(/_/g, ' ');
        bindingCounts[bKey] = (bindingCounts[bKey] || 0) + 1;
      }
    }

    const parts = [];
    parts.push(`${order.total_pages || 0} total pages`);
    if (colorCount > 0) parts.push(`${colorCount} Color`);
    if (a3Count > 0) parts.push(`${a3Count} A3 Size`);
    if (legalCount > 0) parts.push(`${legalCount} Legal Size`);

    for (const [bindingName, count] of Object.entries(bindingCounts)) {
      parts.push(`${count} ${bindingName}`);
    }

    return parts.join(' • ');
  };

  // Actions
  const handleAcceptOrder = async (order) => {
    // Let owner explicitly verify/select target printer (or pick another online printer if default is offline)
    if (printers.length === 0) {
      alert('No printers are connected yet. Go to Connected Printers to pair your Windows PC and connect a printer.');
      return;
    }
    const onlineP = printers.find((p) => p.is_default && p.is_enabled && p.is_online) || printers.find((p) => p.is_enabled && p.is_online);
    if (onlineP) {
      setSelectedPrinterId(onlineP.id);
    } else if (printers[0]) {
      setSelectedPrinterId(printers[0].id);
    }
    setAcceptingOrder(order);
  };

  const handleAcceptSubmit = async (e) => {
    e.preventDefault();
    if (!acceptingOrder || !selectedPrinterId) return;

    try {
      const docPrinterMap = {};
      const specialPrinterId = specialPrinterMap[acceptingOrder.id];

      (acceptingOrder.documents || []).forEach((doc) => {
        let s = {};
        try {
          s = typeof doc.print_settings === 'string' ? JSON.parse(doc.print_settings) : (doc.print_settings || {});
        } catch (e) {}
        const size = ((s.paperSize || 'A4') + '').toUpperCase();
        if (size !== 'A4' && specialPrinterId) {
          docPrinterMap[doc.id] = specialPrinterId;
        } else if (docPrinterOverrideMap[doc.id]) {
          docPrinterMap[doc.id] = docPrinterOverrideMap[doc.id];
        }
      });

      await orderApi.acceptOrder(acceptingOrder.id, {
        printerId: selectedPrinterId,
        docPrinterMap,
      });
      setAcceptingOrder(null);
      fetchOrders();
      fetchPrinters();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to accept order.');
    }
  };

  const handleResumePrinting = async (orderId) => {
    try {
      const res = await orderApi.resumePrinting(orderId, selectedPrinterId);
      alert(res.data.message || 'Resuming printing remaining files...');
      fetchOrders();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to resume printing.');
    }
  };

  const handleRejectSubmit = async (e) => {
    e.preventDefault();
    if (!rejectingOrder || !rejectionReason.trim()) return;

    try {
      await orderApi.rejectOrder(rejectingOrder.id, rejectionReason.trim());
      setRejectingOrder(null);
      setRejectionReason('');
      fetchOrders();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to reject order.');
    }
  };

  const handleReacceptSubmit = async (e) => {
    e.preventDefault();
    if (!reacceptingOrder || !selectedPrinterId) return;

    try {
      const docPrinterMap = {};
      const specialPrinterId = specialPrinterMap[reacceptingOrder.id];

      (reacceptingOrder.documents || []).forEach((doc) => {
        let s = {};
        try {
          s = typeof doc.print_settings === 'string' ? JSON.parse(doc.print_settings) : (doc.print_settings || {});
        } catch (e) {}
        const size = ((s.paperSize || 'A4') + '').toUpperCase();
        if (size !== 'A4' && specialPrinterId) {
          docPrinterMap[doc.id] = specialPrinterId;
        } else if (docPrinterOverrideMap[doc.id]) {
          docPrinterMap[doc.id] = docPrinterOverrideMap[doc.id];
        }
      });

      await orderApi.reacceptOrder(reacceptingOrder.id, {
        printerId: selectedPrinterId,
        docPrinterMap,
      });
      setReacceptingOrder(null);
      fetchOrders();
      fetchPrinters();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to re-accept order.');
    }
  };

  const handleMarkReady = async (orderId) => {
    try {
      await orderApi.markReady(orderId);
      fetchOrders();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to update order.');
    }
  };

  // Single-Click Completed Flow (No Cash/UPI Pop-ups)
  const handleDirectComplete = async (order) => {
    try {
      await orderApi.markCompleted(order.id, {
        collectedAmount: order.total_estimated_price,
        paymentMethod: 'cash',
      });
      fetchOrders();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to complete order.');
    }
  };

  const handleDeleteOperationalHistory = async (e) => {
    e.preventDefault();
    setDeleteError('');

    if (deleteConfirmationText !== 'DELETE ALL') {
      setDeleteError('You must type "DELETE ALL" exactly to confirm.');
      return;
    }
    if (!deletePassword) {
      setDeleteError('Please enter your owner password.');
      return;
    }

    setIsDeleting(true);
    try {
      const res = await orderApi.deleteOperationalHistory({
        confirmationText: deleteConfirmationText,
        password: deletePassword,
        filterType: deleteFilterType,
        startDate: deleteStartDate || undefined,
        endDate: deleteEndDate || undefined,
      });

      alert(res.data.message);
      setShowDeleteModal(false);
      setDeleteConfirmationText('');
      setDeletePassword('');
      fetchOrders();
    } catch (err) {
      setDeleteError(err.response?.data?.message || 'Failed to purge operational records.');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Banner & Summary KPI Cards */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#424D32] font-serif-accent tracking-tight">
            Live Order Management
          </h1>
          <p className="text-xs text-[#77786D] mt-0.5">
            Monitor, approve, and auto-spool incoming documents to physical printers in real-time.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {/* CSV Export Button */}
          <a
            href={orderApi.exportOrdersCsvUrl({ status: statusFilter })}
            download
            className="px-3.5 py-2 bg-white border border-[#E5E1D6] hover:bg-[#F8F6F0] text-xs font-semibold text-[#424D32] rounded-xl flex items-center gap-1.5 transition-colors shadow-2xs"
          >
            <FileSpreadsheet className="w-4 h-4 text-[#65734A]" />
            <span>Export CSV</span>
          </a>

          {/* Delete Operational History Protected Button */}
          <button
            onClick={() => setShowDeleteModal(true)}
            className="px-3.5 py-2 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-bold rounded-xl flex items-center gap-1.5 transition-colors shadow-2xs"
          >
            <Trash2 className="w-4 h-4" />
            <span>Delete All Records</span>
          </button>
        </div>
      </div>

      {/* Vercel Temporary Fallback Notice (shown only when neither KV/Redis nor Shop Backend is connected) */}
      {cloudStorageWarning && (
        <div className="p-4 bg-amber-50 border border-amber-300 rounded-2xl flex items-start gap-3 shadow-2xs">
          <AlertTriangle className="w-5 h-5 text-amber-700 flex-shrink-0 mt-0.5" />
          <div className="text-xs text-amber-900 leading-relaxed space-y-1">
            <div className="font-bold">
              Temporary Vercel Serverless Memory Mode Active — Orders Will Flicker Until Database/Server Is Connected
            </div>
            <p>
              Vercel has no built-in hard drive or database attached yet (<code>kvConfigured: false</code>, <code>blobConfigured: false</code>). Because Vercel runs multiple temporary containers, orders stored only in container memory disappear & reappear across polls and files over 4 MB cannot upload.
            </p>
            <p className="font-semibold">
              Fix permanently: Run <code>START_SHOP_BACKEND.bat</code> on your Shop PC (for unlimited 2 GB–10 GB uploads, zero flicker, and real printers) OR attach Upstash Redis + Blob/R2 in Vercel Storage.
            </p>
          </div>
        </div>
      )}

      {/* KPI Counters */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'Total Today', val: summary.total_today || 0, color: 'text-[#424D32]', bg: 'bg-white' },
          { label: 'Pending', val: summary.pending_count || 0, color: 'text-amber-700 font-black', bg: 'bg-amber-50/50' },
          { label: 'Accepted', val: summary.accepted_count || 0, color: 'text-[#424D32]', bg: 'bg-[#E7EBD9]/60' },
          { label: 'Printing', val: summary.printing_count || 0, color: 'text-[#65734A]', bg: 'bg-[#E7EBD9]' },
          { label: 'Completed', val: summary.completed_count || 0, color: 'text-green-700 font-black', bg: 'bg-green-50' },
          { label: 'Rejected', val: summary.rejected_count || 0, color: 'text-red-600', bg: 'bg-red-50/50' },
        ].map((card, idx) => (
          <div
            key={idx}
            className={`p-3.5 rounded-xl border border-[#E5E1D6] ${card.bg} shadow-2xs`}
          >
            <span className="text-[10px] uppercase font-bold text-[#77786D] tracking-wider block truncate">
              {card.label}
            </span>
            <div className={`text-2xl font-black mt-1 ${card.color}`}>{card.val}</div>
          </div>
        ))}
      </div>

      {/* Live Printer Alert Banner */}
      {livePrinterAlert && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-2xl flex items-start justify-between gap-3 text-xs text-red-800">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">
                Printer Alert ({livePrinterAlert.printerName} • {livePrinterAlert.time}):{' '}
              </span>
              <span>{livePrinterAlert.message}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setLivePrinterAlert(null)}
            className="text-red-600 font-bold hover:underline flex-shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Failed Print Jobs Monitor */}
      {failedJobs.length > 0 && (
        <div className="p-4 bg-red-50/70 border border-red-200 rounded-2xl space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-bold text-red-800">
              <AlertTriangle className="w-4 h-4 text-red-600" />
              <span>Failed Print Jobs Requiring Attention ({failedJobs.length})</span>
            </div>
            <span className="text-[10px] text-red-700">
              Verify paper output before retrying to avoid duplicate pages.
            </span>
          </div>
          <div className="space-y-1.5">
            {failedJobs.slice(0, 5).map((job) => (
              <div
                key={job.id}
                className="p-2.5 bg-white border border-red-200 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <span className="font-bold text-[#424D32]">
                    #{job.token_number} — {job.original_name}
                  </span>
                  <span className="text-[#77786D] ml-2">({job.printer_name || 'Unknown Printer'})</span>
                  <p className="text-[11px] text-red-600 mt-0.5">{job.error_message || 'Print job failed'}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await orderApi.retryPrintJob(job.id, selectedPrinterId || job.printer_id);
                        fetchFailedJobs();
                        fetchOrders();
                      } catch (err) {
                        alert(err.response?.data?.message || 'Retry failed.');
                      }
                    }}
                    className="px-2.5 py-1 bg-[#65734A] hover:bg-[#424D32] text-white rounded-lg text-[11px] font-bold"
                  >
                    Retry Job
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await orderApi.cancelPrintJob(job.id);
                      fetchFailedJobs();
                    }}
                    className="px-2.5 py-1 bg-red-100 hover:bg-red-200 text-red-800 rounded-lg text-[11px] font-bold"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filters and Search Bar */}
      <div className="bg-white p-4 rounded-2xl border border-[#E5E1D6] shadow-2xs flex flex-col md:flex-row gap-3 items-center justify-between">
        <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
          {/* Today's Fresh Queue Badge */}
          <div className="px-3 py-1.5 bg-[#E7EBD9] text-[#424D32] rounded-xl text-xs font-bold flex items-center gap-1.5 border border-[#65734A]/30">
            <span>☀️ Today's Live Queue (YX-*)</span>
          </div>

          {/* Status Filter Tabs (Direct completed flow - no ready tab) */}
          <div className="flex flex-wrap gap-1.5">
            {['all', 'pending', 'accepted', 'printing', 'completed', 'rejected'].map((st) => (
              <button
                key={st}
                onClick={() => {
                  setStatusFilter(st);
                  setPage(1);
                }}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold capitalize transition-colors ${
                  statusFilter === st
                    ? 'bg-[#424D32] text-white shadow-xs'
                    : 'bg-[#F8F6F0] text-[#77786D] hover:text-[#424D32] hover:bg-[#E7EBD9]'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        {/* Search & Sort Controls */}
        <div className="flex items-center gap-2 w-full md:w-auto">
          <div className="relative flex-1 md:w-72">
            <Search className="w-4 h-4 text-[#77786D] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search token (e.g. YX-1, yx1, or 2, 22), name..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              className="w-full pl-9 pr-3 py-1.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs focus:ring-2 focus:ring-[#65734A]"
            />
          </div>

          <button
            onClick={() => setSortBy(sortBy === 'newest' ? 'oldest' : 'newest')}
            className="p-2 border border-[#E5E1D6] rounded-xl bg-[#F8F6F0] text-[#77786D] hover:text-[#424D32] text-xs font-medium flex items-center gap-1"
            title="Toggle sort order"
          >
            <ArrowUpDown className="w-3.5 h-3.5" />
            <span className="hidden sm:inline capitalize">{sortBy}</span>
          </button>
        </div>
      </div>

      {/* Orders List / Cards */}
      {loading ? (
        <div className="text-center py-12">
          <Clock className="w-8 h-8 text-[#65734A] animate-spin mx-auto mb-2" />
          <p className="text-xs text-[#77786D]">Loading live orders...</p>
        </div>
      ) : orders.length === 0 ? (
        <div className="bg-white rounded-2xl border border-[#E5E1D6] p-12 text-center">
          <ShoppingBag className="w-12 h-12 text-[#C7C3B7] mx-auto mb-3" />
          <h3 className="font-bold text-[#424D32] text-base font-serif-accent">
            {dateScope === 'today' ? "Today's queue is empty" : "No orders found in archive"}
          </h3>
          <p className="text-xs text-[#77786D] mt-1 max-w-sm mx-auto">
            {searchQuery || statusFilter !== 'all'
              ? 'No orders match your filter criteria. Try adjusting your search.'
              : 'Waiting for customers to scan counter QR code and submit documents.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {orders.map((order) => {
            const isPending = order.status === 'pending';
            const isAccepted = order.status === 'accepted';
            const isPrinting = order.status === 'printing';
            const isReady = order.status === 'ready';
            const isRejected = order.status === 'rejected';
            const isCompleted = order.status === 'completed';
            const isExpanded = expandedOrderIds.has(order.id);
            const progress = printProgressMap[order.id];

            // Parse document types for badges & special size detection
            const docs = Array.isArray(order.documents) ? order.documents : [];
            const hasColor = docs.some((d) => {
              const s = typeof d.print_settings === 'string' ? JSON.parse(d.print_settings || '{}') : (d.print_settings || {});
              return s.colour === 'colour';
            });
            const hasBw = docs.some((d) => {
              const s = typeof d.print_settings === 'string' ? JSON.parse(d.print_settings || '{}') : (d.print_settings || {});
              return s.colour !== 'colour';
            });
            const nonA4Docs = docs.filter((d) => {
              const s = typeof d.print_settings === 'string' ? JSON.parse(d.print_settings || '{}') : (d.print_settings || {});
              const size = ((s.paperSize || 'A4') + '').toUpperCase();
              return size !== 'A4';
            });
            const hasNonA4 = nonA4Docs.length > 0;

            return (
              <motion.div
                key={order.id}
                initial={{ opacity: 0, y: 5 }}
                animate={{ opacity: 1, y: 0 }}
                className={`bg-white rounded-2xl border p-4 sm:p-5 transition-all shadow-2xs ${
                  isPending
                    ? 'border-amber-300 ring-1 ring-amber-100'
                    : isPrinting
                    ? 'border-[#65734A] ring-1 ring-[#E7EBD9] bg-[#F8F6F0]/40'
                    : isReady
                    ? 'border-green-300 ring-1 ring-green-100'
                    : 'border-[#E5E1D6]'
                }`}
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  {/* Left Column: Token + Customer Info + Exact Job Breakdown */}
                  <div className="flex items-start gap-4 flex-1 min-w-0">
                    <div className="w-14 h-14 rounded-2xl bg-[#F8F6F0] border-2 border-[#65734A] flex flex-col items-center justify-center flex-shrink-0 shadow-2xs">
                      <span className="text-[9px] uppercase font-bold text-[#77786D]">Token</span>
                      <span className="text-xl font-black text-[#424D32] leading-tight font-mono">
                        {order.token_number}
                      </span>
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-sm text-[#424D32]">{order.customer_name}</span>
                        {/* Color / BW Badges */}
                        {hasColor && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                            Color
                          </span>
                        )}
                        {hasBw && (
                          <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-800 text-[10px] font-bold">
                            B&W
                          </span>
                        )}
                      </div>

                      {/* Exact Horizontal Job Breakdown */}
                      <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                        <span className="font-bold text-[#424D32] bg-[#E7EBD9] px-2 py-0.5 rounded-md text-[11px]">
                          {getOrderJobBreakdown(order)}
                        </span>
                        <span className="text-[#77786D]">•</span>
                        <span className="text-[#77786D]">{order.total_copies} copy(ies)</span>
                        <span className="text-[#77786D]">•</span>
                        <span className="text-[#77786D]">{new Date(order.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                      </div>

                      {/* Associated Printer or Rejection Notice */}
                      {order.printer_name && (
                        <div className="mt-1 text-xs text-[#65734A] font-semibold flex items-center gap-1.5">
                          <Printer className="w-3.5 h-3.5" />
                          <span>Printer: {order.printer_name}</span>
                        </div>
                      )}
                      {isRejected && order.rejection_reason && (
                        <div className="mt-1 text-xs text-red-600 font-medium">
                          Reason: "{order.rejection_reason}"
                        </div>
                      )}

                      {/* High-Visibility RED Warning Note for Non-A4 Sizes (A3, Legal, etc.) + Inline Printer Selector */}
                      {hasNonA4 && (
                        <div className="mt-2.5 p-2.5 bg-red-50 border-2 border-red-500 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs shadow-2xs">
                          <div className="flex items-center gap-2 text-red-800 font-bold">
                            <AlertTriangle className="w-4 h-4 text-red-600 flex-shrink-0 animate-pulse" />
                            <span>
                              ⚠️ ATTENTION: Contains {nonA4Docs.length} {nonA4Docs.map(d => {
                                let s = {}; try { s = typeof d.print_settings === 'string' ? JSON.parse(d.print_settings) : (d.print_settings || {}); } catch(e){}
                                return s.paperSize || 'A3';
                              }).join(', ')} File{nonA4Docs.length > 1 ? 's' : ''} — Select Special Printer:
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <select
                              value={specialPrinterMap[order.id] || printers.find(p => (p.supported_sizes || []).includes('A3'))?.id || selectedPrinterId}
                              onChange={(e) => setSpecialPrinterMap(prev => ({ ...prev, [order.id]: e.target.value }))}
                              className="bg-white border-2 border-red-500 text-red-900 rounded-lg px-2.5 py-1 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-red-600 shadow-2xs"
                            >
                              {printers.map(p => {
                                const hasA3 = (p.supported_sizes || []).includes('A3');
                                return (
                                  <option key={p.id} value={p.id}>
                                    {p.name} {hasA3 ? '⭐ (Supports A3)' : ''}
                                  </option>
                                );
                              })}
                            </select>
                          </div>
                        </div>
                      )}

                      {/* Real-time Order Printing Execution Progress Badge */}
                      {isPrinting && (
                        <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 bg-[#E7EBD9] border border-[#65734A]/30 text-[#424D32] rounded-xl text-xs font-bold animate-pulse">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#65734A]" />
                          <span>
                            {progress
                              ? `Printing file ${progress.currentFile} of ${progress.totalFiles}...`
                              : `Printing in progress (${order.total_documents} files)...`}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Right Column: Amount + Status Badge + Actions */}
                  <div className="flex flex-wrap items-center justify-between lg:justify-end gap-3 pt-3 lg:pt-0 border-t lg:border-t-0 border-[#E5E1D6]">
                    <div className="text-right">
                      <div className="text-base sm:text-lg font-black text-[#424D32]">
                        ₹{order.total_estimated_price}
                      </div>
                      <span
                        className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                          isPending
                            ? 'bg-amber-100 text-amber-800 animate-pulse'
                            : isAccepted
                            ? 'bg-[#E7EBD9] text-[#424D32]'
                            : isPrinting
                            ? 'bg-[#65734A] text-white animate-pulse'
                            : isReady
                            ? 'bg-green-100 text-green-800 font-black'
                            : isCompleted
                            ? 'bg-gray-100 text-gray-700'
                            : 'bg-red-100 text-red-700'
                        }`}
                      >
                        {order.status}
                      </span>
                    </div>

                    {/* Operational Action Buttons */}
                    <div className="flex items-center gap-1.5">
                      {/* Expandable Document List Toggle */}
                      <button
                        onClick={() => toggleExpandOrder(order.id)}
                        className={`p-2 rounded-xl border text-xs font-semibold flex items-center gap-1 transition-colors ${
                          isExpanded
                            ? 'bg-[#E7EBD9] text-[#424D32] border-[#65734A]'
                            : 'bg-[#F8F6F0] text-[#77786D] border-[#E5E1D6] hover:bg-[#E7EBD9]'
                        }`}
                        title="View / Expand Documents in this Order"
                      >
                        <Layers className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Files</span>
                        {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                      </button>

                      {/* View Details Modal */}
                      <button
                        onClick={() => setSelectedOrder(order)}
                        className="p-2 text-[#77786D] hover:text-[#424D32] hover:bg-[#F8F6F0] rounded-xl border border-[#E5E1D6]"
                        title="Full Order Details"
                      >
                        <Eye className="w-4 h-4" />
                      </button>

                      {/* Pending: Accept / Reject */}
                      {isPending && (
                        <>
                          <button
                            onClick={() => handleAcceptOrder(order)}
                            className="px-3.5 py-2 bg-[#65734A] hover:bg-[#424D32] text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-xs transition-colors"
                            title="Auto-route documents to assigned printers & start printing"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>APPROVE & PRINT</span>
                          </button>

                          <button
                            onClick={() => {
                              setRejectingOrder(order);
                              setRejectionReason('');
                            }}
                            className="px-3 py-2 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold rounded-xl border border-red-200 transition-colors"
                          >
                            <span>REJECT</span>
                          </button>
                        </>
                      )}

                      {/* Printing: Resume Remaining Files (if mid-batch paused or printer disconnected) */}
                      {isPrinting && (
                        <button
                          onClick={() => handleResumePrinting(order.id)}
                          className="px-3 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-xs transition-colors"
                          title="Resume remaining incomplete files without reprinting finished ones"
                        >
                          <Play className="w-3 h-3" />
                          <span>Resume Remaining</span>
                        </button>
                      )}

                      {/* Rejected: Re-accept */}
                      {isRejected && (
                        <button
                          onClick={() => {
                            setReacceptingOrder(order);
                            if (printers.length > 0) {
                              const onlineP = printers.find(p => p.is_online) || printers[0];
                              setSelectedPrinterId(onlineP.id);
                            }
                          }}
                          className="px-3.5 py-2 bg-[#E7EBD9] hover:bg-[#d9decb] text-[#424D32] text-xs font-bold rounded-xl flex items-center gap-1.5 border border-[#65734A] transition-colors"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>RE-ACCEPT ORDER</span>
                        </button>
                      )}

                      {/* Accepted / Printing / Ready: Direct Single-Click Collect & Complete */}
                      {(isAccepted || isPrinting || isReady) && (
                        <button
                          onClick={() => handleDirectComplete(order)}
                          className="px-3.5 py-2 bg-[#424D32] hover:bg-[#65734A] text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-xs transition-colors"
                          title="Direct single-click complete order & record revenue into Daily Earnings"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>COLLECT & COMPLETE</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Inline Expandable Documents List */}
                {isExpanded && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    className="mt-4 pt-3 border-t border-[#E5E1D6] space-y-2"
                  >
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#77786D] block">
                      Documents in Token #{order.token_number} ({docs.length}):
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {docs.map((doc, dIdx) => {
                        let s = {};
                        try {
                          s = typeof doc.print_settings === 'string' ? JSON.parse(doc.print_settings) : (doc.print_settings || {});
                        } catch (e) {}

                        return (
                          <div
                            key={doc.id || dIdx}
                            className="p-2.5 bg-[#F8F6F0] rounded-xl border border-[#E5E1D6] flex items-center justify-between text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <FileText className="w-4 h-4 text-[#65734A] flex-shrink-0" />
                              <div className="min-w-0">
                                <div className="font-semibold text-[#424D32] truncate">{doc.original_name}</div>
                                <div className="text-[10px] text-[#77786D] flex flex-wrap items-center gap-1 mt-0.5">
                                  <span>{doc.page_count} pg</span>
                                  <span>•</span>
                                  <span className={`font-bold ${s.colour === 'colour' ? 'text-amber-700' : 'text-slate-800'}`}>
                                    {s.colour === 'colour' ? 'Color' : 'B&W'}
                                  </span>
                                  <span>•</span>
                                  <span>{s.sides === 'double' ? 'Duplex' : '1-Side'}</span>
                                  <span>•</span>
                                  <span>{s.copies || 1} cp</span>
                                  {s.paperSize && s.paperSize.toUpperCase() !== 'A4' && (
                                    <>
                                      <span>•</span>
                                      <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-800 font-extrabold">
                                        {s.paperSize} Size
                                      </span>
                                    </>
                                  )}
                                  {s.binding && s.binding !== 'none' && (
                                    <>
                                      <span>•</span>
                                      <span className="px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 font-bold">
                                        {s.binding.replace(/_/g, ' ')}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 flex-shrink-0">
                              {/* Per-file Printer Assignment Selector */}
                              {isPending && (
                                <select
                                  value={docPrinterOverrideMap[doc.id] || (s.paperSize?.toUpperCase() !== 'A4' ? specialPrinterMap[order.id] : '') || ''}
                                  onChange={(e) => setDocPrinterOverrideMap(prev => ({ ...prev, [doc.id]: e.target.value }))}
                                  className="text-[10px] bg-white border border-[#E5E1D6] rounded px-1.5 py-0.5 font-medium text-[#424D32] max-w-[120px]"
                                  title="Assign specific printer for this file"
                                >
                                  <option value="">Auto-Route</option>
                                  {printers.map(p => (
                                    <option key={p.id} value={p.id}>
                                      {p.name}
                                    </option>
                                  ))}
                                </select>
                              )}

                            <a
                              href={orderApi.downloadDocumentUrl(doc.id)}
                              download
                              className="p-1.5 text-[#65734A] hover:bg-[#E7EBD9] rounded-lg transition-colors flex-shrink-0"
                              title="Download document"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </a>
                          </div>
                        </div>
                      );
                    })}
                    </div>
                  </motion.div>
                )}
              </motion.div>
            );
          })}
        </div>
      )}

      {/* Pagination Controls */}
      {totalPages > 1 && (
        <div className="flex justify-center gap-2 pt-4">
          <button
            disabled={page <= 1}
            onClick={() => setPage(p => Math.max(1, p - 1))}
            className="px-3 py-1.5 bg-white border border-[#E5E1D6] rounded-lg text-xs font-medium disabled:opacity-50"
          >
            Previous
          </button>
          <span className="px-3 py-1.5 text-xs text-[#77786D]">
            Page {page} of {totalPages}
          </span>
          <button
            disabled={page >= totalPages}
            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            className="px-3 py-1.5 bg-white border border-[#E5E1D6] rounded-lg text-xs font-medium disabled:opacity-50"
          >
            Next
          </button>
        </div>
      )}

      {/* PROMINENT "TOKEN PRINTED!" POPUP MODAL FOR OWNER */}
      {printedPopup && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 sm:p-7 border-2 border-[#65734A] shadow-2xl text-center">
            <div className="w-16 h-16 bg-[#E7EBD9] text-[#65734A] rounded-2xl flex items-center justify-center mx-auto mb-3 shadow-xs">
              <Sparkles className="w-8 h-8 text-[#65734A]" />
            </div>

            <span className="text-xs uppercase font-bold tracking-widest text-[#65734A] block mb-1">
              🎉 Physical Spooling Complete!
            </span>
            <div className="text-4xl sm:text-5xl font-black text-[#424D32] tracking-tight mb-2 font-mono">
              Token {printedPopup.tokenNumber} Printed!
            </div>

            <p className="text-sm font-semibold text-[#424D32] mb-1">
              Customer: {printedPopup.customerName || 'Shop Customer'}
            </p>
            <p className="text-xs text-[#77786D] mb-5">
              All {printedPopup.totalDocuments || ''} documents successfully spooled on <strong>{printedPopup.printerName}</strong>. Ready at the counter for pickup.
            </p>

            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => {
                  const ordId = printedPopup.orderId;
                  setPrintedPopup(null);
                  handleMarkReady(ordId);
                }}
                className="w-full py-3 bg-[#65734A] hover:bg-[#424D32] text-white font-bold text-xs rounded-xl shadow-md transition-colors flex items-center justify-center gap-1.5"
              >
                <PackageCheck className="w-4 h-4" />
                <span>MARK READY</span>
              </button>
              <button
                onClick={() => setPrintedPopup(null)}
                className="w-full py-3 bg-[#F8F6F0] hover:bg-[#E7EBD9] text-[#424D32] font-bold text-xs rounded-xl border border-[#E5E1D6] transition-colors"
              >
                DISMISS
              </button>
            </div>
          </div>
        </div>
      )}

      {/* LIVE INCOMING ORDER POP-UP MODAL */}
      {incomingOrderPopup && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 sm:p-7 border-2 border-[#65734A] shadow-2xl text-center">
            <div className="w-16 h-16 bg-[#E7EBD9] text-[#65734A] rounded-2xl flex items-center justify-center mx-auto mb-3 shadow-xs">
              <ShoppingBag className="w-8 h-8 animate-bounce" />
            </div>
            <span className="text-xs uppercase font-bold tracking-widest text-[#65734A] block mb-1">
              ⚡ Live Incoming Print Order
            </span>
            <div className="text-4xl sm:text-5xl font-black text-[#424D32] tracking-tight mb-2 font-mono">
              {incomingOrderPopup.token_number || incomingOrderPopup.tokenNumber || 'YX-1'}
            </div>
            <p className="text-sm font-semibold text-[#424D32] mb-1">
              Customer: {incomingOrderPopup.customer_name || incomingOrderPopup.customerName || 'Walk-in Customer'}
            </p>
            <p className="text-xs text-[#77786D] mb-5">
              {(incomingOrderPopup.documents && incomingOrderPopup.documents.length) || incomingOrderPopup.total_documents || incomingOrderPopup.totalDocuments || 1} document(s) • {incomingOrderPopup.total_pages || incomingOrderPopup.totalPages || 1} page(s) • <span className="font-bold text-[#424D32]">₹{incomingOrderPopup.total_estimated_price || incomingOrderPopup.totalCost || incomingOrderPopup.total_cost || '0.00'}</span>
            </p>

            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => {
                  const ord = incomingOrderPopup;
                  setIncomingOrderPopup(null);
                  setAcceptingOrder(ord);
                }}
                className="w-full py-3 bg-[#65734A] hover:bg-[#424D32] text-white font-bold text-xs rounded-xl shadow-md transition-colors flex items-center justify-center gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>ACCEPT & PRINT</span>
              </button>
              <button
                onClick={() => {
                  const ord = incomingOrderPopup;
                  setIncomingOrderPopup(null);
                  setRejectingOrder(ord);
                }}
                className="w-full py-3 bg-red-50 hover:bg-red-100 text-red-700 font-bold text-xs rounded-xl border border-red-200 transition-colors flex items-center justify-center gap-1.5"
              >
                <XCircle className="w-4 h-4" />
                <span>REJECT ORDER</span>
              </button>
            </div>
            <button
              onClick={() => setIncomingOrderPopup(null)}
              className="mt-3 text-[11px] text-[#77786D] hover:underline"
            >
              Dismiss / View in Table
            </button>
          </div>
        </div>
      )}

      {/* MODAL 1: ACCEPT ORDER WITH PRINTER SELECTION */}
      {acceptingOrder && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 border border-[#E5E1D6] shadow-xl">
            <div className="flex items-center gap-3 mb-4 pb-3 border-b border-[#E5E1D6]">
              <div className="w-10 h-10 bg-[#E7EBD9] text-[#65734A] rounded-xl flex items-center justify-center">
                <Printer className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-[#424D32] text-base font-serif-accent">
                  Accept Print Order #{acceptingOrder.token_number}
                </h3>
                <span className="text-xs text-[#77786D]">
                  Customer: {acceptingOrder.customer_name} ({acceptingOrder.total_pages} pages, ₹{acceptingOrder.total_estimated_price})
                </span>
              </div>
            </div>

            <form onSubmit={handleAcceptSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-[#424D32] mb-1.5">
                  Select Connected Physical Printer <span className="text-red-500">*</span>
                </label>
                <select
                  required
                  value={selectedPrinterId}
                  onChange={(e) => setSelectedPrinterId(e.target.value)}
                  className="w-full p-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs font-semibold text-[#424D32] focus:ring-2 focus:ring-[#65734A]"
                >
                  {printers.map((p) => {
                    const isOnline = p.is_enabled !== false && p.is_online !== false && p.status !== 'disconnected';
                    return (
                      <option key={p.id} value={p.id} disabled={!isOnline}>
                        {p.name} — {p.windows_printer_name} ({isOnline ? 'ONLINE' : 'OFFLINE / DISABLED'})
                      </option>
                    );
                  })}
                </select>
                {!printers.some((p) => p.is_enabled !== false && p.is_online !== false && p.status !== 'disconnected') && (
                  <p className="text-[11px] text-red-600 font-bold mt-1.5">
                    No online printers available! Start the Windows Printer Agent on your shop PC and ensure at least one printer is enabled & online.
                  </p>
                )}
                <p className="text-[11px] text-[#77786D] mt-1">
                  Approved documents route automatically to selected/smart-routed printers and print sequentially.
                </p>
              </div>

              {/* Order document summary */}
              <div className="bg-[#F8F6F0] p-3 rounded-xl border border-[#E5E1D6] text-xs space-y-1">
                <div className="flex justify-between font-medium">
                  <span className="text-[#77786D]">Total Documents:</span>
                  <span className="text-[#424D32]">{acceptingOrder.total_documents} file(s)</span>
                </div>
                <div className="flex justify-between font-medium">
                  <span className="text-[#77786D]">Total Printed Pages:</span>
                  <span className="text-[#424D32]">{acceptingOrder.total_pages} pages</span>
                </div>
                <div className="flex justify-between font-bold pt-1 border-t border-[#E5E1D6]">
                  <span>Total Amount:</span>
                  <span className="text-[#424D32]">₹{acceptingOrder.total_estimated_price}</span>
                </div>
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setAcceptingOrder(null)}
                  className="flex-1 py-2.5 border border-[#E5E1D6] text-[#424D32] rounded-xl text-xs font-semibold hover:bg-[#F8F6F0]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 py-2.5 bg-[#65734A] hover:bg-[#424D32] text-white rounded-xl text-xs font-bold transition-colors shadow-xs"
                >
                  Confirm & Dispatch to Spooler
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: REJECT ORDER WITH REASON */}
      {rejectingOrder && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 border border-[#E5E1D6] shadow-xl">
            <div className="flex items-center gap-3 mb-4 pb-3 border-b border-[#E5E1D6]">
              <div className="w-10 h-10 bg-red-100 text-red-600 rounded-xl flex items-center justify-center">
                <XCircle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-[#424D32] text-base font-serif-accent">
                  Reject Order #{rejectingOrder.token_number}
                </h3>
                <span className="text-xs text-[#77786D]">Customer: {rejectingOrder.customer_name}</span>
              </div>
            </div>

            <form onSubmit={handleRejectSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-[#424D32] mb-1">
                  Rejection Reason (Visible to Customer) <span className="text-red-500">*</span>
                </label>
                <textarea
                  required
                  rows="3"
                  placeholder="e.g. Document resolution too low, password-protected PDF, paper size unavailable..."
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  className="w-full p-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs focus:ring-2 focus:ring-red-400"
                />
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setRejectingOrder(null)}
                  className="flex-1 py-2.5 border border-[#E5E1D6] text-[#424D32] rounded-xl text-xs font-semibold hover:bg-[#F8F6F0]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold transition-colors"
                >
                  Confirm Rejection
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: RE-ACCEPT PREVIOUSLY REJECTED ORDER */}
      {reacceptingOrder && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 border border-[#E5E1D6] shadow-xl">
            <div className="flex items-center gap-3 mb-4 pb-3 border-b border-[#E5E1D6]">
              <div className="w-10 h-10 bg-[#E7EBD9] text-[#424D32] rounded-xl flex items-center justify-center">
                <RotateCcw className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-[#424D32] text-base font-serif-accent">
                  Re-accept Order #{reacceptingOrder.token_number}
                </h3>
                <span className="text-xs text-[#77786D]">Original token and history will be preserved.</span>
              </div>
            </div>

            <form onSubmit={handleReacceptSubmit} className="space-y-4">
              {reacceptingOrder.rejection_reason && (
                <div className="p-3 bg-red-50 text-red-800 text-xs rounded-xl border border-red-100">
                  <strong>Previous Rejection Reason:</strong> "{reacceptingOrder.rejection_reason}"
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-[#424D32] mb-1.5">
                  Select Target Physical Printer <span className="text-red-500">*</span>
                </label>
                <select
                  required
                  value={selectedPrinterId}
                  onChange={(e) => setSelectedPrinterId(e.target.value)}
                  className="w-full p-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs font-medium text-[#424D32] focus:ring-2 focus:ring-[#65734A]"
                >
                  {printers.map((p) => (
                    <option key={p.id} value={p.id} disabled={!p.is_online}>
                      {p.name} — {p.model} ({p.status.toUpperCase()})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setReacceptingOrder(null)}
                  className="flex-1 py-2.5 border border-[#E5E1D6] text-[#424D32] rounded-xl text-xs font-semibold hover:bg-[#F8F6F0]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 py-2.5 bg-[#65734A] hover:bg-[#424D32] text-white rounded-xl text-xs font-bold transition-colors"
                >
                  Confirm & Route to Printer
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 5: DETAILED ORDER & DOCUMENT PREVIEW */}
      {selectedOrder && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 border border-[#E5E1D6] shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-[#E5E1D6] mb-4">
              <div>
                <h3 className="font-bold text-lg text-[#424D32] font-serif-accent">
                  Order Details — #{selectedOrder.token_number || selectedOrder.tokenNumber || 'YX'}
                </h3>
                <span className="text-xs text-[#77786D]">
                  Placed on {selectedOrder.created_at || selectedOrder.createdAt ? new Date(selectedOrder.created_at || selectedOrder.createdAt).toLocaleString('en-IN') : new Date().toLocaleString('en-IN')}
                </span>
              </div>
              <button
                onClick={() => setSelectedOrder(null)}
                className="p-1.5 text-[#77786D] hover:text-[#424D32] rounded-lg cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* Customer Details */}
            <div className="bg-[#F8F6F0] p-4 rounded-xl border border-[#E5E1D6] grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs mb-4">
              <div>
                <span className="text-[#77786D] block">Customer</span>
                <span className="font-bold text-[#424D32]">{selectedOrder.customer_name || selectedOrder.customerName || 'Walk-in Customer'}</span>
              </div>
              <div>
                <span className="text-[#77786D] block">Status</span>
                <span className="font-bold uppercase text-[#424D32]">{selectedOrder.status || 'PENDING'}</span>
              </div>
              <div>
                <span className="text-[#77786D] block">Total Pages</span>
                <span className="font-bold text-[#424D32]">{selectedOrder.total_pages ?? selectedOrder.totalPages ?? 1}</span>
              </div>
              <div>
                <span className="text-[#77786D] block">Copies</span>
                <span className="font-bold text-[#424D32]">{selectedOrder.total_copies ?? selectedOrder.totalCopies ?? 1}</span>
              </div>
              <div>
                <span className="text-[#77786D] block">Estimated Total</span>
                <span className="font-bold text-[#424D32] text-sm">₹{selectedOrder.total_estimated_price ?? selectedOrder.totalCost ?? selectedOrder.total_cost ?? '0.00'}</span>
              </div>
            </div>

            {/* Uploaded Documents List */}
            <h4 className="text-xs font-bold text-[#77786D] uppercase mb-2">Uploaded Documents</h4>
            <div className="space-y-3 mb-6">
              {(selectedOrder.documents || []).map((doc, dIdx) => {
                let s = {};
                try {
                  s = typeof doc.print_settings === 'string' ? JSON.parse(doc.print_settings) : (doc.print_settings || doc.printSettings || {});
                } catch (e) {
                  s = doc.printSettings || {};
                }

                const docName = doc.original_name || doc.document_name || doc.originalName || doc.name || `Document ${dIdx + 1}.pdf`;
                const docPages = doc.page_count ?? doc.pageCount ?? 1;

                return (
                  <div
                    key={doc.id || dIdx}
                    className="p-3 bg-white border border-[#E5E1D6] rounded-xl flex items-center justify-between text-xs"
                  >
                    <div className="flex items-center gap-3">
                      <FileText className="w-5 h-5 text-[#65734A]" />
                      <div>
                        <div className="font-bold text-[#424D32]">{docName}</div>
                        <div className="text-[11px] text-[#77786D] mt-0.5">
                          {s.colour === 'colour' ? 'Colour' : 'B&W'} • {s.sides === 'double' ? 'Double-sided' : 'Single-sided'} • {s.paperSize || 'A4'} • {s.copies || 1} copies • {docPages} page(s)
                        </div>
                      </div>
                    </div>

                    <a
                      href={orderApi.downloadDocumentUrl(doc.id)}
                      download
                      className="px-3 py-1.5 bg-[#F8F6F0] hover:bg-[#E7EBD9] text-[#424D32] rounded-lg font-semibold flex items-center gap-1 border border-[#E5E1D6]"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download</span>
                    </a>
                  </div>
                );
              })}
            </div>

            <div className="text-right">
              <button
                onClick={() => setSelectedOrder(null)}
                className="px-5 py-2 bg-[#424D32] text-white rounded-xl text-xs font-bold"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 6: DELETE OPERATIONAL HISTORY (DESTRUCTIVE SAFEGUARD) */}
      {showDeleteModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 border-2 border-red-300 shadow-2xl">
            <div className="flex items-center gap-3 mb-4 pb-3 border-red-100 text-red-700">
              <AlertTriangle className="w-8 h-8 flex-shrink-0" />
              <div>
                <h3 className="font-bold text-lg font-serif-accent text-red-900 leading-none">
                  Purge Operational Order History
                </h3>
                <span className="text-xs text-red-600">
                  Destructive Action — Daily Financial Accounting Will Be Preserved
                </span>
              </div>
            </div>

            <div className="p-3 bg-red-50 text-red-800 text-xs rounded-xl mb-4 space-y-1">
              <p>• This action deletes operational order rows, documents, and print job logs.</p>
              <p>• <strong>Financial Safeguard:</strong> All daily earnings, revenue records, and accounting summaries are permanent and will NOT be erased.</p>
              <p>• Active printing jobs will NOT be deleted.</p>
            </div>

            <form onSubmit={handleDeleteOperationalHistory} className="space-y-4">
              {deleteError && (
                <div className="p-2.5 bg-red-100 text-red-800 text-xs rounded-lg font-medium">
                  {deleteError}
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-[#424D32] mb-1">
                  Choose Scope to Purge
                </label>
                <select
                  value={deleteFilterType}
                  onChange={(e) => setDeleteFilterType(e.target.value)}
                  className="w-full p-2 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs font-medium"
                >
                  <option value="all">All Operational Order Records</option>
                  <option value="completed_only">Completed Orders Only</option>
                  <option value="rejected_only">Rejected Orders Only</option>
                  <option value="date_range">Specific Date Range</option>
                </select>
              </div>

              {deleteFilterType === 'date_range' && (
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <label className="block text-[#77786D] mb-1">Start Date</label>
                    <input
                      type="date"
                      required
                      value={deleteStartDate}
                      onChange={(e) => setDeleteStartDate(e.target.value)}
                      className="w-full p-2 border border-[#E5E1D6] rounded-xl"
                    />
                  </div>
                  <div>
                    <label className="block text-[#77786D] mb-1">End Date</label>
                    <input
                      type="date"
                      required
                      value={deleteEndDate}
                      onChange={(e) => setDeleteEndDate(e.target.value)}
                      className="w-full p-2 border border-[#E5E1D6] rounded-xl"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-red-900 mb-1">
                  Type <span className="bg-red-100 px-1 py-0.5 rounded text-red-900">DELETE ALL</span> to confirm:
                </label>
                <input
                  type="text"
                  required
                  placeholder="DELETE ALL"
                  value={deleteConfirmationText}
                  onChange={(e) => setDeleteConfirmationText(e.target.value)}
                  className="w-full p-2 bg-white border border-red-300 rounded-xl text-xs font-mono font-bold text-red-900 focus:ring-2 focus:ring-red-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-[#424D32] mb-1">
                  Owner Password Re-authentication
                </label>
                <input
                  type="password"
                  required
                  placeholder="Enter your dashboard password"
                  value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                  className="w-full p-2 bg-white border border-[#E5E1D6] rounded-xl text-xs"
                />
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowDeleteModal(false)}
                  className="flex-1 py-2.5 border border-[#E5E1D6] text-[#424D32] rounded-xl text-xs font-semibold hover:bg-[#F8F6F0]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isDeleting}
                  className="flex-1 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold transition-colors shadow-xs"
                >
                  {isDeleting ? 'Purging...' : 'Confirm Purge'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
