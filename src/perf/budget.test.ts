import { describe, expect, it } from 'vitest';
import { BUDGET_LIMITS, budgetsPass, evaluateBudgets, triangleBudget } from './budget';

const base = { drawCalls: 20, triangles: 100_000, totalBytes: 400_000 };

describe('预算判定', () => {
  it('draw call 上限 30，等于 30 通过、31 失败', () => {
    expect(evaluateBudgets({ ...base, tier: 'high', drawCalls: 30 }).find((c) => c.id === 'drawCalls')?.pass).toBe(true);
    expect(evaluateBudgets({ ...base, tier: 'high', drawCalls: 31 }).find((c) => c.id === 'drawCalls')?.pass).toBe(false);
  });

  it('三角形：high/mid 500k、low 150k', () => {
    expect(triangleBudget('high')).toBe(BUDGET_LIMITS.trianglesHigh);
    expect(triangleBudget('mid')).toBe(BUDGET_LIMITS.trianglesHigh);
    expect(triangleBudget('low')).toBe(BUDGET_LIMITS.trianglesLow);
    expect(
      evaluateBudgets({ ...base, tier: 'low', triangles: 150_001 }).find((c) => c.id === 'triangles')
        ?.pass,
    ).toBe(false);
    expect(
      evaluateBudgets({ ...base, tier: 'high', triangles: 499_000 }).find((c) => c.id === 'triangles')
        ?.pass,
    ).toBe(true);
  });

  it('首屏资产 ≤ 1MB', () => {
    const checks = evaluateBudgets({ ...base, tier: 'high', totalBytes: 1024 * 1024 + 1 });
    expect(checks.find((c) => c.id === 'assets')?.pass).toBe(false);
    expect(budgetsPass(checks)).toBe(false);
  });

  it('全部达标时 budgetsPass 为 true', () => {
    expect(budgetsPass(evaluateBudgets({ ...base, tier: 'high' }))).toBe(true);
  });
});
