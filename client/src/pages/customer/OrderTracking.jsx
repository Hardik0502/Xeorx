import React, { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Printer,
  Clock,
  CheckCircle2,
  AlertCircle,
  FileText,
  ArrowLeft,
  RefreshCw,
  Copy,
  Check,
  PackageCheck,
  XCircle,
} from 'lucide-react';
import { orderApi } from '../../services/api';
import { getSocket, joinOrderTracking } from '../../services/socket';

export default function OrderTracking() {
  const { trackingToken } = useParams();
  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    fetchOrderStatus();

    // Socket real-time subscription
    const socket = getSocket();
    joinOrderTracking(trackingToken);

    const handleStatusUpdate = (payload) => {
      setOrder((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          status: payload.status,
          rejection_reason: payload.rejectionReason || prev.rejection_reason,
          printer_name: payload.details?.printerName || prev.printer_name,
        };
      });
    };

    socket.on('order:status_updated', handleStatusUpdate);

    const intervalId = setInterval(() => {
      if (!socket.connected || socket.isFallback) {
        fetchOrderStatus(true);
      }
    }, 3500);

    return () => {
      clearInterval(intervalId);
      socket.off('order:status_updated', handleStatusUpdate);
    };
  }, [trackingToken]);

  const fetchOrderStatus = async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      setError('');
      const res = await orderApi.trackOrder(trackingToken);
      if (res.data.success) {
        setOrder(res.data.order);
      } else {
        setError('Order not found.');
      }
    } catch (err) {
      console.error('Fetch Tracking Error:', err);
      setError('Could not retrieve order details. Please check your tracking link.');
    } finally {
      setLoading(false);
    }
  };

  const copyTrackingUrl = () => {
    navigator.clipboard.writeText(window.location.href);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  // Status mapping for interactive timeline
  const statusSteps = [
    { key: 'pending', label: 'Order Placed', desc: 'Awaiting shop review at counter' },
    { key: 'accepted', label: 'Approved', desc: 'Routed to physical printer queue' },
    { key: 'printing', label: 'Printing', desc: 'Hardware spooler printing documents' },
    { key: 'ready', label: 'Ready for Pickup', desc: 'Finished and ready at counter' },
    { key: 'completed', label: 'Completed', desc: 'Delivered and collected' },
  ];

  const getStepIndex = (status) => {
    const map = { pending: 0, accepted: 1, printing: 2, ready: 3, completed: 4, rejected: -1 };
    return map[status] !== undefined ? map[status] : 0;
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4">
        <div className="text-center">
          <RefreshCw className="w-8 h-8 text-[#059669] animate-spin mx-auto mb-3" />
          <p className="text-xs text-[#64748B]">Loading live order status...</p>
        </div>
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4">
        <div className="bg-white p-8 rounded-3xl border border-[#E2E8F0] shadow-sm max-w-md text-center">
          <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-3" />
          <h2 className="text-xl font-bold text-[#1E293B] mb-2 font-serif-accent">Tracking Link Not Found</h2>
          <p className="text-xs text-[#64748B] mb-6">{error || 'Unable to locate order with this token.'}</p>
          <Link
            to="/"
            className="inline-flex items-center gap-2 bg-[#059669] text-white px-5 py-2.5 rounded-xl font-bold text-xs hover:bg-[#047857] transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Home</span>
          </Link>
        </div>
      </div>
    );
  }

  const currentStep = getStepIndex(order.status);
  const isRejected = order.status === 'rejected';

  return (
    <div className="min-h-screen bg-[#F8FAFC] pb-20 text-[#1E293B]">
      {/* Top Header */}
      <header className="bg-white border-b border-[#E2E8F0] sticky top-0 z-10 shadow-xs">
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2 text-xs font-bold text-[#059669] hover:underline">
            <ArrowLeft className="w-4 h-4" />
            <span>Place Another Order</span>
          </Link>

          <button
            onClick={copyTrackingUrl}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#1E293B] rounded-xl text-xs font-semibold transition-colors"
          >
            {copiedLink ? <Check className="w-3.5 h-3.5 text-[#059669]" /> : <Copy className="w-3.5 h-3.5 text-[#64748B]" />}
            <span>{copiedLink ? 'Link Copied!' : 'Copy Link'}</span>
          </button>
        </div>
      </header>

      {/* Main Tracking Content */}
      <main className="max-w-2xl mx-auto px-4 py-6 sm:py-8">
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-5"
        >
          {/* Token Hero Card */}
          <div className="bg-white rounded-3xl border border-[#E2E8F0] p-6 text-center shadow-xs">
            <span className="text-[10px] uppercase font-black tracking-widest text-[#64748B]">
              Today's Daily Token Pass
            </span>
            <div className="text-5xl sm:text-6xl font-black text-[#059669] my-2 tracking-tight font-mono">
              {order.token_number}
            </div>

            {/* Status Pills */}
            <div className="mt-3 inline-flex items-center gap-2 px-4 py-1.5 rounded-full text-xs font-bold uppercase tracking-wider">
              {isRejected ? (
                <span className="bg-red-100 text-red-800 px-3 py-1 rounded-full flex items-center gap-1.5">
                  <XCircle className="w-4 h-4" />
                  Order Declined
                </span>
              ) : order.status === 'ready' ? (
                <span className="bg-emerald-100 text-emerald-800 px-3.5 py-1 rounded-full flex items-center gap-1.5 animate-bounce font-black">
                  <PackageCheck className="w-4 h-4 text-emerald-600" />
                  Ready at Counter for Pickup!
                </span>
              ) : order.status === 'printing' ? (
                <span className="bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] px-3.5 py-1 rounded-full flex items-center gap-1.5 font-bold animate-pulse">
                  <Printer className="w-4 h-4 text-[#059669]" />
                  Printing in Progress {order.printer_name ? `(${order.printer_name})` : ''}
                </span>
              ) : order.status === 'accepted' ? (
                <span className="bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0] px-3 py-1 rounded-full flex items-center gap-1.5 font-bold">
                  <CheckCircle2 className="w-4 h-4 text-[#059669]" />
                  Approved by Shop
                </span>
              ) : order.status === 'completed' ? (
                <span className="bg-gray-100 text-gray-700 px-3 py-1 rounded-full flex items-center gap-1.5 font-bold">
                  <CheckCircle2 className="w-4 h-4 text-gray-600" />
                  Order Completed
                </span>
              ) : (
                <span className="bg-amber-100 text-amber-800 px-3 py-1 rounded-full flex items-center gap-1.5 font-bold">
                  <Clock className="w-4 h-4" />
                  Awaiting Shop Approval
                </span>
              )}
            </div>

            {/* Waiting Time Notice */}
            {!isRejected && order.status !== 'completed' && (
              <div className="mt-4 flex items-center justify-center gap-1.5 text-xs text-[#64748B]">
                <Clock className="w-3.5 h-3.5 text-[#059669]" />
                <span>
                  {order.status === 'ready'
                    ? 'Your documents are printed and ready at the counter!'
                    : `Estimated waiting time: ${order.estimatedWaitRange || '3–5 minutes'}.`}
                </span>
              </div>
            )}
          </div>

          {/* Rejection Alert */}
          {isRejected && (
            <div className="bg-red-50 border border-red-200 rounded-3xl p-5 text-red-900">
              <div className="flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
                <div>
                  <h4 className="font-bold text-sm">Order Declined by Shop</h4>
                  <p className="text-xs text-red-700 mt-1">
                    Reason: <strong>"{order.rejection_reason || 'File requires review'}"</strong>
                  </p>
                  <p className="text-xs text-red-600 mt-2">
                    Please visit the shop counter or re-submit with adjusted file preferences.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Live Progress Timeline */}
          {!isRejected && (
            <div className="bg-white rounded-3xl border border-[#E2E8F0] p-5 sm:p-6 shadow-xs">
              <h3 className="font-bold text-sm text-[#1E293B] mb-4">Live Order Progress</h3>

              <div className="space-y-4">
                {statusSteps.map((step, idx) => {
                  const isDone = currentStep >= idx;
                  const isCurrent = currentStep === idx;
                  return (
                    <div key={step.key} className="flex items-start gap-3">
                      <div className="flex flex-col items-center">
                        <div
                          className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold transition-all ${
                            isDone
                              ? 'bg-[#059669] text-white shadow-xs'
                              : isCurrent
                              ? 'bg-[#10B981] text-white ring-4 ring-[#A7F3D0]'
                              : 'bg-[#F1F5F9] text-[#94A3B8] border border-[#CBD5E1]'
                          }`}
                        >
                          {isDone ? <Check className="w-4 h-4" /> : idx + 1}
                        </div>
                        {idx < statusSteps.length - 1 && (
                          <div
                            className={`w-0.5 h-7 my-1 ${
                              currentStep > idx ? 'bg-[#059669]' : 'bg-[#E2E8F0]'
                            }`}
                          />
                        )}
                      </div>

                      <div className="pt-0.5">
                        <div
                          className={`text-xs sm:text-sm font-bold ${
                            isCurrent ? 'text-[#059669]' : isDone ? 'text-[#1E293B]' : 'text-[#94A3B8]'
                          }`}
                        >
                          {step.label}
                        </div>
                        <div className="text-[11px] text-[#64748B]">{step.desc}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Order Summary & Documents List */}
          <div className="bg-white rounded-3xl border border-[#E2E8F0] p-5 sm:p-6 shadow-xs">
            <h3 className="font-bold text-sm text-[#1E293B] mb-3">Order Details</h3>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs mb-4 pb-4 border-b border-[#E2E8F0]">
              <div>
                <span className="text-[#64748B] block">Customer</span>
                <span className="font-bold text-[#1E293B]">{order.customer_name}</span>
              </div>
              <div>
                <span className="text-[#64748B] block">Total Files</span>
                <span className="font-bold text-[#1E293B]">{order.total_documents} file(s)</span>
              </div>
              <div>
                <span className="text-[#64748B] block">Printed Pages</span>
                <span className="font-bold text-[#1E293B]">{order.total_pages} pages</span>
              </div>
              <div>
                <span className="text-[#64748B] block">Estimated Total</span>
                <span className="font-black text-[#059669] text-sm">₹{order.total_estimated_price}</span>
              </div>
            </div>

            {/* Document Items */}
            <h4 className="text-xs font-bold text-[#64748B] uppercase mb-2">Submitted Files ({order.documents?.length || 0})</h4>
            <div className="space-y-2">
              {(order.documents || []).map((doc) => {
                let s = {};
                try {
                  s = typeof doc.print_settings === 'string' ? JSON.parse(doc.print_settings) : (doc.print_settings || {});
                } catch (e) {}

                return (
                  <div
                    key={doc.id}
                    className="flex items-center justify-between p-3 bg-[#F8FAFC] rounded-2xl border border-[#E2E8F0] text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileText className="w-4 h-4 text-[#059669] flex-shrink-0" />
                      <div className="min-w-0">
                        <div className="font-bold text-[#1E293B] truncate">{doc.original_name}</div>
                        <div className="text-[10px] text-[#64748B] flex flex-wrap items-center gap-1 mt-0.5">
                          <span>{s.colour === 'colour' ? 'Colour' : 'B&W'}</span>
                          <span>•</span>
                          <span>{s.sides === 'double' ? 'Duplex' : '1-Side'}</span>
                          <span>•</span>
                          <span>{s.paperSize || 'A4'}</span>
                          <span>•</span>
                          <span>{s.copies || 1} cp</span>
                          {s.binding && s.binding !== 'none' && (
                            <>
                              <span>•</span>
                              <span className="text-[#059669] font-bold">{s.binding.replace(/_/g, ' ')}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <span className="font-bold text-[#059669] px-2 py-0.5 bg-white rounded-lg border border-[#E2E8F0] flex-shrink-0">
                      {doc.page_count} pg
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </motion.div>
      </main>
    </div>
  );
}
