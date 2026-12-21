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

function quoted(provider: string, amount: string, model = ''): PaidImage {
  return {
    phase: {
      kind: 'quoted',
      preview: {
        provider,
        model,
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

describe('PaidImageAction: who makes the image (#377)', () => {
  it('names the supplier and the model under the button, as part of what the button is described by', () => {
    show(quoted('openai', '0.30', 'gpt-image-2'));
    expect(screen.getByTestId('paid-maker')).toHaveTextContent(
      'OpenAI · gpt-image-2 makes this image.'
    );
    expect(
      screen.getByRole('button', { name: 'Redo this one · up to $0.30' })
    ).toHaveAccessibleDescription(
      "OpenAI · gpt-image-2 makes this image. Nothing is spent until you click. You're charged at most this amount."
    );
  });

  it('names a platform it has no name for as the image platform, and leaves out a model it was not told', () => {
    show(quoted('newplatform', '0.30'));
    expect(screen.getByTestId('paid-maker')).toHaveTextContent(
      'the image platform makes this image.'
    );
  });

  it('says nothing for the Controlled Mock or when the preview names nobody', () => {
    const { unmount } = show(quoted('mock', '0', 'mock-v1'));
    expect(screen.queryByTestId('paid-maker')).toBeNull();
    unmount();
    show(quoted('', '0.30'));
    expect(screen.queryByTestId('paid-maker')).toBeNull();
  });
});

describe('PaidImageAction for a supplier that bills in dollars', () => {
  it('shows only the dollar ceiling when Krea makes the image', () => {
    show(quoted('krea', '0.0645'));
    expect(
      screen.getByRole('button', { name: 'Redo this one · up to $0.07' })
    ).toBeInTheDocument();
    expect(screen.getByTestId('paid-maker').textContent).toContain('Krea');
  });

  it('has the supplier name in both languages', () => {
    expect(en['image-provider-name-krea']).toBe('Krea');
    expect(zh['image-provider-name-krea']).toBe('Krea');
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
