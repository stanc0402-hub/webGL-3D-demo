import type { QualityTier } from '../quality/quality';

/**
 * HUD 预算判定：draw call、三角形、首屏资产体积。
 * 只做判定与文案，不碰 DOM，方便单测。
 */

export const BUDGET_LIMITS = {
  drawCalls: 30,
  trianglesHigh: 500_000,
  trianglesLow: 150_000,
  assetsBytes: 1024 * 1024,
} as const;

export type BudgetId = 'drawCalls' | 'triangles' | 'assets';

export interface BudgetCheck {
  id: BudgetId;
  label: string;
  actual: number;
  limit: number;
  unit: string;
  pass: boolean;
}

export function triangleBudget(tier: QualityTier): number {
  return tier === 'low' ? BUDGET_LIMITS.trianglesLow : BUDGET_LIMITS.trianglesHigh;
}

export function evaluateBudgets(input: {
  drawCalls: number;
  triangles: number;
  tier: QualityTier;
  totalBytes: number;
}): BudgetCheck[] {
  const triLimit = triangleBudget(input.tier);
  return [
    {
      id: 'drawCalls',
      label: 'draw call',
      actual: input.drawCalls,
      limit: BUDGET_LIMITS.drawCalls,
      unit: '',
      pass: input.drawCalls <= BUDGET_LIMITS.drawCalls,
    },
    {
      id: 'triangles',
      label: '三角形',
      actual: input.triangles,
      limit: triLimit,
      unit: '',
      pass: input.triangles <= triLimit,
    },
    {
      id: 'assets',
      label: '首屏资产',
      actual: input.totalBytes,
      limit: BUDGET_LIMITS.assetsBytes,
      unit: 'B',
      pass: input.totalBytes <= BUDGET_LIMITS.assetsBytes,
    },
  ];
}

export function budgetsPass(checks: readonly BudgetCheck[]): boolean {
  return checks.every((check) => check.pass);
}
