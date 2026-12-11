/**
 * @jest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react';
import { usePaidImage } from '@/hooks/ideas/usePaidImage';
import type { GenerationPreview } from '@/hooks/ideas/useIdeasCommands';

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
