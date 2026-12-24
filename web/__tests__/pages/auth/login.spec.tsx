/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';

import Login from '../../../pages/auth/login';

/**
 * The sign-in form's words come from the copy, so the page reads in the
 * reader's language (#425). `t` answers with the key here: a label written
 * into the page would show as itself.
 */
jest.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('next-i18next/serverSideTranslations', () => ({
  serverSideTranslations: jest.fn(),
}));
jest.mock('next/router', () => ({
  useRouter: () => ({ query: {}, isReady: true }),
}));
// The layouts barrel also loads the workspace shell, which wants a browser's
// `fetch` as it loads; the sign-in form uses none of it.
jest.mock('@/components/layouts', () => ({
  AuthLayout: ({ children }: { children: unknown }) => children,
}));
jest.mock('next-auth/react', () => ({
  getCsrfToken: jest.fn(),
  signIn: jest.fn(),
  useSession: () => ({ status: 'unauthenticated' }),
}));

function renderLogin() {
  return render(
    <Login
      csrfToken="csrf"
      authProviders={{ credentials: true }}
      appUrl="https://app.example"
    />
  );
}

describe('the sign-in page (#425)', () => {
  it('labels the email field from the copy', () => {
    const { container } = renderLogin();

    const field = container.querySelector('input[name="email"]')!;
    expect(field.closest('.form-control')).toHaveTextContent(/^email$/);
  });

  it('labels the MFA field, and says what to type, from the copy', () => {
    const { container } = renderLogin();

    const field = container.querySelector('input[name="mfaCode"]')!;
    expect(field.closest('.form-control')).toHaveTextContent(
      /^login-mfa-code$/
    );
    expect(field).toHaveAttribute('placeholder', 'login-mfa-code-placeholder');
  });

  it('writes no English into the form itself', () => {
    renderLogin();

    expect(screen.queryByText('Email')).not.toBeInTheDocument();
    expect(screen.queryByText(/MFA code \(if enrolled\)/)).toBeNull();
    expect(screen.queryByPlaceholderText(/recovery code/)).toBeNull();
  });
});
