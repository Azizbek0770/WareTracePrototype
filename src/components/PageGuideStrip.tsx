import React, { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronDown, Copy, HelpCircle, Plug } from 'lucide-react';

export interface SapFieldMapping {
  waretraceField: string;
  sapObject: string;
  direction: 'Inbound → WT' | 'Outbound → SAP' | 'Bi-Directional';
  notes: string;
}

interface PageGuideStripProps {
  pageTitle: string;
  summary: string;
  steps: Array<{ label: string; detail: string }>;
  sapEndpoint: string;
  sapMappings: SapFieldMapping[];
  sapSamplePayload: Record<string, unknown>;
  defaultExpanded?: boolean;
}

export const PageGuideStrip: React.FC<PageGuideStripProps> = ({
  pageTitle,
  summary,
  steps,
  sapEndpoint,
  sapMappings,
  sapSamplePayload,
  defaultExpanded = false,
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [copied, setCopied] = useState(false);

  const handleCopyPayload = () => {
    const text = JSON.stringify(sapSamplePayload, null, 2);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="rounded-lg border border-[#233044] bg-[#111824]/90 overflow-hidden transition-colors hover:border-[#2E3F59]">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="w-full px-4 py-2.5 flex items-center justify-between gap-3 text-left cursor-pointer"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <HelpCircle className="w-4 h-4 text-[#14B8A6] shrink-0" />
          <span className="text-xs font-medium text-slate-200 truncate">{summary}</span>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <span className="hidden md:inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#0B111A] border border-[#233044] font-mono text-[10px] text-teal-300">
            <Plug className="w-3 h-3" />
            SAP EWM · {sapEndpoint}
          </span>
          <span className="text-[11px] font-medium text-slate-400 whitespace-nowrap">
            {expanded ? 'Hide Guide' : 'Guide & SAP Map'}
          </span>
          <ChevronDown
            className={`w-4 h-4 text-slate-400 transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`}
          />
        </div>
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            key="guide-body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            className="overflow-hidden border-t border-[#233044]"
          >
            <div className="p-4 grid grid-cols-1 xl:grid-cols-12 gap-4 bg-[#0D1420]">
              {/* Quick 3-Step Operator Guide */}
              <div className="xl:col-span-5 space-y-2.5">
                <div className="text-[11px] font-mono uppercase tracking-wider text-teal-400">
                  {pageTitle} — Quick Steps
                </div>
                <div className="space-y-2">
                  {steps.map((step, i) => (
                    <div
                      key={step.label}
                      className="flex items-start gap-2.5 rounded bg-[#111824] border border-[#1E2A3C] p-2.5 text-xs"
                    >
                      <span className="w-5 h-5 rounded bg-teal-600/20 border border-teal-500/40 text-teal-300 font-mono text-[11px] font-semibold flex items-center justify-center shrink-0">
                        {i + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="font-medium text-slate-100">{step.label}</div>
                        <div className="text-slate-400 mt-0.5 leading-relaxed">{step.detail}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* SAP S/4HANA & EWM Mapping Table + Copyable Contract */}
              <div className="xl:col-span-7 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[11px] font-mono uppercase tracking-wider text-amber-300">
                    SAP Integration Contract · {sapEndpoint}
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyPayload}
                    className="px-2.5 py-1 rounded bg-[#182232] hover:bg-[#233044] border border-[#2D3E56] text-[11px] text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    {copied ? 'Copied SAP Payload' : 'Copy SAP JSON Payload'}
                  </button>
                </div>

                <div className="overflow-x-auto rounded border border-[#1E2A3C] bg-[#111824]">
                  <table className="w-full text-left text-[11px]">
                    <thead>
                      <tr className="border-b border-[#1E2A3C] text-slate-400">
                        <th className="py-1.5 px-2.5 font-medium">WARETRACE Entity</th>
                        <th className="py-1.5 px-2.5 font-medium">SAP Object / OData</th>
                        <th className="py-1.5 px-2.5 font-medium">Sync Flow</th>
                        <th className="py-1.5 px-2.5 font-medium">Integration Rule</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1E2A3C]">
                      {sapMappings.map((m) => (
                        <tr key={`${m.waretraceField}-${m.sapObject}`}>
                          <td className="py-1.5 px-2.5 font-mono text-slate-200 whitespace-nowrap">{m.waretraceField}</td>
                          <td className="py-1.5 px-2.5 font-mono text-teal-300 whitespace-nowrap">{m.sapObject}</td>
                          <td className="py-1.5 px-2.5 text-amber-300 whitespace-nowrap">{m.direction}</td>
                          <td className="py-1.5 px-2.5 text-slate-400">{m.notes}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <pre className="rounded bg-[#0B111A] border border-[#1E2A3C] p-2.5 text-[11px] font-mono text-slate-300 whitespace-pre-wrap break-words max-h-36 overflow-y-auto">
                  {JSON.stringify(sapSamplePayload, null, 2)}
                </pre>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
