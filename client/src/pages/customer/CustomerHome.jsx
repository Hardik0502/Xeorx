import React, { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import confetti from 'canvas-confetti';
import {
  Printer,
  Upload,
  FileText,
  Clock,
  CheckCircle2,
  AlertCircle,
  Trash2,
  Plus,
  Minus,
  Sparkles,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Sliders,
  Check,
  Loader2,
  BookOpen,
  ArrowRight,
  ShieldCheck,
  Tag,
} from 'lucide-react';
import { orderApi, uploadApi, serviceApi } from '../../services/api';
import { getSocket } from '../../services/socket';

export default function CustomerHome() {
  const navigate = useNavigate();

  // Shop status & services state
  const [shopSettings, setShopSettings] = useState({
    shop_name: 'Yash Xerox',
    tagline: 'Your documents, ready to print.',
  });
  const [servicesList, setServicesList] = useState([]);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [showRateCard, setShowRateCard] = useState(false);

  // Customer Details (Name optional)
  const [customerName, setCustomerName] = useState('');

  // Uploaded Documents Queue
  const [documents, setDocuments] = useState([]);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const fileInputRef = useRef(null);
  const activeUploadsRef = useRef(new Set());

  // Global "Apply to All" toolbar controls
  const [globalSettings, setGlobalSettings] = useState({
    colour: 'bw',
    sides: 'single',
    paperSize: 'A4',
    binding: 'none',
    copies: 1,
  });

  // Submission & Token Receipt Pass State
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submittedOrder, setSubmittedOrder] = useState(() => {
    try {
      const saved = localStorage.getItem('yx_customer_last_order');
      if (saved) {
        const parsed = JSON.parse(saved);
        const orderTime = new Date(parsed.created_at || parsed.createdAt || parsed.id || 0).getTime();
        if (Date.now() - orderTime < 24 * 60 * 60 * 1000) {
          return parsed;
        }
      }
    } catch (e) {}
    return null;
  });

  // Load shop settings and services on mount
  useEffect(() => {
    async function loadData() {
      try {
        const [settingsRes, servicesRes] = await Promise.all([
          serviceApi.getSettings(),
          serviceApi.getServices(),
        ]);
        if (settingsRes.data?.success && settingsRes.data.settings) {
          setShopSettings(settingsRes.data.settings);
          if (settingsRes.data.settings.shop_name) {
            document.title = `${settingsRes.data.settings.shop_name} — Print Order`;
          }
        }
        if (servicesRes.data?.success && Array.isArray(servicesRes.data.services)) {
          setServicesList(servicesRes.data.services);
        }
      } catch (e) {
        console.warn('Could not load shop settings:', e);
      } finally {
        setLoadingConfig(false);
      }
    }
    loadData();

    // Listen for live shop settings & services price changes from owner dashboard
    const socket = getSocket();
    const handleSettingsUpdate = (updatedSettings) => {
      if (updatedSettings) {
        setShopSettings((prev) => ({ ...prev, ...updatedSettings }));
        if (updatedSettings.shop_name) {
          document.title = `${updatedSettings.shop_name} — Print Order`;
        }
      }
    };

    const handleServicesUpdate = (updatedServices) => {
      if (Array.isArray(updatedServices)) {
        setServicesList(updatedServices);
      }
    };

    socket.on('shop_settings:updated', handleSettingsUpdate);
    socket.on('services:updated', handleServicesUpdate);

    return () => {
      socket.off('shop_settings:updated', handleSettingsUpdate);
      socket.off('services:updated', handleServicesUpdate);
    };
  }, []);

  // Dynamic Rate Lookup based on active database services
  const getRateForDoc = useCallback(
    (colour = 'bw', paperSize = 'A4') => {
      const isColour = colour === 'colour';
      const size = (paperSize || 'A4').toUpperCase();
      let serviceCode = isColour ? 'colour_a4' : 'bw_a4';
      if (size === 'A3') serviceCode = isColour ? 'colour_a3' : 'bw_a3';
      else if (size === 'A5') serviceCode = isColour ? 'colour_a5' : 'bw_a5';
      else if (size === 'LEGAL') serviceCode = isColour ? 'colour_legal' : 'bw_legal';

      const match = servicesList.find((s) => s.code === serviceCode);
      if (match) {
        const p = parseFloat(match.price_per_unit ?? match.price);
        if (!isNaN(p) && p > 0) return p;
      }
      return isColour ? 10.0 : 1.0;
    },
    [servicesList]
  );

  // Binding Price lookup
  const getBindingPrice = useCallback(
    (bindingType) => {
      if (!bindingType || bindingType === 'none') return 0;
      const cleanKey = bindingType.toLowerCase().replace(/ /g, '_');
      const match = servicesList.find((s) => s.code === bindingType || s.code === cleanKey);
      if (match) {
        const p = parseFloat(match.price_per_unit ?? match.price);
        if (!isNaN(p) && p > 0) return p;
      }
      if (cleanKey.includes('hard')) return 80.0;
      if (cleanKey.includes('book')) return 50.0;
      if (cleanKey.includes('spiral')) return 30.0;
      return 30.0;
    },
    [servicesList]
  );

  // Concurrent Upload Worker (Concurrency = 3)
  const startFileUpload = useCallback(async (doc) => {
    if (!doc || !doc.rawFile) return;
    if (activeUploadsRef.current.has(doc.id)) return;
    activeUploadsRef.current.add(doc.id);

    setDocuments((prev) =>
      prev.map((d) => (d.id === doc.id ? { ...d, status: 'uploading', progress: 2, errorMessage: '' } : d))
    );

    try {
      const res = await uploadApi.uploadSmart(doc.rawFile, {
        onProgress: (pct) => {
          setDocuments((prev) =>
            prev.map((d) => (d.id === doc.id ? { ...d, progress: Math.max(2, pct) } : d))
          );
        },
        onStage: (stage) => {
          setDocuments((prev) =>
            prev.map((d) =>
              d.id === doc.id
                ? {
                    ...d,
                    status: stage === 'processing' ? 'processing' : 'uploading',
                    progress: stage === 'processing' ? 100 : d.progress,
                  }
                : d
            )
          );
        },
      });

      const fileData = res.data?.file;
      if (
        res.data?.success &&
        fileData &&
        fileData.documentId &&
        Number.isInteger(fileData.pageCount) &&
        fileData.pageCount >= 1
      ) {
        setDocuments((prev) =>
          prev.map((d) =>
            d.id === doc.id
              ? {
                  ...d,
                  status: 'ready',
                  progress: 100,
                  documentId: fileData.documentId,
                  storedFilename: fileData.storedFilename,
                  filePath: fileData.filePath,
                  storageKey: fileData.storageKey,
                  sha256: fileData.sha256,
                  pageCount: fileData.pageCount,
                  isNormalized: Boolean(fileData.isNormalized),
                  verificationToken: fileData.verificationToken || null,
                  mimeType: fileData.mimeType || d.mimeType,
                  errorMessage: '',
                }
              : d
          )
        );
      } else {
        throw new Error(res.data?.message || 'Document processing did not return a verified page count.');
      }
    } catch (err) {
      console.error(`Upload failed for ${doc.originalName}:`, err);
      const errMsg =
        err.response?.data?.message ||
        err.message ||
        'Network or processing error during upload';
      if (err.response?.status === 413 || err.response?.data?.code === 'CLOUD_BLOB_REQUIRED') {
        setUploadError(errMsg);
      }
      setDocuments((prev) =>
        prev.map((d) =>
          d.id === doc.id
            ? {
                ...d,
                status: 'failed',
                progress: 0,
                pageCount: null,
                errorMessage: errMsg,
              }
            : d
        )
      );
    } finally {
      activeUploadsRef.current.delete(doc.id);
    }
  }, []);

  // Upload Queue Watcher
  useEffect(() => {
    const queuedDocs = documents.filter((d) => d.status === 'queued');
    const activeCount = activeUploadsRef.current.size;
    const maxConcurrency = 3;

    if (activeCount < maxConcurrency && queuedDocs.length > 0) {
      const slotsAvailable = maxConcurrency - activeCount;
      const docsToStart = queuedDocs.slice(0, slotsAvailable);

      for (const doc of docsToStart) {
        startFileUpload(doc);
      }
    }
  }, [documents, startFileUpload]);

  const SUPPORTED_EXTS = new Set([
    '.pdf',
    '.jpg',
    '.jpeg',
    '.png',
    '.webp',
    '.bmp',
    '.tif',
    '.tiff',
    '.docx',
    '.doc',
    '.pptx',
    '.ppt',
    '.xlsx',
    '.xls',
    '.odt',
    '.rtf',
    '.txt',
  ]);

  // Handle Local File Selection
  const handleFilesSelected = (selectedFiles) => {
    if (!selectedFiles || selectedFiles.length === 0) return;
    setUploadError('');

    const maxMb = parseInt(shopSettings.max_upload_size_mb, 10) || 10240;
    const maxBytes = maxMb * 1024 * 1024;
    const errors = [];
    const validFiles = [];

    for (const file of Array.from(selectedFiles)) {
      const dotIdx = file.name.lastIndexOf('.');
      const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : '';
      if (!SUPPORTED_EXTS.has(ext) && !(file.type && (file.type === 'application/pdf' || file.type.startsWith('image/')))) {
        errors.push(`"${file.name}" is an unsupported file format.`);
        continue;
      }
      if (file.size <= 0) {
        errors.push(`"${file.name}" is empty (0 bytes).`);
        continue;
      }
      if (file.size > maxBytes) {
        errors.push(`"${file.name}" exceeds the ${maxMb} MB maximum file size limit.`);
        continue;
      }
      validFiles.push(file);
    }

    if (errors.length > 0) {
      setUploadError(errors.join(' '));
    }

    if (validFiles.length === 0) {
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    const newDocs = validFiles.map((file, i) => {
      const uniqueId = `doc_${Date.now()}_${i}_${Math.random().toString(36).substring(2, 7)}`;
      return {
        id: uniqueId,
        documentId: null,
        rawFile: file,
        originalName: file.name,
        fileSizeBytes: file.size,
        mimeType: file.type || 'application/octet-stream',
        pageCount: null,
        status: 'queued',
        progress: 0,
        errorMessage: '',
        printSettings: {
          colour: globalSettings.colour,
          sides: globalSettings.sides,
          paperSize: globalSettings.paperSize,
          binding: globalSettings.binding,
          copies: globalSettings.copies,
          pageSelection: 'all',
          services: globalSettings.binding && globalSettings.binding !== 'none' ? [globalSettings.binding] : [],
        },
      };
    });

    setDocuments((prev) => [...prev, ...newDocs]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // Drag and Drop Handlers
  const handleDragOver = (e) => {
    e.preventDefault();
    setIsDragging(true);
  };
  const handleDragLeave = () => setIsDragging(false);
  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files) handleFilesSelected(e.dataTransfer.files);
  };

  // Remove Document
  const removeDocument = (id) => {
    activeUploadsRef.current.delete(id);
    setDocuments((prev) => prev.filter((d) => d.id !== id));
  };

  // Retry Upload
  const retryUpload = (id) => {
    const doc = documents.find((d) => d.id === id);
    if (doc) {
      setDocuments((prev) =>
        prev.map((d) => (d.id === id ? { ...d, status: 'queued', errorMessage: '' } : d))
      );
    }
  };

  // Retry All Failed
  const retryAllFailed = () => {
    setDocuments((prev) =>
      prev.map((d) => (d.status === 'failed' ? { ...d, status: 'queued', errorMessage: '' } : d))
    );
  };

  // Update Settings for a Single Document
  const updateDocumentSettings = (docId, partialSettings) => {
    setDocuments((prev) =>
      prev.map((d) => {
        if (d.id === docId) {
          const updated = { ...d.printSettings, ...partialSettings };
          if (partialSettings.binding !== undefined) {
            updated.services =
              partialSettings.binding && partialSettings.binding !== 'none'
                ? [partialSettings.binding]
                : [];
          }
          return { ...d, printSettings: updated };
        }
        return d;
      })
    );
  };

  // Apply Settings to All Documents in Queue
  const applySettingsToAll = (settingsDiff) => {
    setGlobalSettings((prev) => ({ ...prev, ...settingsDiff }));
    setDocuments((prev) =>
      prev.map((d) => {
        const updated = { ...d.printSettings, ...settingsDiff };
        if (settingsDiff.binding !== undefined) {
          updated.services =
            settingsDiff.binding && settingsDiff.binding !== 'none'
              ? [settingsDiff.binding]
              : [];
        }
        return { ...d, printSettings: updated };
      })
    );
  };

  // Calculate Accurate Price for a Single Document (Integer paise arithmetic matching backend)
  const calculateDocEstimatedTotal = (doc) => {
    if (!doc || doc.status !== 'ready' || !doc.pageCount || doc.pageCount < 1) {
      return {
        pagesToPrint: 0,
        logicalPages: 0,
        billableUnits: 0,
        copies: parseInt(doc?.printSettings?.copies, 10) || 1,
        rate: 0,
        baseCost: 0,
        bindingCost: 0,
        total: 0,
      };
    }

    const s = doc.printSettings || {};
    const copies = Math.max(1, parseInt(s.copies, 10) || 1);
    const pagesToPrint = parseInt(doc.pageCount, 10);

    const rate = getRateForDoc(s.colour, s.paperSize);
    const validRate = isNaN(rate) ? 1.0 : rate;
    const ratePaise = Math.round(validRate * 100);

    // Logical printable pages vs physical sheets for duplex
    const logicalPages = pagesToPrint * copies;
    const sheetsPerCopy = s.sides === 'double' ? Math.ceil(pagesToPrint / 2) : pagesToPrint;
    const billableUnits = sheetsPerCopy * copies;
    const baseCostPaise = billableUnits * ratePaise;

    let bindingCostPaise = 0;
    if (s.binding && s.binding !== 'none') {
      const bPrice = getBindingPrice(s.binding);
      bindingCostPaise = Math.round((isNaN(bPrice) ? 0 : bPrice) * 100) * copies;
    }

    const docTotalPaise = baseCostPaise + bindingCostPaise;

    return {
      pagesToPrint,
      logicalPages,
      billableUnits,
      copies,
      rate: validRate,
      baseCost: Number((baseCostPaise / 100).toFixed(2)),
      bindingCost: Number((bindingCostPaise / 100).toFixed(2)),
      total: Number((docTotalPaise / 100).toFixed(2)),
    };
  };

  // Queue Statistics
  const totalCount = documents.length;
  const readyDocs = documents.filter((d) => d.status === 'ready' && Number.isInteger(d.pageCount) && d.pageCount >= 1);
  const readyCount = readyDocs.length;
  const uploadingCount = documents.filter((d) => d.status === 'uploading').length;
  const processingCount = documents.filter((d) => d.status === 'processing').length;
  const queuedCount = documents.filter((d) => d.status === 'queued').length;
  const failedCount = documents.filter((d) => d.status === 'failed').length;
  const overallPercent = totalCount > 0 ? Math.round((readyCount / totalCount) * 100) : 0;
  const isUploadInProgress = uploadingCount > 0 || processingCount > 0 || queuedCount > 0;

  const grandTotalPaise = readyDocs.reduce((sum, doc) => {
    const est = calculateDocEstimatedTotal(doc).total;
    return sum + Math.round((isNaN(est) ? 0 : est) * 100);
  }, 0);
  const grandTotal = Number((grandTotalPaise / 100).toFixed(2));
  const totalPagesSum = readyDocs.reduce((sum, doc) => {
    const est = calculateDocEstimatedTotal(doc);
    return sum + (isNaN(est.logicalPages) ? 0 : est.logicalPages);
  }, 0);

  // Handle Order Submit
  const handleOrderSubmit = async (e) => {
    e.preventDefault();

    if (failedCount > 0) {
      alert(`Please remove or successfully retry the ${failedCount} failed document(s) before generating your token.`);
      return;
    }

    if (isUploadInProgress) {
      alert('Please wait for all documents to finish uploading and counting pages before submitting.');
      return;
    }

    if (readyCount === 0) {
      alert('Please upload and wait for at least one document to finish processing.');
      return;
    }

    setIsSubmitting(true);

    try {
      const orderPayload = {
        customerName: customerName.trim() || 'Walk-in Customer',
        customerPhone: 'N/A',
        customerEmail: undefined,
        documents: readyDocs.map((d) => ({
          documentId: d.documentId,
          verificationToken: d.verificationToken || undefined,
          name: d.originalName,
          originalName: d.originalName,
          storedFilename: d.storedFilename,
          printSettings: {
            ...d.printSettings,
            binding: d.printSettings?.binding || 'none',
            services:
              d.printSettings?.binding && d.printSettings.binding !== 'none'
                ? [d.printSettings.binding]
                : [],
          },
        })),
      };

      const res = await orderApi.createOrder(orderPayload);

      if (res.data?.success) {
        const createdOrder = res.data.order || res.data;
        const totalDocsCount = (createdOrder.documents && createdOrder.documents.length) || res.data.totalDocuments || readyDocs.length;
        const totalPgs = createdOrder.total_pages || createdOrder.totalPages || res.data.totalPages || totalPagesSum;
        const totalAmt = createdOrder.total_estimated_price || createdOrder.total_cost || createdOrder.totalCost || res.data.estimatedAmount || grandTotal;
        const custName = createdOrder.customer_name || createdOrder.customerName || res.data.customerName || customerName.trim() || 'Customer';
        const tokNum = res.data.tokenNumber || createdOrder.token_number || createdOrder.tokenNumber || 'YX-1';

        const finalOrderDetails = {
          ...res.data,
          ...createdOrder,
          tokenNumber: tokNum,
          totalDocuments: totalDocsCount,
          totalPages: totalPgs,
          estimatedAmount: totalAmt,
          customerName: custName,
        };

        setSubmittedOrder(finalOrderDetails);
        try {
          localStorage.setItem('yx_customer_last_order', JSON.stringify(finalOrderDetails));
        } catch (e) {}

        confetti({
          particleCount: 100,
          spread: 70,
          origin: { y: 0.6 },
          colors: ['#65734A', '#059669', '#F8F6F0', '#292B25'],
        });
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        alert(res.data?.message || 'Failed to place order.');
      }
    } catch (err) {
      console.error('Submit error:', err);
      alert(err.response?.data?.message || 'Failed to submit order. Please check connection.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // -------------------------------------------------------------
  // POST-SUBMISSION TOKEN PASS VIEW (CLEAN, NO LIVE STEPS)
  // -------------------------------------------------------------
  if (submittedOrder) {
    const displayDocsCount = submittedOrder.totalDocuments || (submittedOrder.documents && submittedOrder.documents.length) || readyDocs.length || 1;
    const displayPages = submittedOrder.totalPages || totalPagesSum || 1;
    const displayTotal = Number(
      submittedOrder.estimatedAmount ??
      submittedOrder.totalCost ??
      submittedOrder.total_cost ??
      submittedOrder.total_estimated_price ??
      grandTotal ??
      0
    );

    return (
      <div className="min-h-screen bg-[#F8F6F0] py-8 px-4 flex flex-col items-center justify-center">
        <motion.div
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="w-full max-w-md bg-white rounded-3xl shadow-[0_8px_30px_rgba(61,39,29,0.08)] border border-[#E5E1D6] overflow-hidden"
        >
          {/* Header */}
          <div className="bg-[#65734A] p-6 text-center text-[#F8F6F0] relative">
            <div className="w-10 h-10 bg-[#F8F6F0]/10 rounded-2xl flex items-center justify-center mx-auto mb-2 text-[#F8F6F0]">
              <Printer className="w-5 h-5" />
            </div>
            <span className="text-[10px] uppercase tracking-widest font-extrabold text-[#059669] block mb-1">
              {shopSettings.shop_name || 'Yash Xerox'} • Official Print Token
            </span>
            <h1 className="text-xl sm:text-2xl font-black font-serif-accent tracking-tight text-white">
              Print Request Placed!
            </h1>
            <p className="text-xs text-[#F8F6F0]/80 mt-1">
              Congrats! Thank you, {submittedOrder.customerName || customerName.trim() || 'Customer'}!
            </p>
          </div>

          <div className="p-6 text-center space-y-5">
            {/* Big High-Contrast Daily Token Display */}
            <div className="bg-[#F8F6F0] border-2 border-dashed border-[#65734A]/30 rounded-2xl p-6">
              <span className="text-[10px] uppercase font-bold tracking-wider text-[#77786D] block mb-1">
                Your Token Number
              </span>
              <div className="text-6xl sm:text-7xl font-black text-[#65734A] tracking-tight font-mono py-1">
                {submittedOrder.tokenNumber || 'YX-1'}
              </div>

              {/* Waiting Time (Max 10 mins) */}
              <div className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1 bg-white text-[#65734A] border border-[#E5E1D6] rounded-full text-xs font-bold shadow-2xs">
                <Clock className="w-3.5 h-3.5 text-[#059669]" />
                <span>Est. Waiting: {submittedOrder.estimatedWaitRange || '1–2 minutes'}</span>
              </div>

              <p className="text-[11px] text-[#77786D] mt-3">
                Please show this token number at the counter to collect your prints.
              </p>
            </div>

            {/* Order Summary Breakdown */}
            <div className="bg-white rounded-2xl border border-[#E5E1D6] p-4 text-xs space-y-2 text-left">
              <div className="flex justify-between text-[#77786D]">
                <span>Files Submitted</span>
                <span className="font-bold text-[#292B25]">{displayDocsCount} file(s)</span>
              </div>
              <div className="flex justify-between text-[#77786D]">
                <span>Total Billable Pages</span>
                <span className="font-bold text-[#292B25]">{displayPages} pages</span>
              </div>
              <div className="flex justify-between text-[#77786D] pt-2 border-t border-[#E5E1D6]">
                <span className="font-bold text-[#292B25]">Estimated Total</span>
                <span className="text-base font-black text-[#65734A]">
                  ₹{isNaN(displayTotal) ? '0.00' : displayTotal.toFixed(2)}
                </span>
              </div>
            </div>

            {/* Action Buttons */}
            <div>
              <button
                type="button"
                onClick={() => {
                  setSubmittedOrder(null);
                  setDocuments([]);
                  try {
                    localStorage.removeItem('yx_customer_last_order');
                  } catch (e) {}
                }}
                className="w-full min-h-[48px] bg-[#65734A] hover:bg-[#292B25] text-[#F8F6F0] font-bold rounded-2xl text-xs flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer"
              >
                <span>+ Upload & Place Another Order</span>
              </button>
            </div>
          </div>
        </motion.div>
      </div>
    );
  }

  // -------------------------------------------------------------
  // MAIN CUSTOMER ORDERING VIEW (MOBILE FIRST & SPACIOUS)
  // -------------------------------------------------------------
  return (
    <div className="min-h-screen bg-[#F8F6F0] text-[#292B25] pb-32">
      {/* Top Header */}
      <header className="bg-white/90 backdrop-blur-md border-b border-[#E5E1D6] sticky top-0 z-30 px-4 py-3">
        <div className="max-w-2xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 bg-[#65734A] rounded-xl flex items-center justify-center text-[#F8F6F0] shadow-xs">
              <Printer className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-extrabold text-base tracking-tight font-serif-accent text-[#292B25] leading-none">
                {shopSettings.shop_name || 'Yash Xerox'}
              </h1>
              <p className="text-[10px] text-[#77786D] mt-0.5">Automated Print Counter</p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowRateCard(!showRateCard)}
            className="text-[11px] font-bold px-3 py-1.5 rounded-xl border border-[#E5E1D6] bg-[#F8F6F0] hover:bg-[#E7EBD9] text-[#65734A] flex items-center gap-1 transition-colors cursor-pointer"
          >
            <Tag className="w-3.5 h-3.5 text-[#059669]" />
            <span>Rate Card</span>
            {showRateCard ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 py-4 space-y-4">
        {/* PREVIOUS SERVICE SECTION (COLLAPSIBLE RATE CARD) */}
        <AnimatePresence>
          {showRateCard && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="overflow-hidden"
            >
              <div className="bg-white rounded-2xl border border-[#E5E1D6] p-4 shadow-xs">
                <div className="flex items-center justify-between mb-3 pb-2 border-b border-[#E5E1D6]">
                  <div className="flex items-center gap-2">
                    <BookOpen className="w-4 h-4 text-[#65734A]" />
                    <h3 className="font-bold text-xs text-[#292B25]">
                      Standard Shop Rates & Services
                    </h3>
                  </div>
                  <span className="text-[10px] text-[#77786D] bg-[#F8F6F0] px-2 py-0.5 rounded-md border border-[#E5E1D6]">
                    Live Synced
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  {servicesList.length > 0 ? (
                    servicesList.map((svc) => (
                      <div
                        key={svc.id || svc.code}
                        className="bg-[#F8F6F0] p-2.5 rounded-xl border border-[#E5E1D6]"
                      >
                        <div className="text-[11px] font-medium text-[#77786D] truncate">{svc.name}</div>
                        <div className="text-sm font-black text-[#65734A] mt-0.5">
                          ₹{parseFloat(svc.price_per_unit ?? svc.price ?? 0).toFixed(0)}
                          <span className="text-[10px] font-normal text-[#77786D]">/{svc.unit_type ?? svc.unit ?? 'page'}</span>
                        </div>
                      </div>
                    ))
                  ) : (
                    <>
                      <div className="bg-[#F8F6F0] p-2.5 rounded-xl border border-[#E5E1D6]">
                        <div className="text-[11px] font-medium text-[#77786D]">B&W Xerox A4</div>
                        <div className="text-sm font-black text-[#65734A]">₹1/page</div>
                      </div>
                      <div className="bg-[#F8F6F0] p-2.5 rounded-xl border border-[#E5E1D6]">
                        <div className="text-[11px] font-medium text-[#77786D]">Colour Print A4</div>
                        <div className="text-sm font-black text-[#65734A]">₹10/page</div>
                      </div>
                      <div className="bg-[#F8F6F0] p-2.5 rounded-xl border border-[#E5E1D6]">
                        <div className="text-[11px] font-medium text-[#77786D]">B&W Print A3</div>
                        <div className="text-sm font-black text-[#65734A]">₹3/page</div>
                      </div>
                      <div className="bg-[#F8F6F0] p-2.5 rounded-xl border border-[#E5E1D6]">
                        <div className="text-[11px] font-medium text-[#77786D]">Book Binding</div>
                        <div className="text-sm font-black text-[#65734A]">₹50/item</div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <form onSubmit={handleOrderSubmit} className="space-y-4">
          {/* Customer Name Field (Compact) */}
          <div className="bg-white rounded-2xl p-3 sm:p-4 border border-[#E5E1D6] shadow-xs">
            <label className="block text-xs font-bold text-[#292B25] mb-1">
              Your Name <span className="font-normal text-[11px] text-[#77786D]">(Optional)</span>
            </label>
            <input
              type="text"
              placeholder="e.g. Rahul Sharma"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs text-[#292B25] placeholder-[#77786D] focus:outline-none focus:ring-2 focus:ring-[#65734A] transition-all"
            />
          </div>

          {/* Upload Drop Zone */}
          <div className="bg-white rounded-2xl p-4 sm:p-5 border border-[#E5E1D6] shadow-xs">
            <div className="flex items-center justify-between mb-3 pb-2 border-b border-[#E5E1D6]">
              <h3 className="font-bold text-[#292B25] text-xs sm:text-sm flex items-center gap-1.5">
                <Upload className="w-4 h-4 text-[#65734A]" />
                <span>Upload Documents & Photos</span>
              </h3>
              <span className="text-[11px] text-[#059669] font-bold">50–100+ files supported</span>
            </div>

            <div
              onClick={() => fileInputRef.current?.click()}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={`border-2 border-dashed rounded-2xl p-5 sm:p-6 text-center cursor-pointer transition-all ${
                isDragging
                  ? 'border-[#65734A] bg-[#E7EBD9] scale-[1.01]'
                  : 'border-[#D8CCC0] hover:border-[#65734A] bg-[#F8F6F0] hover:bg-[#E7EBD9]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.doc,.docx,.pptx,.ppt,.xlsx,.xls,.odt,.txt,.jpg,.jpeg,.png,.webp,.bmp,.tif,.tiff,image/*,application/pdf"
                onChange={(e) => handleFilesSelected(e.target.files)}
                className="hidden"
              />
              <div className="w-10 h-10 bg-white rounded-xl flex items-center justify-center text-[#65734A] mx-auto mb-2 shadow-2xs border border-[#E5E1D6]">
                <Upload className="w-5 h-5" />
              </div>
              <h4 className="font-bold text-xs sm:text-sm text-[#292B25]">
                Tap to Select Files or Photos
              </h4>
              <p className="text-[11px] text-[#77786D] mt-0.5">
                PDFs (even 500–1,000+ pages), Word/PPT Docs, and Photos (JPG, PNG). Up to {shopSettings.max_upload_size_mb || 1024} MB.
              </p>
            </div>

            {uploadError && (
              <div className="mt-3 p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-center gap-2">
                <AlertCircle className="w-4 h-4 flex-shrink-0" />
                <span>{uploadError}</span>
              </div>
            )}

            {/* Overall Progress Bar if uploading */}
            {totalCount > 0 && (
              <div className="mt-3 p-3 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <div className="font-bold text-[#292B25] flex items-center gap-1.5 text-[11px]">
                    {isUploadInProgress ? (
                      <Loader2 className="w-3 h-3 animate-spin text-[#059669]" />
                    ) : (
                      <CheckCircle2 className="w-3 h-3 text-[#65734A]" />
                    )}
                    <span>
                      {isUploadInProgress ? 'Processing files...' : 'All files ready for counter!'}
                    </span>
                  </div>
                  <span className="font-bold text-[#65734A] text-[11px]">
                    {readyCount} of {totalCount} Ready ({overallPercent}%)
                  </span>
                </div>

                <div className="w-full bg-[#E5E1D6] rounded-full h-1.5 overflow-hidden">
                  <div
                    className="bg-[#65734A] h-1.5 transition-all duration-300 rounded-full"
                    style={{ width: `${overallPercent}%` }}
                  />
                </div>

                <div className="flex items-center justify-between pt-0.5 text-[10px]">
                  <div className="flex items-center gap-1.5">
                    <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 font-bold border border-emerald-200">
                      ✓ {readyCount} Ready
                    </span>
                    {uploadingCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 font-bold border border-amber-200">
                        {uploadingCount} Uploading
                      </span>
                    )}
                    {failedCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-red-50 text-red-800 font-bold border border-red-200">
                        ✕ {failedCount} Failed
                      </span>
                    )}
                  </div>

                  {failedCount > 0 && (
                    <button
                      type="button"
                      onClick={retryAllFailed}
                      className="text-red-700 hover:text-red-900 font-bold underline cursor-pointer"
                    >
                      Retry Failed
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Global "Apply to All" Bulk Toolbar (Compact) */}
            {documents.length > 1 && (
              <div className="mt-3 p-3 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1 text-[11px] font-bold text-[#292B25]">
                    <Sliders className="w-3.5 h-3.5 text-[#65734A]" />
                    <span>Apply Settings to All {documents.length} Files</span>
                  </div>
                  <span className="text-[10px] text-[#77786D]">1-Tap Bulk Setup</span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-xs">
                  {/* Bulk Color */}
                  <div>
                    <label className="block text-[9px] font-bold text-[#77786D] mb-0.5">Color</label>
                    <div className="flex rounded-lg bg-white border border-[#E5E1D6] p-0.5">
                      <button
                        type="button"
                        onClick={() => applySettingsToAll({ colour: 'bw' })}
                        className={`flex-1 py-1 rounded text-[10px] font-bold transition-all ${
                          globalSettings.colour === 'bw'
                            ? 'bg-[#65734A] text-[#F8F6F0]'
                            : 'text-[#77786D]'
                        }`}
                      >
                        B&W
                      </button>
                      <button
                        type="button"
                        onClick={() => applySettingsToAll({ colour: 'colour' })}
                        className={`flex-1 py-1 rounded text-[10px] font-bold transition-all ${
                          globalSettings.colour === 'colour'
                            ? 'bg-[#059669] text-white'
                            : 'text-[#77786D]'
                        }`}
                      >
                        Color
                      </button>
                    </div>
                  </div>

                  {/* Bulk Sides */}
                  <div>
                    <label className="block text-[9px] font-bold text-[#77786D] mb-0.5">Sides</label>
                    <div className="flex rounded-lg bg-white border border-[#E5E1D6] p-0.5">
                      <button
                        type="button"
                        onClick={() => applySettingsToAll({ sides: 'single' })}
                        className={`flex-1 py-1 rounded text-[10px] font-bold transition-all ${
                          globalSettings.sides === 'single'
                            ? 'bg-[#65734A] text-[#F8F6F0]'
                            : 'text-[#77786D]'
                        }`}
                      >
                        1-Side
                      </button>
                      <button
                        type="button"
                        onClick={() => applySettingsToAll({ sides: 'double' })}
                        className={`flex-1 py-1 rounded text-[10px] font-bold transition-all ${
                          globalSettings.sides === 'double'
                            ? 'bg-[#65734A] text-[#F8F6F0]'
                            : 'text-[#77786D]'
                        }`}
                      >
                        Duplex
                      </button>
                    </div>
                  </div>

                  {/* Bulk Paper Size */}
                  <div>
                    <label className="block text-[9px] font-bold text-[#77786D] mb-0.5">Paper Size</label>
                    <select
                      value={globalSettings.paperSize}
                      onChange={(e) => applySettingsToAll({ paperSize: e.target.value })}
                      className="w-full py-1 px-1.5 bg-white border border-[#E5E1D6] rounded-lg text-[10px] font-bold text-[#292B25]"
                    >
                      <option value="A4">A4</option>
                      <option value="A3">A3</option>
                      <option value="Legal">Legal</option>
                      <option value="A5">A5</option>
                    </select>
                  </div>

                  {/* Bulk Copies Stepper */}
                  <div>
                    <label className="block text-[9px] font-bold text-[#77786D] mb-0.5">Copies</label>
                    <div className="flex items-center border border-[#E5E1D6] rounded-lg bg-white overflow-hidden h-[28px]">
                      <button
                        type="button"
                        onClick={() =>
                          applySettingsToAll({
                            copies: Math.max(1, (globalSettings.copies || 1) - 1),
                          })
                        }
                        className="w-7 h-full flex items-center justify-center hover:bg-[#F8F6F0] text-[#292B25] font-bold"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="flex-1 text-center text-[10px] font-bold text-[#292B25]">
                        {globalSettings.copies || 1}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          applySettingsToAll({
                            copies: (globalSettings.copies || 1) + 1,
                          })
                        }
                        className="w-7 h-full flex items-center justify-center hover:bg-[#F8F6F0] text-[#292B25] font-bold"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Document Cards List — Mobile Optimized & Compact (2 Cards fit on screen) */}
            {documents.length > 0 && (
              <div className="mt-3 space-y-2.5">
                <div className="flex items-center justify-between text-[11px] text-[#77786D] font-bold uppercase tracking-wider px-0.5">
                  <span>{documents.length} File{documents.length > 1 ? 's' : ''} in Order</span>
                  <span>Print Preferences</span>
                </div>

                {documents.map((doc, idx) => {
                  const est = calculateDocEstimatedTotal(doc);
                  const isColor = doc.printSettings.colour === 'colour';
                  const isDuplex = doc.printSettings.sides === 'double';
                  const pSize = doc.printSettings.paperSize || 'A4';
                  const binding = doc.printSettings.binding || 'none';

                  return (
                    <motion.div
                      key={doc.id}
                      initial={{ opacity: 0, y: 3 }}
                      animate={{ opacity: 1, y: 0 }}
                      className={`border rounded-2xl p-3 bg-white shadow-2xs transition-all ${
                        doc.status === 'failed'
                          ? 'border-red-300 bg-red-50/20'
                          : doc.status === 'uploading'
                          ? 'border-amber-300 bg-amber-50/20'
                          : 'border-[#E5E1D6]'
                      }`}
                    >
                      {/* Compact Header: File info + Status + RED Delete Icon (NO "Print Ready" text) */}
                      <div className="flex items-center justify-between gap-2 mb-2 pb-1.5 border-b border-[#F8F6F0]">
                        <div className="flex items-center gap-2 min-w-0">
                          <div
                            className={`w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 ${
                              doc.status === 'ready'
                                ? 'bg-[#F8F6F0] text-[#65734A] border border-[#E5E1D6]'
                                : doc.status === 'uploading'
                                ? 'bg-amber-100 text-amber-700'
                                : doc.status === 'failed'
                                ? 'bg-red-100 text-red-600'
                                : 'bg-gray-100 text-gray-500'
                            }`}
                          >
                            {doc.status === 'uploading' ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <FileText className="w-3.5 h-3.5" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="font-bold text-xs text-[#292B25] truncate">
                              <span className="text-[#77786D] font-normal mr-1">#{idx + 1}</span>
                              {doc.originalName}
                            </div>
                            <div className="text-[10px] text-[#77786D] flex items-center gap-1">
                              <span>{(doc.fileSizeBytes / (1024 * 1024)).toFixed(1)} MB</span>
                              <span>•</span>
                              {doc.status === 'ready' && doc.pageCount ? (
                                <span className="font-semibold text-[#65734A]">{doc.pageCount} page(s)</span>
                              ) : doc.status === 'processing' ? (
                                <span className="font-semibold text-amber-700">Counting pages...</span>
                              ) : doc.status === 'failed' ? (
                                <span className="font-semibold text-red-600">Failed</span>
                              ) : (
                                <span className="text-[#77786D]">Uploading...</span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Status + Explicit RED Delete Icon */}
                        <div className="flex items-center gap-1 flex-shrink-0">
                          {doc.status === 'uploading' && (
                            <span className="text-[9px] px-1.5 py-0.5 bg-amber-100 text-amber-800 rounded font-bold">
                              {doc.progress || 5}%
                            </span>
                          )}
                          {doc.status === 'processing' && (
                            <span className="text-[9px] px-1.5 py-0.5 bg-blue-100 text-blue-800 rounded font-bold">
                              Processing...
                            </span>
                          )}
                          {doc.status === 'ready' && (
                            <span className="text-[9px] px-1.5 py-0.5 bg-emerald-50 text-emerald-800 rounded font-bold border border-emerald-200">
                              ✓ Ready
                            </span>
                          )}
                          {doc.status === 'failed' && (
                            <button
                              type="button"
                              onClick={() => retryUpload(doc.id)}
                              className="px-1.5 py-0.5 bg-red-600 hover:bg-red-700 text-white rounded text-[9px] font-bold flex items-center gap-1 cursor-pointer"
                            >
                              <RotateCcw className="w-2.5 h-2.5" />
                              Retry
                            </button>
                          )}
                          {/* Trash icon explicitly red colored */}
                          <button
                            type="button"
                            onClick={() => removeDocument(doc.id)}
                            className="p-1.5 text-red-500 hover:text-red-700 bg-red-50 hover:bg-red-100 rounded-lg transition-colors cursor-pointer"
                            title="Remove file"
                          >
                            <Trash2 className="w-3.5 h-3.5 text-red-500" />
                          </button>
                        </div>
                      </div>

                      {/* Compact Controls Row 1: Color & Sides in one clean line */}
                      <div className="grid grid-cols-2 gap-2 mb-2">
                        {/* Color vs B&W */}
                        <div className="flex bg-[#E7EBD9] p-0.5 rounded-lg">
                          <button
                            type="button"
                            onClick={() => updateDocumentSettings(doc.id, { colour: 'bw' })}
                            className={`flex-1 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                              !isColor
                                ? 'bg-[#65734A] text-[#F8F6F0] shadow-2xs'
                                : 'text-[#77786D] hover:text-[#292B25]'
                            }`}
                          >
                            B&W
                          </button>
                          <button
                            type="button"
                            onClick={() => updateDocumentSettings(doc.id, { colour: 'colour' })}
                            className={`flex-1 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                              isColor
                                ? 'bg-[#059669] text-white shadow-2xs'
                                : 'text-[#77786D] hover:text-[#292B25]'
                            }`}
                          >
                            Color
                          </button>
                        </div>

                        {/* 1-Side vs Duplex */}
                        <div className="flex bg-[#E7EBD9] p-0.5 rounded-lg">
                          <button
                            type="button"
                            onClick={() => updateDocumentSettings(doc.id, { sides: 'single' })}
                            className={`flex-1 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                              !isDuplex
                                ? 'bg-[#65734A] text-[#F8F6F0] shadow-2xs'
                                : 'text-[#77786D] hover:text-[#292B25]'
                            }`}
                          >
                            1-Side
                          </button>
                          <button
                            type="button"
                            onClick={() => updateDocumentSettings(doc.id, { sides: 'double' })}
                            className={`flex-1 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                              isDuplex
                                ? 'bg-[#65734A] text-[#F8F6F0] shadow-2xs'
                                : 'text-[#77786D] hover:text-[#292B25]'
                            }`}
                          >
                            Duplex
                          </button>
                        </div>
                      </div>

                      {/* Compact Controls Row 2: Paper Size & Copies Stepper in one clean line */}
                      <div className="grid grid-cols-2 gap-2 mb-2">
                        {/* Paper Size (A4, A3, Legal, A5) */}
                        <div className="flex bg-[#E7EBD9] p-0.5 rounded-lg">
                          {['A4', 'A3', 'Legal', 'A5'].map((sz) => (
                            <button
                              key={sz}
                              type="button"
                              onClick={() => updateDocumentSettings(doc.id, { paperSize: sz })}
                              className={`flex-1 py-1 rounded-md text-[10px] font-bold transition-all cursor-pointer ${
                                pSize.toUpperCase() === sz.toUpperCase()
                                  ? sz === 'A3'
                                    ? 'bg-[#9E5828] text-white shadow-2xs'
                                    : 'bg-[#65734A] text-[#F8F6F0] shadow-2xs'
                                  : 'text-[#77786D] hover:text-[#292B25]'
                              }`}
                            >
                              {sz}
                            </button>
                          ))}
                        </div>

                        {/* Copies Stepper */}
                        <div className="flex items-center border border-[#E5E1D6] rounded-lg bg-white overflow-hidden h-[30px]">
                          <button
                            type="button"
                            onClick={() =>
                              updateDocumentSettings(doc.id, {
                                copies: Math.max(1, (doc.printSettings.copies || 1) - 1),
                              })
                            }
                            className="w-8 h-full flex items-center justify-center bg-[#F8F6F0] hover:bg-[#E7EBD9] text-[#292B25] font-bold cursor-pointer transition-colors"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="flex-1 text-center font-bold text-xs text-[#292B25]">
                            {doc.printSettings.copies || 1}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              updateDocumentSettings(doc.id, {
                                copies: (doc.printSettings.copies || 1) + 1,
                              })
                            }
                            className="w-8 h-full flex items-center justify-center bg-[#F8F6F0] hover:bg-[#E7EBD9] text-[#292B25] font-bold cursor-pointer transition-colors"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {/* Compact Controls Row 3: Binding Options (Clean single-line pills) */}
                      <div className="pt-1.5 border-t border-[#F8F6F0]">
                        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
                          <span className="text-[10px] font-bold text-[#77786D] flex-shrink-0">
                            Binding:
                          </span>
                          {[
                            { key: 'none', label: 'None' },
                            { key: 'spiral_binding', label: 'Spiral +₹30' },
                            { key: 'book_binding', label: 'Book +₹50' },
                            { key: 'hard_binding', label: 'Hard +₹80' },
                          ].map((bOpt) => {
                            const active = (binding || 'none') === bOpt.key;
                            return (
                              <button
                                key={bOpt.key}
                                type="button"
                                onClick={() => updateDocumentSettings(doc.id, { binding: bOpt.key })}
                                className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition-all whitespace-nowrap cursor-pointer ${
                                  active
                                    ? 'bg-[#65734A] text-[#F8F6F0] shadow-2xs'
                                    : 'bg-[#F8F6F0] text-[#77786D] hover:text-[#292B25] border border-[#E5E1D6]'
                                }`}
                              >
                                {bOpt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Processing / Failed Error Message Banner */}
                      {doc.status === 'failed' && doc.errorMessage && (
                        <div className="mb-2 p-2 rounded-xl bg-red-50 border border-red-200 text-[11px] text-red-700 font-medium">
                          {doc.errorMessage}
                        </div>
                      )}

                      {/* Card Footer: Clear specs and item total */}
                      <div className="mt-2 pt-1.5 border-t border-[#E5E1D6] flex items-center justify-between text-[11px]">
                        <span className="text-[#77786D]">
                          {doc.status === 'ready' ? (
                            <>
                              {est.pagesToPrint} pg × {est.copies} cp = <strong className="text-[#292B25]">{est.logicalPages} printable</strong>
                              {isDuplex ? ` (${est.billableUnits} duplex sheets)` : ''} • ₹{est.rate}/pg
                              {binding !== 'none' && ` + ${binding.replace(/_/g, ' ')}`}
                            </>
                          ) : (
                            <span>Awaiting verified page count...</span>
                          )}
                        </span>
                        <span className="font-extrabold text-[#65734A] text-xs">
                          {doc.status === 'ready' ? `₹${est.total.toFixed(2)}` : '—'}
                        </span>
                      </div>
                    </motion.div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Sticky Bottom Order Bar */}
          {documents.length > 0 ? (
            <div className="fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur-md border-t border-[#E5E1D6] p-3 sm:p-4 z-30 shadow-[0_-4px_20px_rgba(61,39,29,0.06)]">
              <div className="max-w-2xl mx-auto flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="text-[10px] text-[#77786D] uppercase font-bold tracking-wider block">
                    Estimated Total
                  </span>
                  <div className="text-2xl sm:text-3xl font-black text-[#65734A] leading-tight">
                    ₹{grandTotal.toFixed(2)}
                  </div>
                  <div className="text-[11px] text-[#77786D] truncate">
                    {totalPagesSum} printable pages • {readyCount} of {totalCount} ready
                    {failedCount > 0 && <span className="text-red-600 font-bold"> • {failedCount} failed</span>}
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isSubmitting || isUploadInProgress || failedCount > 0 || readyCount === 0}
                  className="min-h-[48px] px-6 sm:px-8 bg-[#65734A] hover:bg-[#292B25] active:scale-[0.99] disabled:opacity-50 text-[#F8F6F0] font-bold rounded-2xl shadow-sm transition-all flex items-center justify-center gap-2 text-xs sm:text-sm flex-shrink-0 cursor-pointer"
                >
                  {isSubmitting ? (
                    <span>Generating Token...</span>
                  ) : isUploadInProgress ? (
                    <div className="flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F8F6F0]" />
                      <span>Uploading ({readyCount}/{totalCount})...</span>
                    </div>
                  ) : (
                    <>
                      <span>Generate Print Token</span>
                      <Sparkles className="w-3.5 h-3.5 text-[#059669]" />
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : (
            <div className="text-center py-6 text-xs text-[#77786D]">
              <span>👆 Upload files or photos above to select print preferences and generate your counter token.</span>
            </div>
          )}
        </form>
      </main>
    </div>
  );
}
