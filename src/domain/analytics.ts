import type { MetricClassification } from './types.js';

export interface CostModelAssumptions {
  labourCostPerHourUsd: number;
  monthlyInvestigations: number;
  baselineDurationMinutes: number;
  proposedDurationMinutes: number;
  monthlyOperatingExpenseUsd: number;
}

export interface CostModelOutput {
  valid: boolean;
  validationError?: string;
  baselineMonthlyHours: number;
  proposedMonthlyHours: number;
  hoursSavedPerMonth: number;
  grossMonthlyLabourValueUsd: number;
  netMonthlyImpactUsd: number;
  annualizedGrossLabourValueUsd: number;
  annualizedNetImpactUsd: number;
  formulas: Array<{ label: string; expression: string; value: string }>;
}

export interface ClassifiedMetric {
  id: string;
  label: string;
  value: string;
  unit: string;
  classification: MetricClassification;
  basisNote: string;
}

/**
 * Transparent labour-time cost model.
 * Separates gross potential labour-time value from net monthly impact after operating expense.
 * Never fabricates ROI or claims statistically proven savings without controlled field trials.
 */
export function calculateTransparentCostModel(
  assumptions: CostModelAssumptions,
): CostModelOutput {
  const vals = [
    assumptions.labourCostPerHourUsd,
    assumptions.monthlyInvestigations,
    assumptions.baselineDurationMinutes,
    assumptions.proposedDurationMinutes,
    assumptions.monthlyOperatingExpenseUsd,
  ];
  if (vals.some((v) => !Number.isFinite(v) || v < 0)) {
    return {
      valid: false,
      validationError: 'All cost model assumptions must be non-negative finite numbers.',
      baselineMonthlyHours: 0,
      proposedMonthlyHours: 0,
      hoursSavedPerMonth: 0,
      grossMonthlyLabourValueUsd: 0,
      netMonthlyImpactUsd: 0,
      annualizedGrossLabourValueUsd: 0,
      annualizedNetImpactUsd: 0,
      formulas: [],
    };
  }

  const baselineMonthlyHours = Number(
    ((assumptions.monthlyInvestigations * assumptions.baselineDurationMinutes) / 60).toFixed(2),
  );
  const proposedMonthlyHours = Number(
    ((assumptions.monthlyInvestigations * assumptions.proposedDurationMinutes) / 60).toFixed(2),
  );
  const hoursSavedPerMonth = Number((baselineMonthlyHours - proposedMonthlyHours).toFixed(2));
  const grossMonthlyLabourValueUsd = Number(
    (hoursSavedPerMonth * assumptions.labourCostPerHourUsd).toFixed(2),
  );
  const netMonthlyImpactUsd = Number(
    (grossMonthlyLabourValueUsd - assumptions.monthlyOperatingExpenseUsd).toFixed(2),
  );
  const annualizedGrossLabourValueUsd = Number((grossMonthlyLabourValueUsd * 12).toFixed(2));
  const annualizedNetImpactUsd = Number((netMonthlyImpactUsd * 12).toFixed(2));

  return {
    valid: true,
    baselineMonthlyHours,
    proposedMonthlyHours,
    hoursSavedPerMonth,
    grossMonthlyLabourValueUsd,
    netMonthlyImpactUsd,
    annualizedGrossLabourValueUsd,
    annualizedNetImpactUsd,
    formulas: [
      {
        label: 'Baseline monthly investigation hours',
        expression: `${assumptions.monthlyInvestigations} × (${assumptions.baselineDurationMinutes} min / 60)`,
        value: `${baselineMonthlyHours.toFixed(2)} hrs/mo`,
      },
      {
        label: 'Proposed monthly investigation hours',
        expression: `${assumptions.monthlyInvestigations} × (${assumptions.proposedDurationMinutes} min / 60)`,
        value: `${proposedMonthlyHours.toFixed(2)} hrs/mo`,
      },
      {
        label: 'Gross potential labour-time value',
        expression: `(${baselineMonthlyHours.toFixed(2)} − ${proposedMonthlyHours.toFixed(2)}) hrs × $${assumptions.labourCostPerHourUsd.toFixed(2)}/hr`,
        value: `$${grossMonthlyLabourValueUsd.toLocaleString('en-US', { minimumFractionDigits: 2 })}/mo`,
      },
      {
        label: 'Net modelled monthly impact',
        expression: `$${grossMonthlyLabourValueUsd.toFixed(2)} gross − $${assumptions.monthlyOperatingExpenseUsd.toFixed(2)} operating expense`,
        value: `$${netMonthlyImpactUsd.toLocaleString('en-US', { minimumFractionDigits: 2 })}/mo`,
      },
    ],
  };
}
