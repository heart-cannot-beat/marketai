/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { I18nextProvider, getI18n } from 'react-i18next';
import { PaidImageAction } from '@/components/ideas/PaidImageAction';
import type { PaidImage } from '@/hooks/ideas/usePaidImage';
import type { ImageQuote } from '@/hooks/ideas/useIdeasCommands';
import { PLATFORM_UNITS } from '@/lib/ideas/platform-units';
import en from '../../../locales/en/ideas.json';
import zh from '../../../locales/zh-CN/ideas.json';
import { imageQuote, uncheckedQuote } from './fixtures';

let mockRole = 'OWNER';
jest.mock('@/components/workspace/WorkspaceProvider', () => ({
  useWorkspace: () => ({
    current: { slug: 'acme', workspaceId: 'ws_1', role: mockRole },
  }),
}));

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

/** While passing is checking, the number has the automatic check in it (#383). */
describe('PaidImageAction with the check in its number', () => {
  const NOTE =
    "Nothing is spent until you click. You're charged at most this amount, and if no image comes out there's no check to pay for.";
  const NO_CHECK = "This image can't be checked automatically: ";

  function withQuote(
    quote: ImageQuote,
    { provider = 'openai', ...phase }: Record<string, unknown> = {}
  ): PaidImage {
    // The preview's own number is never the one shown.
    const paid = quoted(String(provider), '9.99', 'image-model');
    return {
      ...paid,
      phase: { ...paid.phase, quote, ...phase },
    } as unknown as PaidImage;
  }
  const button = () => screen.getByRole('button', { name: /^Redo this one/ });

  afterEach(() => {
    mockRole = 'OWNER';
  });

  it('the button carries the total and says the check is included', () => {
    show(withQuote(imageQuote()));
    expect(button()).toHaveTextContent(
      /^Redo this one · up to \$0\.40 \(check included\)$/
    );
    expect(button()).toHaveAccessibleDescription(
      `OpenAI · image-model makes this image. ${NOTE}`
    );
  });

  it('shows the number the server gave, and adds nothing up', () => {
    show(withQuote(imageQuote({ maximum_cost: '0.47' })));
    expect(button()).toHaveTextContent('up to $0.47 (check included)');
  });

  it("a platform's units count the image only", () => {
    show(
      withQuote(
        imageQuote({
          image_maximum_cost: '0.0645',
          check_maximum_cost: '0.10',
          maximum_cost: '0.1645',
        }),
        { provider: 'mage' }
      )
    );
    expect(button()).toHaveTextContent(
      'up to $0.17 (check included; image about 65 Gems)'
    );
  });

  it('says why when the check is not included, and leaves it out of the number', () => {
    show(withQuote(uncheckedQuote('credential_required')));
    expect(button()).toHaveTextContent(/^Redo this one · up to \$0\.30$/);
    expect(button()).toBeEnabled();
    expect(button()).toHaveAccessibleDescription(
      `OpenAI · image-model makes this image. ${NO_CHECK}Checking needs your OpenAI key. Save it in Settings first. Nothing is spent until you click. You're charged at most this amount.`
    );
    expect(screen.queryByTestId('spend-limit-link')).toBeNull();
  });

  it('keeps the units as they are when the check is not included', () => {
    show(
      withQuote(uncheckedQuote('credential_required', '0.0645'), {
        provider: 'mage',
      })
    );
    expect(button()).toHaveTextContent('up to $0.07 (about 65 Gems)');
  });

  it.each([
    ['OWNER', 1],
    ['MEMBER', 0],
  ])('leads to the spend limits when they are why (%s)', (role, links) => {
    mockRole = role;
    show(withQuote(uncheckedQuote('budget_exceeded')));
    expect(
      screen.getByText(
        "This image can't be checked automatically: with the check it would go over your spending limit."
      )
    ).toBeInTheDocument();
    expect(screen.queryAllByTestId('spend-limit-link')).toHaveLength(links);
  });

  it('never shows a reason it does not know as its code', () => {
    show(withQuote(uncheckedQuote('brand_new_reason')));
    expect(
      screen.getByText(`${NO_CHECK}Checking isn't available right now.`)
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('brand_new_reason');
  });

  it('says that the number changed in place of the note, and a lost answer before both', () => {
    const changed =
      'The cost or the automatic check changed. The button now shows the new maximum; click it again to go ahead.';
    const { unmount } = show(withQuote(imageQuote(), { changed: true }));
    expect(screen.getByText(changed)).toHaveAttribute('role', 'alert');
    expect(screen.queryByText(NOTE)).toBeNull();
    unmount();
    show(withQuote(imageQuote(), { changed: true, uncertain: true }));
    expect(
      screen.getByText(/^Couldn't confirm whether that started\./)
    ).toBeInTheDocument();
    expect(screen.queryByText(changed)).toBeNull();
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('keeps its number while it is being started', () => {
    show(withQuote(imageQuote(), { kind: 'submitting' }));
    expect(button()).toBeDisabled();
    expect(button()).toHaveTextContent('up to $0.40 (check included)');
  });

  it.each([
    [
      true,
      "Started. The new image is checked automatically when it's ready; then it's yours to review.",
    ],
    [
      false,
      "Started. The new image appears in the ad ideas when it's ready, as a draft that needs checking.",
    ],
  ])('says whether the started image is checked (%s)', (checked, says) => {
    show({ phase: { kind: 'started', checked } } as unknown as PaidImage);
    expect(screen.getByRole('status')).toHaveTextContent(says);
  });

  it('has its copy in both languages', () => {
    expect(zh['paid-cost-with-check']).toBe('{{cost}}（含检查）');
    expect(zh['paid-cost-with-check-units']).toBe(
      '{{cost}}（含检查，出图{{units}}）'
    );
    expect(zh['paid-no-check']).toBe('这张图出来后不能自动检查：{{reason}}');
    expect(zh['paid-no-check-budget_exceeded']).toBe(
      '这张图出来后不能自动检查：连检查一起会超过花费上限。'
    );
    expect(zh['paid-note-with-check']).toBe(
      '点之前不会花钱，最多花这个数。没出图就不检查，也不收检查的钱。'
    );
    expect(zh['paid-started-checked']).toBe(
      '已经开始。新的图出来后会自动检查，然后你再看。'
    );
    expect(zh['check-one-not-charged']).toBe('还没收过这张图的检查费。');
    expect(en['check-one-not-charged']).toBe(
      "You haven't been charged for checking this image."
    );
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
