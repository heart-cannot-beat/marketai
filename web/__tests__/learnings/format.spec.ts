import {
  betterIsRight,
  formatLift,
  liftInterval,
  sharedDomain,
} from '@/lib/learnings/format';
import { position } from '@/components/learnings/LiftStrip';

describe('learnings formatting', () => {
  it('formats lifts like the server sentences', () => {
    expect(formatLift('0.38')).toBe('+38%');
    expect(formatLift('-0.123')).toBe('-12%');
    expect(formatLift('0.004')).toBe('+0.4%');
    expect(formatLift('0')).toBe('0%');
    expect(formatLift(null)).toBe('—');
  });

  it('flips CPA so that right always means better', () => {
    const cpa = { point: -0.25, low: -0.4, high: -0.1 };
    expect(betterIsRight(cpa, 'cpa')).toEqual({
      point: 0.25,
      low: 0.1,
      high: 0.4,
    });
    expect(betterIsRight(cpa, 'ctr')).toBe(cpa);
    expect(
      betterIsRight({ point: 0.2, low: -0.1, high: null }, 'cpa').low
    ).toBe(-10);
  });

  it('shares one readable, symmetric domain per factor', () => {
    expect(sharedDomain([])).toBe(0.2);
    expect(sharedDomain([{ point: 0.3, low: 0.1, high: 0.45 }])).toBe(0.5);
    expect(sharedDomain([{ point: 0.8, low: 0.6, high: 1.2 }])).toBe(1.5);
    expect(sharedDomain([{ point: 3, low: 2, high: null }])).toBe(2);
    expect(position(0, 0.5)).toBe(50);
    expect(position(5, 0.5)).toBe(100);
  });

  it('reads an interval only when the server gave one', () => {
    const base = { lift: null, lift_low: null, lift_high: null } as any;
    expect(liftInterval(base)).toBeNull();
    expect(
      liftInterval({ ...base, lift: '0.1', lift_low: '0.05', lift_high: null })
    ).toEqual({
      point: 0.1,
      low: 0.05,
      high: null,
    });
  });
});
