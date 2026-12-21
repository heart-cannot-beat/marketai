/**
 * @jest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react';
import { usePaidImage } from '@/hooks/ideas/usePaidImage';
import type { GenerationPreview } from '@/hooks/ideas/useIdeasCommands';
import { imageQuote } from '../../components/ideas/fixtures';

const preview = { id: 'gp_1' } as unknown as GenerationPreview;

function setup(beforeConfirm?: () => Promise<boolean>) {
  const commands = {
    quoteDraft: jest.fn().mockResolvedValue({ kind: 'done', data: preview }),
    submitPreview: jest.fn().mockResolvedValue({ kind: 'done', data: 'ok' }),
  };
  const view = renderHook(() =>
    usePaidImage(commands as never, undefined, beforeConfirm)
  );
  return { commands, ...view };
}

async function quote(view: ReturnType<typeof setup>) {
  await act(async () => {
    await view.result.current.quote(async () => ({
      kind: 'done',
      data: 'draft_1',
    }));
  });
}

describe('usePaidImage beforeConfirm (F1)', () => {
  it('submits as before when none is given', async () => {
    const view = setup();
    await quote(view);
    await act(async () => view.result.current.confirm());
    expect(view.commands.submitPreview).toHaveBeenCalledWith(preview);
    expect(view.result.current.phase.kind).toBe('started');
  });

  it('submits when it says yes, after it has run', async () => {
    const before = jest.fn().mockResolvedValue(true);
    const view = setup(before);
    await quote(view);
    await act(async () => view.result.current.confirm());
    expect(before).toHaveBeenCalledTimes(1);
    expect(view.commands.submitPreview).toHaveBeenCalledTimes(1);
    expect(view.result.current.phase.kind).toBe('started');
  });

  it('does not submit when it says no, and keeps the same quote', async () => {
    const view = setup(jest.fn().mockResolvedValue(false));
    await quote(view);
    await act(async () => view.result.current.confirm());
    expect(view.commands.submitPreview).not.toHaveBeenCalled();
    expect(view.result.current.phase).toEqual({ kind: 'quoted', preview });
  });

  it('does not submit when it throws, and keeps the same quote', async () => {
    const view = setup(jest.fn().mockRejectedValue(new Error('no')));
    await quote(view);
    await act(async () => view.result.current.confirm());
    expect(view.commands.submitPreview).not.toHaveBeenCalled();
    expect(view.result.current.phase).toEqual({ kind: 'quoted', preview });
  });
});

/** While passing is checking, the number has the automatic check in it (#383). */
describe('usePaidImage with the check in its number', () => {
  const quoted = imageQuote();
  const dearer = imageQuote({
    check_maximum_cost: '0.15',
    maximum_cost: '0.45',
    quote_hash: 'j'.repeat(64),
  });
  const refused = (code: string) => ({
    kind: 'refused',
    problem: { code, status: 409 },
  });
  const started = (checked: boolean) => ({
    kind: 'done',
    data: { operation_id: 'op_1', generation_run_id: 'gr_1', checked },
  });

  async function ready(before?: () => Promise<boolean>) {
    const commands = {
      quoteDraft: jest
        .fn()
        .mockResolvedValue({ kind: 'done', data: preview, quote: quoted }),
      quoteImage: jest.fn().mockResolvedValue({ kind: 'done', data: dearer }),
      submitPreview: jest.fn().mockResolvedValue(started(true)),
    };
    const { result } = renderHook(() =>
      usePaidImage(commands as never, undefined, before)
    );
    await act(async () =>
      result.current.quote(async () => ({ kind: 'done', data: 'draft_1' }))
    );
    const confirm = () => act(async () => result.current.confirm());
    return { commands, result, confirm };
  }

  it('carries the quote, and confirms with it', async () => {
    const { commands, result, confirm } = await ready();
    expect(result.current.phase).toEqual({
      kind: 'quoted',
      preview,
      quote: quoted,
    });
    await confirm();
    expect(commands.submitPreview.mock.calls).toEqual([[preview, quoted]]);
  });

  it.each([true, false])(
    'says whether the server ordered the check, whatever the quote said (%s)',
    async (checked) => {
      const { commands, result, confirm } = await ready();
      commands.submitPreview.mockResolvedValue(started(checked));
      await confirm();
      expect(result.current.phase).toEqual({ kind: 'started', checked });
    }
  );

  it('that is on its way already is started as it was confirmed', async () => {
    const { commands, result } = await ready();
    commands.quoteDraft.mockResolvedValue({
      kind: 'done',
      data: preview,
      quote: quoted,
      asked: 'taken',
      checked: true,
    });
    act(() => result.current.cancel());
    await act(async () =>
      result.current.quote(async () => ({ kind: 'done', data: 'draft_1' }))
    );
    expect(result.current.phase).toEqual({ kind: 'started', checked: true });
  });

  it('quotes again when the server says the quote changed, and waits for another click', async () => {
    const before = jest.fn().mockResolvedValue(true);
    const { commands, result, confirm } = await ready(before);
    commands.submitPreview.mockResolvedValueOnce(
      refused('image_quote_changed')
    );
    await confirm();
    expect(commands.quoteImage.mock.calls).toEqual([[preview]]);
    expect(commands.quoteDraft).toHaveBeenCalledTimes(1);
    expect(result.current.phase).toEqual({
      kind: 'quoted',
      preview,
      quote: dearer,
      changed: true,
    });
    expect(commands.submitPreview).toHaveBeenCalledTimes(1);

    await confirm();
    expect(commands.submitPreview).toHaveBeenLastCalledWith(preview, dearer);
    expect(result.current.phase.kind).toBe('started');
    // What comes first was done with the first click.
    expect(before).toHaveBeenCalledTimes(1);
  });

  it('does not do again what comes first when that click gets no answer', async () => {
    const before = jest.fn().mockResolvedValue(true);
    const { commands, result, confirm } = await ready(before);
    commands.submitPreview
      .mockResolvedValueOnce(refused('image_quote_changed'))
      .mockResolvedValueOnce({ kind: 'uncertain' });
    await confirm();
    await confirm();
    expect(result.current.phase).toMatchObject({
      kind: 'quoted',
      quote: dearer,
      uncertain: true,
    });
    await confirm();
    expect(before).toHaveBeenCalledTimes(1);
    expect(commands.submitPreview).toHaveBeenLastCalledWith(preview, dearer);
  });

  it('does what comes first again for another quote', async () => {
    const before = jest.fn().mockResolvedValue(true);
    const { commands, result, confirm } = await ready(before);
    commands.submitPreview.mockResolvedValueOnce(
      refused('image_quote_changed')
    );
    await confirm();
    act(() => result.current.cancel());
    await act(async () =>
      result.current.quote(async () => ({ kind: 'done', data: 'draft_2' }))
    );
    await confirm();
    expect(before).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['is refused', refused('pass_is_check_off'), { code: 'pass_is_check_off' }],
    // Nothing was started, and nobody needs to wonder: the refusal stands.
    ['gets no answer', { kind: 'uncertain' }, { code: 'image_quote_changed' }],
  ])('says so when the new number %s', async (_, answer, problem) => {
    const { commands, result, confirm } = await ready();
    commands.submitPreview.mockResolvedValue(refused('image_quote_changed'));
    commands.quoteImage.mockResolvedValue(answer);
    await confirm();
    expect(result.current.phase).toMatchObject({ kind: 'problem', problem });
    expect(commands.submitPreview).toHaveBeenCalledTimes(1);
  });

  it('does not bring back a button that was cancelled while the new number was read', async () => {
    const { commands, result, confirm } = await ready();
    commands.submitPreview.mockResolvedValue(refused('image_quote_changed'));
    let answer: (value: unknown) => void = () => undefined;
    commands.quoteImage.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    await act(async () => {
      void result.current.confirm();
    });
    act(() => result.current.cancel());
    await act(async () => answer({ kind: 'done', data: dearer }));
    expect(result.current.phase).toEqual({ kind: 'idle' });
    await confirm();
    expect(commands.submitPreview).toHaveBeenCalledTimes(1);
  });

  it('sends one start for a double click', async () => {
    const { commands, result } = await ready();
    await act(async () => {
      const { confirm } = result.current;
      await Promise.all([confirm(), confirm()]);
    });
    expect(commands.submitPreview).toHaveBeenCalledTimes(1);
  });
});

/** A cancelled quote never comes back, with the switch off as well (#383). */
describe('usePaidImage after a cancel', () => {
  type Answer = Record<string, unknown>;
  const other = { id: 'gp_2' } as unknown as GenerationPreview;
  const quoted = imageQuote();
  const done = (data: unknown): Answer => ({ kind: 'done', data });
  const refused = (code: string): Answer => ({
    kind: 'refused',
    problem: { code, status: 409 },
  });
  const LATE: [string, Answer][] = [
    ['arrives', done(preview)],
    ['is refused', refused('draft_not_found')],
    ['gets no answer', { kind: 'uncertain' }],
  ];

  /** An answer that comes when the test says so. */
  function later() {
    let answer: (value: Answer) => void = () => undefined;
    const promise = new Promise<Answer>((resolve) => {
      answer = resolve;
    });
    return { promise, answer };
  }

  function start() {
    const commands = {
      quoteDraft: jest.fn(),
      quoteImage: jest.fn(),
      submitPreview: jest.fn(),
    };
    const { result } = renderHook(() => usePaidImage(commands as never));
    const ask = (draft: () => Promise<Answer>) =>
      act(async () => void result.current.quote(draft as never));
    const cancel = () => act(() => result.current.cancel());
    const confirm = () => act(async () => void result.current.confirm());
    return { commands, result, ask, cancel, confirm };
  }

  it.each(LATE)(
    'quotes the new words, whatever the old quote says when it %s',
    async (_, late) => {
      const { commands, result, ask, cancel } = start();
      const old = later();
      const now = later();
      commands.quoteDraft
        .mockReturnValueOnce(old.promise)
        .mockReturnValueOnce(now.promise);
      await ask(async () => done('draft_old'));
      cancel();
      expect(result.current.phase).toEqual({ kind: 'idle' });

      await ask(async () => done('draft_new'));
      expect(commands.quoteDraft.mock.calls).toEqual([
        ['draft_old'],
        ['draft_new'],
      ]);
      await act(async () => old.answer(late));
      expect(result.current.phase).toEqual({ kind: 'quoting' });
      // The new one is still being asked for: no third one beside it.
      const third = jest.fn();
      await ask(third);
      expect(third).not.toHaveBeenCalled();

      await act(async () => now.answer(done(other)));
      expect(result.current.phase).toEqual({ kind: 'quoted', preview: other });
    }
  );

  it.each([
    ['arrives', done('draft_old')],
    ['is refused', refused('ad_needs_redo')],
  ])(
    'goes no further with a draft for the old words that %s late',
    async (_, late) => {
      const { commands, result, ask, cancel } = start();
      const draft = later();
      await ask(() => draft.promise);
      cancel();
      await act(async () => draft.answer(late));
      expect(result.current.phase).toEqual({ kind: 'idle' });
      expect(commands.quoteDraft).not.toHaveBeenCalled();
    }
  );

  it.each(LATE)(
    'does not bring back the changed quote of a start that was refused when it %s',
    async (_, late) => {
      const { commands, result, ask, cancel, confirm } = start();
      const again = later();
      commands.quoteDraft
        .mockResolvedValueOnce({ ...done(preview), quote: quoted })
        .mockResolvedValueOnce({ ...done(other), quote: quoted });
      commands.submitPreview.mockResolvedValue(refused('image_quote_changed'));
      commands.quoteImage.mockReturnValue(again.promise);
      await ask(async () => done('draft_old'));
      await confirm();
      cancel();
      // Nothing was started, so the new words need not wait for that number.
      await ask(async () => done('draft_new'));
      const offer = { kind: 'quoted', preview: other, quote: quoted };
      expect(result.current.phase).toEqual(offer);
      await act(async () => again.answer(late));
      expect(result.current.phase).toEqual(offer);
      expect(commands.submitPreview).toHaveBeenCalledTimes(1);
    }
  );

  it('waits for a start that was sent, and says what became of it', async () => {
    const { commands, result, ask, cancel, confirm } = start();
    const sent = later();
    commands.quoteDraft.mockResolvedValue(done(preview));
    commands.submitPreview.mockReturnValue(sent.promise);
    await ask(async () => done('draft_old'));
    await confirm();
    cancel();
    const next = jest.fn();
    await ask(next);
    expect(next).not.toHaveBeenCalled();
    await act(async () => sent.answer(done({ checked: true })));
    expect(result.current.phase).toEqual({ kind: 'started', checked: true });
  });

  it.each([true, false])(
    'sends nothing once it was cancelled during what comes first (%s)',
    async (go) => {
      const commands = {
        quoteDraft: jest.fn().mockResolvedValue(done(preview)),
        submitPreview: jest.fn(),
      };
      let answer: (value: boolean) => void = () => undefined;
      const before = () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        });
      const { result } = renderHook(() =>
        usePaidImage(commands as never, undefined, before)
      );
      await act(async () =>
        result.current.quote(async () => done('draft_old') as never)
      );
      await act(async () => void result.current.confirm());
      act(() => result.current.cancel());
      await act(async () => answer(go));
      expect(result.current.phase).toEqual({ kind: 'idle' });
      expect(commands.submitPreview).not.toHaveBeenCalled();
    }
  );

  it('asks for no new number once it was cancelled while the start was sent', async () => {
    const { commands, result, ask, cancel, confirm } = start();
    const sent = later();
    commands.quoteDraft.mockResolvedValue({ ...done(preview), quote: quoted });
    commands.submitPreview.mockReturnValue(sent.promise);
    await ask(async () => done('draft_old'));
    await confirm();
    cancel();
    await act(async () => sent.answer(refused('image_quote_changed')));
    expect(result.current.phase).toEqual({ kind: 'idle' });
    expect(commands.quoteImage).not.toHaveBeenCalled();
  });
});
