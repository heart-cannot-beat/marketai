import { platformUnits } from '@/lib/ideas/platform-units';

describe('platformUnits', () => {
  it('turns a dollar amount into the platform unit without float error', () => {
    expect(platformUnits('mage', '0.009')).toEqual({ unit: 'gems', amount: 9 });
    expect(platformUnits('mage', '0.018')).toEqual({
      unit: 'gems',
      amount: 18,
    });
    expect(platformUnits('mage', '1')).toEqual({ unit: 'gems', amount: 1000 });
  });

  it('rounds up so the count is never below the ceiling', () => {
    expect(platformUnits('mage', '0.0645')).toEqual({
      unit: 'gems',
      amount: 65,
    });
    expect(platformUnits('mage', '0.0090001')).toEqual({
      unit: 'gems',
      amount: 10,
    });
  });

  it('knows nothing of other suppliers or unreadable amounts', () => {
    expect(platformUnits('openai', '0.2')).toBeNull();
    // Krea bills in US dollars: no unit beside the ceiling.
    expect(platformUnits('krea', '0.2')).toBeNull();
    expect(platformUnits('mage', '')).toBeNull();
    expect(platformUnits('mage', 'abc')).toBeNull();
    expect(platformUnits('mage', '-0.1')).toBeNull();
    expect(platformUnits('mage', '1e-3')).toBeNull();
  });
});
