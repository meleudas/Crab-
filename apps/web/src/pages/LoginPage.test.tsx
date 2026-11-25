import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { I18nProvider } from '../i18n';
import { StaticAuthProvider } from '../lib/auth';
import { LoginPage } from './LoginPage';

function renderLogin(
  overrides: {
    sendMagicLink?: (email: string, redirectTo?: string) => Promise<void>;
    signInWithPassword?: (email: string, password: string) => Promise<void>;
  } = {},
) {
  const sendMagicLink = vi.fn(overrides.sendMagicLink ?? (() => Promise.resolve()));
  const signInWithPassword = vi.fn(overrides.signInWithPassword ?? (() => Promise.resolve()));
  render(
    <I18nProvider>
      <StaticAuthProvider
        value={{
          user: null,
          sendMagicLink,
          signInWithPassword,
          signOut: () => Promise.resolve(),
        }}
      >
        <LoginPage />
      </StaticAuthProvider>
    </I18nProvider>,
  );
  return { sendMagicLink, signInWithPassword };
}

describe('web: вхід', () => {
  it('за замовчуванням надсилає посилання для входу', async () => {
    const user = userEvent.setup();
    const { sendMagicLink, signInWithPassword } = renderLogin();
    await user.type(screen.getByLabelText('Email'), 'demo@crabs.test');
    await user.click(screen.getByRole('button', { name: 'Надіслати посилання для входу' }));
    expect(sendMagicLink).toHaveBeenCalledWith('demo@crabs.test', expect.any(String));
    expect(signInWithPassword).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/Ми надіслали посилання для входу на demo@crabs.test/),
    ).toBeTruthy();
  });

  it('входить з паролем, коли обрано цей режим', async () => {
    const user = userEvent.setup();
    const { sendMagicLink, signInWithPassword } = renderLogin();
    await user.click(screen.getByRole('tab', { name: 'З паролем' }));
    await user.type(screen.getByLabelText('Email'), 'demo@crabs.test');
    await user.type(screen.getByLabelText('Пароль'), 'secret-pass');
    await user.click(screen.getByRole('button', { name: 'Увійти' }));
    expect(signInWithPassword).toHaveBeenCalledWith('demo@crabs.test', 'secret-pass');
    expect(sendMagicLink).not.toHaveBeenCalled();
  });
});
