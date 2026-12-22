export {};

/**
 * `lib/env` reads the environment once, when it is first imported. A suite
 * that sets a variable and then imports the code under test (as the
 * PostgreSQL ones in `__tests__/integration` do) relies on `jest.setup.js`
 * not having imported it already.
 */
it('leaves lib/env for the suite to load after it has set its variables', async () => {
  const before = process.env.DOMAIN_API_BASE_URL;
  process.env.DOMAIN_API_BASE_URL = 'http://domain.acme-charge.example';
  try {
    const { default: env } = await import('@/lib/env');
    expect(env.domainApi.baseUrl).toBe('http://domain.acme-charge.example');
  } finally {
    if (before === undefined) delete process.env.DOMAIN_API_BASE_URL;
    else process.env.DOMAIN_API_BASE_URL = before;
  }
});
