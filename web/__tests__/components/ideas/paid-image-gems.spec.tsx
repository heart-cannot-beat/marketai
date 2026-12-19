/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { I18nextProvider, getI18n } from 'react-i18next';
import { PaidImageAction } from '@/components/ideas/PaidImageAction';
import type { PaidImage } from '@/hooks/ideas/usePaidImage';
import { PLATFORM_UNITS } from '@/lib/ideas/platform-units';
import en from '../../../locales/en/ideas.json';
import zh from '../../../locales/zh-CN/ideas.json';

function quoted(provider: string, amount: string): PaidImage {
  return {
    phase: {
      kind: 'quoted',
      preview: {
        provider,
        maximum_cost: { amount, currency: 'USD' },
        selection_maximum_cost: amount,
      } as never,
    },
    quote: jest.fn(),
    confirm: jest.fn(),
    cancel: jest.fn(),
  } as unknown as PaidImage;
}

const show = (paid: PaidImage) =>
  render(
    <PaidImageAction
      paid={paid}
      confirmLabel={(cost) => `Redo this one · up to ${cost}`}
    />
  );

describe('PaidImageAction platform units', () => {
  it('shows Gems beside the dollar ceiling when Mage makes the image', () => {
    show(quoted('mage', '0.0645'));
    expect(
      screen.getByRole('button', {
        name: 'Redo this one · up to $0.07 (about 65 Gems)',
      })
    ).toBeInTheDocument();
  });

  it('says "1 Gem" for one', () => {
    show(quoted('mage', '0.001'));
    expect(
      screen.getByRole('button', { name: /\(about 1 Gem\)$/ })
    ).toBeInTheDocument();
  });

  it('joins them with the full-width parentheses of the Chinese copy', () => {
    const i18n = getI18n().cloneInstance({
      lng: 'zh-CN',
      fallbackLng: false,
      forkResourceStore: true,
    });
    i18n.addResourceBundle('zh-CN', 'ideas', zh);
    void i18n.changeLanguage('zh-CN');
    render(
      <I18nextProvider i18n={i18n}>
        <PaidImageAction
          paid={quoted('mage', '0.0645')}
          confirmLabel={(cost) => `最多 ${cost}`}
        />
      </I18nextProvider>
    );
    expect(
      screen.getByRole('button', { name: '最多 US$0.07（约 65 Gem）' })
    ).toBeInTheDocument();
  });

  it('shows no Gems for OpenAI', () => {
    show(quoted('openai', '0.0645'));
    expect(
      screen.getByRole('button', { name: 'Redo this one · up to $0.07' })
    ).toBeInTheDocument();
  });
});

describe('Mage in the locale files', () => {
  it('has its supplier name and Gem wording in both languages', () => {
    expect(en['image-provider-name-mage']).toBe('Mage');
    expect(zh['image-provider-name-mage']).toBe('Mage');
    expect(zh['paid-units-gems_one']).toBe('约 {{count}} Gem');
    expect(zh['paid-units-gems_other']).toBe('约 {{count}} Gem');
    expect(en['paid-units-gems_one']).toBe('about {{count}} Gem');
    expect(en['paid-units-gems_other']).toBe('about {{count}} Gems');
    expect(zh['paid-cost-with-units']).toBe('{{cost}}（{{units}}）');
    expect(en['paid-cost-with-units']).toBe('{{cost}} ({{units}})');
  });

  it('has the copy for every unit in the platform-units table', () => {
    const units = Object.values(PLATFORM_UNITS).map((entry) => entry.unit);
    expect(units.length).toBeGreaterThan(0);
    for (const locale of [en, zh] as Array<Record<string, string>>)
      for (const unit of units)
        for (const form of ['one', 'other'])
          expect(locale[`paid-units-${unit}_${form}`]).toEqual(
            expect.stringContaining('{{count}}')
          );
  });
});
