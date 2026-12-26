'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { ArrowLeft, Database, Download, CheckCircle, AlertCircle } from 'lucide-react';
import ThemeToggle from '@/app/components/ThemeToggle';

interface HistoryStats {
  type: string;
  earliest: string | null;
  latest: string | null;
  daysCount: number;
  keysCount?: number;
  recordsCount: number;
}

export default function HistoryMigrationPage() {
  const [stats, setStats] = useState<HistoryStats[]>([]);
  const [currentSource, setCurrentSource] = useState('');
  const [loading, setLoading] = useState(true);
  const [oldSourceUrl, setOldSourceUrl] = useState('');
  const [oldApiKey, setOldApiKey] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [result, setResult] = useState<{ success: boolean; message: string } | null>(null);

  useEffect(() => {
    const loadData = async () => {
      setLoading(true);
      try {
        const response = await fetch('/api/v1/admin/ai-usage/history-migration');
        const json = await response.json();
        if (json.data) {
          setStats(json.data.stats || []);
          setCurrentSource(json.data.currentSource || '');
        }
      } catch (error) {
        console.error('加载历史数据统计失败:', error);
      } finally {
        setLoading(false);
      }
    };
    void loadData();
  }, []);

  const loadStats = async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/v1/admin/ai-usage/history-migration');
      const json = await response.json();
      if (json.data) {
        setStats(json.data.stats || []);
        setCurrentSource(json.data.currentSource || '');
      }
    } catch (error) {
      console.error('加载历史数据统计失败:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleSync = async (dryRun: boolean) => {
    if (!oldApiKey.trim()) {
      alert('请输入旧数据源的 API Key');
      return;
    }

    setSyncing(true);
    setResult(null);

    try {
      const response = await fetch('/api/v1/admin/ai-usage/history-migration', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          oldSourceUrl: oldSourceUrl.trim(),
          oldApiKey: oldApiKey.trim(),
          dryRun,
        }),
      });

      const json = await response.json();

      if (response.ok) {
        setResult({ success: true, message: json.data?.message || '同步成功' });
        if (!dryRun) {
          // 同步成功后刷新统计
          setTimeout(() => void loadStats(), 2000);
        }
      } else {
        setResult({ success: false, message: json.message || '同步失败' });
      }
    } catch (error) {
      setResult({ success: false, message: error instanceof Error ? error.message : '同步失败' });
    } finally {
      setSyncing(false);
    }
  };

  const calculateDaysCovered = (earliest: string | null, latest: string | null): number => {
    if (!earliest || !latest) return 0;
    const start = new Date(earliest);
    const end = new Date(latest);
    return Math.floor((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1;
  };

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <div className="max-w-6xl mx-auto p-6">
        {/* Header */}
        <div className="mb-6">
          <div className="flex items-center justify-between gap-4 mb-4">
            <Link
              href="/ai-usage"
              className="inline-flex items-center text-blue-600 dark:text-blue-400 hover:underline"
            >
              <ArrowLeft className="w-4 h-4 mr-1" />
              返回 AI 用量监控
            </Link>
            <ThemeToggle variant="segmented" />
          </div>
          <h1 className="text-3xl font-bold text-gray-900 dark:text-white flex items-center gap-3">
            <Database className="w-8 h-8" />
            历史数据迁移
          </h1>
          <p className="mt-2 text-gray-600 dark:text-gray-400">
            从旧 sub2api 数据源同步历史数据到本地数据库
          </p>
        </div>

        {/* 当前数据源 */}
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6 mb-6">
          <h2 className="text-lg font-semibold mb-2 text-gray-900 dark:text-white">当前数据源</h2>
          <p className="text-gray-700 dark:text-gray-300 font-mono text-sm">{currentSource || '加载中...'}</p>
        </div>

        {/* 历史数据统计 */}
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6 mb-6">
          <h2 className="text-lg font-semibold mb-4 text-gray-900 dark:text-white">本地历史数据覆盖情况</h2>

          {loading ? (
            <p className="text-gray-500 dark:text-gray-400">加载中...</p>
          ) : stats.length === 0 ? (
            <p className="text-gray-500 dark:text-gray-400">暂无历史数据</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b dark:border-gray-700">
                    <th className="text-left py-2 px-3 text-gray-700 dark:text-gray-300">数据类型</th>
                    <th className="text-left py-2 px-3 text-gray-700 dark:text-gray-300">最早日期</th>
                    <th className="text-left py-2 px-3 text-gray-700 dark:text-gray-300">最新日期</th>
                    <th className="text-right py-2 px-3 text-gray-700 dark:text-gray-300">天数</th>
                    <th className="text-right py-2 px-3 text-gray-700 dark:text-gray-300">记录数</th>
                    <th className="text-right py-2 px-3 text-gray-700 dark:text-gray-300">覆盖范围</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.map((stat, index) => {
                    const daysCovered = calculateDaysCovered(stat.earliest, stat.latest);
                    const coverage = stat.daysCount > 0 && daysCovered > 0
                      ? ((stat.daysCount / daysCovered) * 100).toFixed(1)
                      : '0';

                    return (
                      <tr key={index} className="border-b dark:border-gray-700">
                        <td className="py-2 px-3 text-gray-900 dark:text-gray-100">{stat.type}</td>
                        <td className="py-2 px-3 text-gray-600 dark:text-gray-400 font-mono text-xs">
                          {stat.earliest || '-'}
                        </td>
                        <td className="py-2 px-3 text-gray-600 dark:text-gray-400 font-mono text-xs">
                          {stat.latest || '-'}
                        </td>
                        <td className="py-2 px-3 text-right text-gray-900 dark:text-gray-100">
                          {stat.daysCount > 0 ? `${stat.daysCount} 天` : '-'}
                        </td>
                        <td className="py-2 px-3 text-right text-gray-900 dark:text-gray-100">
                          {stat.recordsCount.toLocaleString()}
                        </td>
                        <td className="py-2 px-3 text-right">
                          <span className={`inline-flex items-center px-2 py-1 rounded text-xs font-medium ${
                            parseFloat(coverage) >= 90
                              ? 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200'
                              : parseFloat(coverage) >= 50
                              ? 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200'
                              : 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200'
                          }`}>
                            {coverage}%
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* 同步配置 */}
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6 mb-6">
          <h2 className="text-lg font-semibold mb-4 text-gray-900 dark:text-white">从旧数据源同步</h2>

          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                旧数据源 URL
              </label>
              <input
                type="text"
                value={oldSourceUrl}
                onChange={(e) => setOldSourceUrl(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                placeholder="https://code-api.example.com/api/v1"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                旧数据源 API Key
              </label>
              <input
                type="password"
                value={oldApiKey}
                onChange={(e) => setOldApiKey(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                placeholder="admin-xxx"
              />
            </div>

            <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-md p-4">
              <p className="text-sm text-blue-800 dark:text-blue-200">
                <strong>同步策略：</strong>
                从旧数据源拉取历史数据，与本地数据合并。对于相同的 (keyId, day) 记录，保留 updatedAt 更新的那条。
              </p>
            </div>

            <div className="flex gap-3">
              <button
                onClick={() => handleSync(true)}
                disabled={syncing || !oldApiKey.trim()}
                className="px-4 py-2 bg-gray-600 text-white rounded-md hover:bg-gray-700 disabled:bg-gray-300 disabled:cursor-not-allowed flex items-center gap-2"
              >
                <CheckCircle className="w-4 h-4" />
                预检查（不写入）
              </button>

              <button
                onClick={() => handleSync(false)}
                disabled={syncing || !oldApiKey.trim()}
                className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:bg-blue-300 disabled:cursor-not-allowed flex items-center gap-2"
              >
                <Download className="w-4 h-4" />
                {syncing ? '同步中...' : '开始同步'}
              </button>
            </div>
          </div>
        </div>

        {/* 同步结果 */}
        {result && (
          <div className={`rounded-lg shadow p-6 ${
            result.success
              ? 'bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800'
              : 'bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800'
          }`}>
            <div className="flex items-start gap-3">
              {result.success ? (
                <CheckCircle className="w-5 h-5 text-green-600 dark:text-green-400 flex-shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 flex-shrink-0 mt-0.5" />
              )}
              <div>
                <h3 className={`font-semibold ${
                  result.success
                    ? 'text-green-800 dark:text-green-200'
                    : 'text-red-800 dark:text-red-200'
                }`}>
                  {result.success ? '同步成功' : '同步失败'}
                </h3>
                <p className={`mt-1 text-sm ${
                  result.success
                    ? 'text-green-700 dark:text-green-300'
                    : 'text-red-700 dark:text-red-300'
                }`}>
                  {result.message}
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
