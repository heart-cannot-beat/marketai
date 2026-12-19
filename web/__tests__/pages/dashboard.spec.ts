import type { GetServerSidePropsContext } from 'next';
import env from '@/lib/env';
import { getAuthenticatedSession } from '@/lib/requireSession';
import { getTeams } from 'models/team';
import { getServerSideProps } from '../../pages/dashboard';

jest.mock('@/lib/requireSession', () => ({
  getAuthenticatedSession: jest.fn(),
}));
jest.mock('models/team', () => ({ getTeams: jest.fn() }));

/** `/dashboard`, where signing in lands: the Workspace's home (#377). */
describe('/dashboard', () => {
  const visit = () =>
    getServerSideProps({
      req: {},
      res: {},
    } as unknown as GetServerSidePropsContext);
  const adsFirst = env.adsFirstEnabled;

  beforeEach(() => {
    (getAuthenticatedSession as jest.Mock).mockResolvedValue({
      user: { id: 'user_1' },
    });
    (getTeams as jest.Mock).mockResolvedValue([
      { slug: 'acme' },
      { slug: 'second' },
    ]);
  });
  afterEach(() => {
    env.adsFirstEnabled = adsFirst;
  });

  it('opens the overview while the new opening is on', async () => {
    env.adsFirstEnabled = true;
    await expect(visit()).resolves.toEqual({
      redirect: { destination: '/w/acme/overview', permanent: false },
    });
  });

  it('opens the marketing tests while it is off, as before', async () => {
    env.adsFirstEnabled = false;
    await expect(visit()).resolves.toEqual({
      redirect: { destination: '/w/acme/experiments', permanent: false },
    });
  });

  it('sends a signed-out visitor to sign in, and a user with no Workspace to the list', async () => {
    (getAuthenticatedSession as jest.Mock).mockResolvedValue(null);
    await expect(visit()).resolves.toEqual({
      redirect: { destination: '/auth/login', permanent: false },
    });
    (getAuthenticatedSession as jest.Mock).mockResolvedValue({
      user: { id: 'user_1' },
    });
    (getTeams as jest.Mock).mockResolvedValue([]);
    await expect(visit()).resolves.toEqual({
      redirect: { destination: '/teams', permanent: false },
    });
  });
});
