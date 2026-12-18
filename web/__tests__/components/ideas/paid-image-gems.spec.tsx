/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { PaidImageAction } from '@/components/ideas/PaidImageAction';
import type { PaidImage } from '@/hooks/ideas/usePaidImage';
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
  });
});
