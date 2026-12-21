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
    ['gets no answer', { kind: 'uncertain' }, null],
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
