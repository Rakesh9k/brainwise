import React, { useEffect, useState } from 'react';
import { Activity, Database, Download, FileCheck2, GitBranch, Shield } from 'lucide-react';
import { apiClient } from '../../services/apiClient';

interface IntelligenceFoundationPanelProps {
  workspaceId: string;
  isDemoMode?: boolean;
}

export const IntelligenceFoundationPanel: React.FC<IntelligenceFoundationPanelProps> = ({
  workspaceId,
  isDemoMode = false,
}) => {
  const [subView, setSubView] = useState<'health' | 'evidence' | 'timeline' | 'privacy'>('health');
  const [facts, setFacts] = useState<{ current: any[]; historical: any[] }>({
    current: [],
    historical: [],
  });
  const [edges, setEdges] = useState<any[]>([]);
  const [evidence, setEvidence] = useState<any[]>([]);
  const [proactiveAlerts, setProactiveAlerts] = useState<any[]>([]);
  const [consents, setConsents] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!workspaceId || isDemoMode || !apiClient.getAuthTokenSync()) return;
    let active = true;
    setLoading(true);
    Promise.all([
      apiClient
        .getBusinessBrainFacts(workspaceId, true)
        .catch(() => ({ current: [], historical: [] })),
      apiClient.getKnowledgeGraphEdges(workspaceId).catch(() => []),
      apiClient.getEvidenceFindings(workspaceId).catch(() => []),
      apiClient.getProactiveInsights(workspaceId).catch(() => []),
      apiClient.getPrivacyConsents(workspaceId).catch(() => []),
    ])
      .then(([factsRes, edgesRes, evRes, alertsRes, consRes]) => {
        if (!active) return;
        setFacts(factsRes);
        setEdges(Array.isArray(edgesRes) ? edgesRes : []);
        setEvidence(Array.isArray(evRes) ? evRes : []);
        setProactiveAlerts(Array.isArray(alertsRes) ? alertsRes : []);
        setConsents(Array.isArray(consRes) ? consRes : []);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [workspaceId, isDemoMode]);

  const verifiedCount = facts.current.filter(
    (f) => f.status === 'VERIFIED' || f.status === 'CONFIRMED'
  ).length;
  const proposedCount = facts.current.filter(
    (f) => f.status === 'PROPOSED' || f.status === 'ESTIMATED'
  ).length;
  const expiredEvidenceCount = evidence.filter((e) => e.revalidationStatus === 'EXPIRED').length;
  const crossCustomerOptIn = consents.some(
    (c) => c.purpose === 'CROSS_CUSTOMER_ANONYMIZED_BENCHMARKING' && c.granted === true
  );

  const handleToggleBenchmarkConsent = async () => {
    if (isDemoMode) return;
    const updated = await apiClient
      .updatePrivacyConsent(workspaceId, {
        purpose: 'CROSS_CUSTOMER_ANONYMIZED_BENCHMARKING',
        granted: !crossCustomerOptIn,
      })
      .catch(() => null);
    if (updated) {
      setConsents((prev) => [
        ...prev.filter((c) => c.purpose !== 'CROSS_CUSTOMER_ANONYMIZED_BENCHMARKING'),
        updated,
      ]);
    }
  };

  const handleExportJson = async () => {
    if (isDemoMode) return;
    const payload = await apiClient.exportWorkspacePrivacyData(workspaceId).catch(() => null);
    if (!payload) return;
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `brainwise-workspace-${workspaceId}-export.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="rounded-[14px] border border-[#E6E6E2] bg-[#FFFFFF] p-5 sm:p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#EFEFEB] pb-4">
        <div>
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#FF7417] font-semibold">
            Intelligence Foundation 1.0
          </span>
          <h3 className="font-heading text-base font-bold text-[#171717] mt-0.5">
            Business Brain Health, Evidence & Timeline
          </h3>
        </div>
        <div className="flex flex-wrap gap-1.5 bg-[#F7F7F5] p-1 rounded-[10px] border border-[#E6E6E2]">
          {(
            [
              { id: 'health', label: 'Brain Health' },
              { id: 'evidence', label: 'Evidence Explorer' },
              { id: 'timeline', label: 'Timeline & Signals' },
              { id: 'privacy', label: 'Data & Privacy' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubView(tab.id)}
              className={`px-3 py-1.5 rounded-[8px] text-xs font-medium transition-colors ${
                subView === tab.id
                  ? 'bg-[#171717] text-[#FFFFFF]'
                  : 'text-[#5C5C58] hover:text-[#171717]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="text-xs text-[#686864] py-4">
          Loading workspace intelligence telemetry...
        </div>
      ) : (
        <>
          {subView === 'health' && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-[10px] bg-[#F7F7F5] border border-[#E6E6E2] p-3.5">
                <div className="flex items-center gap-1.5 text-[11px] text-[#686864] font-medium">
                  <FileCheck2 className="w-3.5 h-3.5 text-[#FF7417]" />
                  Verified Facts
                </div>
                <div className="text-xl font-bold text-[#171717] mt-1">{verifiedCount}</div>
                <div className="text-[11px] text-[#686864]">{proposedCount} awaiting review</div>
              </div>
              <div className="rounded-[10px] bg-[#F7F7F5] border border-[#E6E6E2] p-3.5">
                <div className="flex items-center gap-1.5 text-[11px] text-[#686864] font-medium">
                  <GitBranch className="w-3.5 h-3.5 text-[#FF7417]" />
                  Context Graph Edges
                </div>
                <div className="text-xl font-bold text-[#171717] mt-1">{edges.length}</div>
                <div className="text-[11px] text-[#686864]">Auto-synced entities</div>
              </div>
              <div className="rounded-[10px] bg-[#F7F7F5] border border-[#E6E6E2] p-3.5">
                <div className="flex items-center gap-1.5 text-[11px] text-[#686864] font-medium">
                  <Database className="w-3.5 h-3.5 text-[#FF7417]" />
                  Evidence Records
                </div>
                <div className="text-xl font-bold text-[#171717] mt-1">{evidence.length}</div>
                <div className="text-[11px] text-[#686864]">{expiredEvidenceCount} expired</div>
              </div>
              <div className="rounded-[10px] bg-[#F7F7F5] border border-[#E6E6E2] p-3.5">
                <div className="flex items-center gap-1.5 text-[11px] text-[#686864] font-medium">
                  <Activity className="w-3.5 h-3.5 text-[#FF7417]" />
                  Proactive Signals
                </div>
                <div className="text-xl font-bold text-[#171717] mt-1">
                  {proactiveAlerts.length}
                </div>
                <div className="text-[11px] text-[#686864]">Active workspace alerts</div>
              </div>
            </div>
          )}

          {subView === 'evidence' && (
            <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
              {evidence.length === 0 ? (
                <p className="text-xs text-[#686864]">
                  No external evidence findings ingested yet. Run Market or Competitive Research to
                  populate the Evidence Lake.
                </p>
              ) : (
                evidence.slice(0, 12).map((ev, idx) => (
                  <div
                    key={ev.findingId || idx}
                    className="rounded-[10px] border border-[#E6E6E2] bg-[#F7F7F5] p-3 flex items-start justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-[#171717] text-[#FFFFFF]">
                          {ev.classification || 'OBSERVED'}
                        </span>
                        <span className="text-xs font-semibold text-[#171717] truncate">
                          {ev.sourceTitle || ev.topic}
                        </span>
                      </div>
                      <p className="text-xs text-[#5C5C58] line-clamp-2">
                        {ev.extractedEvidence || ev.quoteOrSummary}
                      </p>
                    </div>
                    <span className="text-[10px] font-mono text-[#FF7417] shrink-0">
                      {ev.revalidationStatus || 'FRESH'}
                    </span>
                  </div>
                ))
              )}
            </div>
          )}

          {subView === 'timeline' && (
            <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
              {facts.historical.length === 0 && proactiveAlerts.length === 0 ? (
                <p className="text-xs text-[#686864]">
                  No historical fact versions or proactive alerts recorded yet.
                </p>
              ) : (
                <>
                  {proactiveAlerts.slice(0, 5).map((alert, idx) => (
                    <div
                      key={alert.insightId || idx}
                      className="rounded-[10px] border border-[#E6E6E2] bg-[#F7F7F5] p-3 flex items-start justify-between gap-3"
                    >
                      <div>
                        <span className="text-[10px] font-mono uppercase text-[#FF7417] font-semibold">
                          {alert.triggerType || 'PROACTIVE_SIGNAL'}
                        </span>
                        <div className="text-xs font-semibold text-[#171717]">{alert.title}</div>
                        <div className="text-xs text-[#5C5C58] mt-0.5">{alert.description}</div>
                      </div>
                      <span className="text-[10px] font-mono text-[#686864] shrink-0">
                        {alert.confidenceBand || 'SIGNAL'}
                      </span>
                    </div>
                  ))}
                  {facts.historical.slice(0, 5).map((hf, idx) => (
                    <div
                      key={`${hf.factId}_${idx}`}
                      className="rounded-[10px] border border-[#E6E6E2] bg-[#FFFFFF] p-3 flex items-center justify-between gap-3"
                    >
                      <div className="text-xs text-[#171717]">
                        <span className="font-mono text-[#686864]">v{hf.version}</span>{' '}
                        <span className="font-semibold">{hf.attribute}</span> ({hf.status})
                      </div>
                      <span className="text-[10px] font-mono text-[#686864]">
                        {hf.updatedAt ? String(hf.updatedAt).slice(0, 10) : ''}
                      </span>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}

          {subView === 'privacy' && (
            <div className="space-y-3">
              <div className="rounded-[10px] border border-[#E6E6E2] bg-[#F7F7F5] p-3.5 flex items-center justify-between gap-4">
                <div className="flex items-start gap-2.5">
                  <Shield className="w-4 h-4 text-[#FF7417] mt-0.5 shrink-0" />
                  <div>
                    <div className="text-xs font-semibold text-[#171717]">
                      Anonymized Cross-Customer Benchmarking (Opt-In)
                    </div>
                    <div className="text-[11px] text-[#5C5C58]">
                      Disabled by default under DPDPA 2023. Your Business Brain and embeddings
                      remain strictly isolated.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleToggleBenchmarkConsent}
                  disabled={isDemoMode}
                  className={`px-3 py-1.5 rounded-[8px] text-xs font-semibold transition-colors ${
                    crossCustomerOptIn
                      ? 'bg-[#FF7417] text-[#FFFFFF]'
                      : 'bg-[#FFFFFF] border border-[#E6E6E2] text-[#171717]'
                  }`}
                >
                  {crossCustomerOptIn ? 'Enabled' : 'Disabled'}
                </button>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleExportJson}
                  disabled={isDemoMode}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] bg-[#171717] text-[#FFFFFF] text-xs font-medium hover:bg-[#2A2A2A] disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export Workspace Intelligence (JSON)
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
