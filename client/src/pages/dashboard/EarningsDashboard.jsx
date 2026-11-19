import React, { useState, useEffect } from 'react';
import {
  IndianRupee,
  Calendar,
  Download,
  Filter,
  CheckCircle2,
  Clock,
  TrendingUp,
  FileSpreadsheet,
  ArrowUpRight,
} from 'lucide-react';
import { earningsApi } from '../../services/api';

export default function EarningsDashboard() {
  const [dailyEarnings, setDailyEarnings] = useState([]);
  const [summary, setSummary] = useState({});
  const [timeFilter, setTimeFilter] = useState('this_month');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchEarnings();
  }, [timeFilter]);

  const fetchEarnings = async () => {
    try {
      setLoading(true);
      const res = await earningsApi.getEarnings({
        timeFilter,
        startDate: timeFilter === 'custom' ? startDate : undefined,
        endDate: timeFilter === 'custom' ? endDate : undefined,
      });

      if (res.data.success) {
        setDailyEarnings(res.data.dailyEarnings);
        setSummary(res.data.summary);
      }
    } catch (err) {
      console.error('Fetch Earnings Error:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleCustomApply = (e) => {
    e.preventDefault();
    if (startDate && endDate) {
      fetchEarnings();
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#424D32] font-serif-accent tracking-tight">
            Daily Earnings & Revenue
          </h1>
          <p className="text-xs text-[#77786D] mt-0.5">
            Permanent date-wise financial records, collected revenue, and order accounting.
          </p>
        </div>

        {/* CSV Export */}
        <a
          href={earningsApi.exportCsvUrl({
            startDate: timeFilter === 'custom' ? startDate : undefined,
            endDate: timeFilter === 'custom' ? endDate : undefined,
          })}
          download
          className="px-3.5 py-2 bg-white border border-[#E5E1D6] hover:bg-[#F8F6F0] text-xs font-semibold text-[#424D32] rounded-xl flex items-center gap-1.5 transition-colors shadow-2xs self-start sm:self-auto"
        >
          <FileSpreadsheet className="w-4 h-4 text-[#65734A]" />
          <span>Export Earnings CSV</span>
        </a>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-2xl border border-[#E5E1D6] shadow-2xs">
          <span className="text-xs uppercase font-bold text-[#77786D] tracking-wider block">
            Total Collected Revenue
          </span>
          <div className="text-3xl font-black text-[#424D32] mt-1">
            ₹{parseFloat(summary.total_collected_revenue || 0).toFixed(2)}
          </div>
          <span className="text-[11px] text-green-700 flex items-center gap-1 mt-1 font-semibold">
            <TrendingUp className="w-3.5 h-3.5" />
            <span>Actual cash/UPI received</span>
          </span>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-[#E5E1D6] shadow-2xs">
          <span className="text-xs uppercase font-bold text-[#77786D] tracking-wider block">
            Completed Orders
          </span>
          <div className="text-3xl font-black text-green-700 mt-1">
            {summary.total_completed_orders || 0}
          </div>
          <span className="text-[11px] text-[#77786D] mt-1 block">
            Successfully printed & completed
          </span>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-[#E5E1D6] shadow-2xs">
          <span className="text-xs uppercase font-bold text-[#77786D] tracking-wider block">
            Total Pages Printed
          </span>
          <div className="text-3xl font-black text-[#65734A] mt-1">
            {summary.total_pages_printed || 0}
          </div>
          <span className="text-[11px] text-[#77786D] mt-1 block">
            Across {summary.total_completed_orders || 0} completed orders
          </span>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-[#E5E1D6] shadow-2xs">
          <span className="text-xs uppercase font-bold text-[#77786D] tracking-wider block">
            Total Orders Received
          </span>
          <div className="text-3xl font-black text-[#424D32] mt-1">
            {summary.total_orders || 0}
          </div>
          <span className="text-[11px] text-[#77786D] mt-1 block">
            Total customer requests in period
          </span>
        </div>
      </div>

      {/* Time Filters */}
      <div className="bg-white p-4 rounded-2xl border border-[#E5E1D6] shadow-2xs flex flex-col md:flex-row gap-3 items-center justify-between">
        <div className="flex flex-wrap gap-1.5 w-full md:w-auto">
          {[
            { id: 'today', label: 'Today' },
            { id: 'this_week', label: 'This Week' },
            { id: 'this_month', label: 'This Month' },
            { id: 'last_month', label: 'Last Month' },
            { id: 'last_3_months', label: 'Last 3 Months' },
            { id: 'last_year', label: 'Last Year' },
            { id: 'custom', label: 'Custom Range' },
          ].map((f) => (
            <button
              key={f.id}
              onClick={() => setTimeFilter(f.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                timeFilter === f.id
                  ? 'bg-[#424D32] text-white shadow-xs'
                  : 'bg-[#F8F6F0] text-[#77786D] hover:text-[#424D32] hover:bg-[#E7EBD9]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {timeFilter === 'custom' && (
          <form onSubmit={handleCustomApply} className="flex items-center gap-2 text-xs w-full md:w-auto">
            <input
              type="date"
              required
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="p-1.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs"
            />
            <span className="text-[#77786D]">to</span>
            <input
              type="date"
              required
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="p-1.5 bg-[#F8F6F0] border border-[#E5E1D6] rounded-xl text-xs"
            />
            <button
              type="submit"
              className="px-3 py-1.5 bg-[#65734A] text-white rounded-xl font-bold"
            >
              Apply
            </button>
          </form>
        )}
      </div>

      {/* Date-wise Table */}
      <div className="bg-white rounded-2xl border border-[#E5E1D6] overflow-hidden shadow-2xs">
        <div className="p-4 border-b border-[#E5E1D6]">
          <h2 className="font-bold text-sm text-[#424D32]">Date-Wise Accounting Breakdown</h2>
          <span className="text-xs text-[#77786D]">
            Daily financial records remain permanently preserved even if operational order files are purged.
          </span>
        </div>

        {loading ? (
          <div className="text-center py-12 text-xs text-[#77786D]">Loading earnings...</div>
        ) : dailyEarnings.length === 0 ? (
          <div className="p-12 text-center text-xs text-[#77786D]">
            No financial records found for this period.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#F8F6F0] text-[#77786D] border-b border-[#E5E1D6] uppercase font-bold text-[10px] tracking-wider">
                <tr>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Total Orders</th>
                  <th className="py-3 px-4">Completed</th>
                  <th className="py-3 px-4">Rejected</th>
                  <th className="py-3 px-4">Pages Printed</th>
                  <th className="py-3 px-4 text-right">Collected Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E1D6]">
                {dailyEarnings.map((row) => (
                  <tr key={row.business_date} className="hover:bg-[#F8F6F0]/60 transition-colors">
                    <td className="py-3.5 px-4 font-bold text-[#424D32]">
                      {new Date(row.business_date).toLocaleDateString('en-IN', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </td>
                    <td className="py-3.5 px-4">{row.total_orders}</td>
                    <td className="py-3.5 px-4 text-green-700 font-bold">{row.completed_orders}</td>
                    <td className="py-3.5 px-4 text-red-600">{row.rejected_orders}</td>
                    <td className="py-3.5 px-4 font-medium">{row.pages_printed} pages</td>
                    <td className="py-3.5 px-4 text-right font-bold text-[#424D32] text-sm">
                      ₹{parseFloat(row.collected_revenue || 0).toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
