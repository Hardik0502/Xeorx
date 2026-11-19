import React, { useState, useEffect } from 'react';
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  LineChart,
  Line,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import {
  TrendingUp,
  TrendingDown,
  ArrowUpRight,
  Clock,
  Printer,
  FileText,
  DollarSign,
  PieChart as PieIcon,
  BarChart3,
  Calendar,
  Layers,
  Sparkles,
  BookOpen,
} from 'lucide-react';
import { analyticsApi } from '../../services/api';

export default function AnalyticsDashboard() {
  const [analytics, setAnalytics] = useState(null);
  const [activeChartMetric, setActiveChartMetric] = useState('revenue'); // 'revenue' | 'pages'
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchAnalytics();
  }, []);

  const fetchAnalytics = async () => {
    try {
      setLoading(true);
      const res = await analyticsApi.getAnalytics({ comparison: 'today_vs_yesterday' });
      if (res.data.success) {
        setAnalytics(res.data);
      }
    } catch (err) {
      console.error('Fetch Analytics Error:', err);
    } finally {
      setLoading(false);
    }
  };

  if (loading || !analytics) {
    return (
      <div className="text-center py-20">
        <Clock className="w-8 h-8 text-[#65734A] animate-spin mx-auto mb-2" />
        <p className="text-xs text-[#77786D]">Compiling real-time business intelligence metrics...</p>
      </div>
    );
  }

  const { todayStats, yesterdayStats, growth, hourlyComparison, trendData, colourVsBw, paperSizes, finishing, printers } = analytics;

  const isRevenuePositive = growth.revenueChangePct >= 0;
  const isPagesPositive = growth.pagesChangePct >= 0;
  const isOrdersPositive = growth.ordersChangePct >= 0;

  return (
    <div className="space-y-6">
      {/* Page Title & Status */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#424D32] font-serif-accent tracking-tight">
            Executive Business Analytics
          </h1>
          <p className="text-xs text-[#77786D] mt-0.5">
            Real-time shop earnings, hourly performance comparisons, and paper volume analytics.
          </p>
        </div>

        <div className="px-3.5 py-1.5 bg-[#E7EBD9] text-[#424D32] rounded-xl text-xs font-bold flex items-center gap-2 border border-[#65734A]/30 self-start sm:self-auto">
          <span className="w-2 h-2 rounded-full bg-green-600 animate-pulse" />
          <span>Live Comparing: Today vs Yesterday</span>
        </div>
      </div>

      {/* TODAY VS YESTERDAY CORE KPI CARDS */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Today's Revenue */}
        <div className="bg-white p-5 rounded-2xl border border-[#E5E1D6] shadow-2xs">
          <span className="text-[10px] uppercase font-bold text-[#77786D] tracking-wider block">
            Today's Earnings (₹)
          </span>
          <div className="text-3xl font-black text-[#424D32] mt-1">
            ₹{todayStats.revenue.toFixed(2)}
          </div>
          <div className="flex items-center gap-1.5 mt-2 text-xs font-bold">
            {isRevenuePositive ? (
              <span className="text-green-700 flex items-center gap-0.5 bg-green-50 px-1.5 py-0.5 rounded-md">
                <TrendingUp className="w-3.5 h-3.5" />
                +{growth.revenueChangePct}%
              </span>
            ) : (
              <span className="text-red-600 flex items-center gap-0.5 bg-red-50 px-1.5 py-0.5 rounded-md">
                <TrendingDown className="w-3.5 h-3.5" />
                {growth.revenueChangePct}%
              </span>
            )}
            <span className="text-[#77786D] text-[11px] font-normal">
              vs Yesterday (₹{yesterdayStats.revenue.toFixed(2)})
            </span>
          </div>
        </div>

        {/* Card 2: Today's Pages */}
        <div className="bg-white p-5 rounded-2xl border border-[#E5E1D6] shadow-2xs">
          <span className="text-[10px] uppercase font-bold text-[#77786D] tracking-wider block">
            Today's Pages Printed
          </span>
          <div className="text-3xl font-black text-[#65734A] mt-1">
            {todayStats.pages}
          </div>
          <div className="flex items-center gap-1.5 mt-2 text-xs font-bold">
            {isPagesPositive ? (
              <span className="text-green-700 flex items-center gap-0.5 bg-green-50 px-1.5 py-0.5 rounded-md">
                <TrendingUp className="w-3.5 h-3.5" />
                +{growth.pagesChangePct}%
              </span>
            ) : (
              <span className="text-red-600 flex items-center gap-0.5 bg-red-50 px-1.5 py-0.5 rounded-md">
                <TrendingDown className="w-3.5 h-3.5" />
                {growth.pagesChangePct}%
              </span>
            )}
            <span className="text-[#77786D] text-[11px] font-normal">
              vs Yesterday ({yesterdayStats.pages} pages)
            </span>
          </div>
        </div>

        {/* Card 3: Completed Orders */}
        <div className="bg-white p-5 rounded-2xl border border-[#E5E1D6] shadow-2xs">
          <span className="text-[10px] uppercase font-bold text-[#77786D] tracking-wider block">
            Completed Orders Today
          </span>
          <div className="text-3xl font-black text-[#424D32] mt-1">
            {todayStats.completedOrders}
          </div>
          <div className="flex items-center gap-1.5 mt-2 text-xs font-bold">
            {isOrdersPositive ? (
              <span className="text-green-700 flex items-center gap-0.5 bg-green-50 px-1.5 py-0.5 rounded-md">
                <TrendingUp className="w-3.5 h-3.5" />
                +{growth.ordersChangePct}%
              </span>
            ) : (
              <span className="text-red-600 flex items-center gap-0.5 bg-red-50 px-1.5 py-0.5 rounded-md">
                <TrendingDown className="w-3.5 h-3.5" />
                {growth.ordersChangePct}%
              </span>
            )}
            <span className="text-[#77786D] text-[11px] font-normal">
              vs Yesterday ({yesterdayStats.completedOrders} orders)
            </span>
          </div>
        </div>

        {/* Card 4: Average Order Value */}
        <div className="bg-white p-5 rounded-2xl border border-[#E5E1D6] shadow-2xs">
          <span className="text-[10px] uppercase font-bold text-[#77786D] tracking-wider block">
            Average Order Ticket
          </span>
          <div className="text-3xl font-black text-[#424D32] mt-1">
            ₹{todayStats.avgOrderValue.toFixed(2)}
          </div>
          <span className="text-[11px] text-[#77786D] mt-2 block">
            Yesterday avg: ₹{yesterdayStats.avgOrderValue.toFixed(2)}
          </span>
        </div>
      </div>

      {/* TODAY VS YESTERDAY HOURLY COMPARISON GRAPH */}
      <div className="bg-white p-5 sm:p-6 rounded-2xl border border-[#E5E1D6] shadow-2xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#E5E1D6] pb-3">
          <div>
            <h2 className="font-bold text-sm text-[#424D32] font-serif-accent flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-[#65734A]" />
              <span>Today vs Yesterday Hourly Comparison</span>
            </h2>
            <p className="text-xs text-[#77786D] mt-0.5">
              Side-by-side hourly breakdown from shop opening (8:00 AM) to closing (9:00 PM).
            </p>
          </div>

          {/* Metric Selector Toggle */}
          <div className="flex items-center gap-1 bg-[#F8F6F0] p-1 rounded-xl border border-[#E5E1D6]">
            <button
              onClick={() => setActiveChartMetric('revenue')}
              className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${
                activeChartMetric === 'revenue'
                  ? 'bg-[#65734A] text-white shadow-2xs'
                  : 'text-[#77786D] hover:text-[#424D32]'
              }`}
            >
              Earnings (₹)
            </button>
            <button
              onClick={() => setActiveChartMetric('pages')}
              className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${
                activeChartMetric === 'pages'
                  ? 'bg-[#65734A] text-white shadow-2xs'
                  : 'text-[#77786D] hover:text-[#424D32]'
              }`}
            >
              Pages Printed
            </button>
          </div>
        </div>

        {/* The Recharts Area / Line Comparison Chart */}
        <div className="h-72 sm:h-80 w-full pt-2">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={hourlyComparison} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="todayGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#65734A" stopOpacity={0.4} />
                  <stop offset="95%" stopColor="#65734A" stopOpacity={0.0} />
                </linearGradient>
                <linearGradient id="yesterdayGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#94A3B8" stopOpacity={0.25} />
                  <stop offset="95%" stopColor="#94A3B8" stopOpacity={0.0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#E5E1D6" vertical={false} />
              <XAxis dataKey="hour" tick={{ fontSize: 11, fill: '#77786D' }} tickLine={false} axisLine={{ stroke: '#E5E1D6' }} />
              <YAxis tick={{ fontSize: 11, fill: '#77786D' }} tickLine={false} axisLine={false} />
              <Tooltip
                content={({ active, payload, label }) => {
                  if (active && payload && payload.length) {
                    const todayVal = activeChartMetric === 'revenue'
                      ? `₹${Number(payload.find(p => p.dataKey === 'todayRevenue')?.value || 0).toFixed(2)}`
                      : `${payload.find(p => p.dataKey === 'todayPages')?.value || 0} pages`;
                    const yestVal = activeChartMetric === 'revenue'
                      ? `₹${Number(payload.find(p => p.dataKey === 'yesterdayRevenue')?.value || 0).toFixed(2)}`
                      : `${payload.find(p => p.dataKey === 'yesterdayPages')?.value || 0} pages`;

                    return (
                      <div className="bg-white p-3 rounded-xl border border-[#E5E1D6] shadow-xl text-xs space-y-1 font-sans">
                        <span className="font-bold text-[#424D32] block border-b border-[#E5E1D6] pb-1">
                          {label}
                        </span>
                        <div className="flex items-center justify-between gap-4 text-[#65734A] font-bold">
                          <span>Today:</span>
                          <span>{todayVal}</span>
                        </div>
                        <div className="flex items-center justify-between gap-4 text-[#94A3B8] font-bold">
                          <span>Yesterday:</span>
                          <span>{yestVal}</span>
                        </div>
                      </div>
                    );
                  }
                  return null;
                }}
              />
              <Legend
                verticalAlign="top"
                height={36}
                formatter={(val) => <span className="text-xs font-bold text-[#424D32] mr-3">{val}</span>}
              />
              {activeChartMetric === 'revenue' ? (
                <>
                  <Area
                    type="monotone"
                    name="Today's Earnings (₹)"
                    dataKey="todayRevenue"
                    stroke="#65734A"
                    strokeWidth={2.5}
                    fillOpacity={1}
                    fill="url(#todayGrad)"
                  />
                  <Area
                    type="monotone"
                    name="Yesterday's Earnings (₹)"
                    dataKey="yesterdayRevenue"
                    stroke="#94A3B8"
                    strokeWidth={2}
                    strokeDasharray="4 4"
                    fillOpacity={1}
                    fill="url(#yesterdayGrad)"
                  />
                </>
              ) : (
                <>
                  <Area
                    type="monotone"
                    name="Today's Pages"
                    dataKey="todayPages"
                    stroke="#059669"
                    strokeWidth={2.5}
                    fillOpacity={1}
                    fill="url(#todayGrad)"
                  />
                  <Area
                    type="monotone"
                    name="Yesterday's Pages"
                    dataKey="yesterdayPages"
                    stroke="#94A3B8"
                    strokeWidth={2}
                    strokeDasharray="4 4"
                    fillOpacity={1}
                    fill="url(#yesterdayGrad)"
                  />
                </>
              )}
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* 2-COLUMN SECTION: 14-DAY VOLUME TREND & VOLUME BREAKDOWN */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* 14-Day Trajectory */}
        <div className="lg:col-span-2 bg-white p-5 sm:p-6 rounded-2xl border border-[#E5E1D6] shadow-2xs space-y-3">
          <div className="flex items-center justify-between mb-2">
            <div>
              <h3 className="font-bold text-sm text-[#424D32]">Daily Revenue Trend (Last 14 Days)</h3>
              <p className="text-xs text-[#77786D]">Historical financial trajectory over the past two weeks.</p>
            </div>
            <TrendingUp className="w-5 h-5 text-[#65734A]" />
          </div>

          <div className="h-60 w-full pt-1">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={trendData} margin={{ top: 5, right: 10, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E5E1D6" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#77786D' }} tickLine={false} axisLine={{ stroke: '#E5E1D6' }} />
                <YAxis tick={{ fontSize: 10, fill: '#77786D' }} tickLine={false} axisLine={false} />
                <Tooltip
                  formatter={(val) => [`₹${parseFloat(val).toFixed(2)}`, 'Revenue']}
                  contentStyle={{ backgroundColor: '#fff', borderColor: '#E5E1D6', borderRadius: 12, fontSize: 12 }}
                />
                <Bar dataKey="revenue" name="Revenue (₹)" fill="#65734A" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Paper Sizes & B&W Ratio Breakdown */}
        <div className="bg-white p-5 sm:p-6 rounded-2xl border border-[#E5E1D6] shadow-2xs space-y-4">
          <div className="border-b border-[#E5E1D6] pb-3">
            <h3 className="font-bold text-sm text-[#424D32]">Paper Sizes & Color Ratio</h3>
            <p className="text-xs text-[#77786D]">Distribution of document specifications.</p>
          </div>

          {/* Color vs B&W Ratio */}
          <div className="space-y-1.5">
            <span className="text-[10px] uppercase font-bold text-[#77786D] tracking-wider block">
              Color vs Black & White
            </span>
            <div className="grid grid-cols-2 gap-2 text-center text-xs">
              <div className="p-3 bg-[#F8F6F0] rounded-xl border border-[#E5E1D6]">
                <span className="text-[10px] text-[#77786D] block">Black & White</span>
                <span className="text-xl font-black text-[#424D32]">
                  {colourVsBw.find(c => c.name.includes('Black'))?.value || 0}
                </span>
              </div>
              <div className="p-3 bg-amber-50/60 rounded-xl border border-amber-200">
                <span className="text-[10px] text-amber-800 block">Color Prints</span>
                <span className="text-xl font-black text-amber-900">
                  {colourVsBw.find(c => c.name.includes('Colour'))?.value || 0}
                </span>
              </div>
            </div>
          </div>

          {/* Paper Sizes List */}
          <div className="space-y-2 pt-2 border-t border-[#E5E1D6]">
            <span className="text-[10px] uppercase font-bold text-[#77786D] tracking-wider block">
              Paper Formats Used
            </span>
            <div className="space-y-1.5 text-xs">
              {paperSizes.map((ps) => (
                <div key={ps.size} className="flex items-center justify-between p-2 bg-[#F8F6F0] rounded-lg">
                  <span className="font-bold text-[#424D32]">{ps.size} Paper</span>
                  <span className="font-mono text-[#77786D] font-bold">{ps.count} files</span>
                </div>
              ))}
            </div>
          </div>

          {/* Finishing Services */}
          {finishing && finishing.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-[#E5E1D6]">
              <span className="text-[10px] uppercase font-bold text-[#77786D] tracking-wider block">
                Binding & Finishing Orders
              </span>
              <div className="space-y-1 text-xs">
                {finishing.map((f) => (
                  <div key={f.name} className="flex items-center justify-between text-[#77786D]">
                    <span>{f.name}</span>
                    <span className="font-bold text-[#424D32]">{f.count} jobs</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
