/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import JoinWithInvitation from '@/components/auth/JoinWithInvitation';

/**
 * Where an invited person lands after joining (#425). A member goes to the
 * workspace's own address, which decides the page (the overview while the new
 * opening is on); the first Owner still sets up MFA first.
 */
const mockPush = jest.fn();
let mockInvitation: { kind: string; email: string };

jest.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('next/router', () => ({
  useRouter: () => ({ push: mockPush, query: {}, isReady: true }),
}));
jest.mock('hooks/useInvitation', () => ({
  __esModule: true,
  default: () => ({
    isLoading: false,
    error: null,
    invitation: mockInvitation,
  }),
}));

async function joinAndReadDestination(container: HTMLElement): Promise<string> {
  fireEvent.change(container.querySelector('input[name="name"]')!, {
    target: { value: 'Ada' },
  });
  fireEvent.change(container.querySelector('input[name="password"]')!, {
    target: { value: 'a-long-enough-password-1' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'create-account' }));
  await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
  return mockPush.mock.calls[0][0] as string;
}

describe('JoinWithInvitation: where joining leads (#425)', () => {
  beforeEach(() => {
    mockPush.mockReset();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { workspaceSlug: 'acme' } }),
    } as Response);
  });

  it('sends an invited member to the workspace itself, not to a page named here', async () => {
    mockInvitation = { kind: 'MEMBER', email: 'ada@acme.example' };
    const { container } = render(<JoinWithInvitation inviteToken="tok_1" />);

    expect(await joinAndReadDestination(container)).toBe(
      `/auth/login?callbackUrl=${encodeURIComponent('/w/acme')}`
    );
  });

  it('still sends the first Owner to set up MFA', async () => {
    mockInvitation = { kind: 'FIRST_OWNER', email: 'owner@acme.example' };
    const { container } = render(<JoinWithInvitation inviteToken="tok_1" />);

    expect(await joinAndReadDestination(container)).toBe(
      `/auth/login?callbackUrl=${encodeURIComponent(
        '/settings/security?onboarding=acme'
      )}`
    );
  });
});
