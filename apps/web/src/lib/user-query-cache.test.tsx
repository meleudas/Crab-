import { act, render, screen } from '@testing-library/react';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { type AuthState, StaticAuthProvider } from './auth';
import { QUERY_CACHE_STORAGE_KEY, createAppQueryClient } from './query-client';
import { UserScopedQueryCache } from './user-query-cache';

type User = AuthState['user'];

function Budget({ data }: { data: Record<string, string> }) {
  // Як useHouseholds до фіксу: ключ без user id — саме так «Сімʼя» потрапила демо-акаунту.
  const q = useQuery({
    queryKey: ['households'],
    queryFn: () => Promise.resolve(data.current ?? '—'),
    staleTime: 5 * 60_000,
  });
  return <p>budget:{q.data ?? '…'}</p>;
}

function Harness({
  initial,
  data,
  expose,
}: {
  initial: User;
  data: Record<string, string>;
  expose: (set: (u: User) => void) => void;
}) {
  const [user, setUser] = useState<User>(initial);
  expose(setUser);
  const client = useState(() => createAppQueryClient({ persist: true, retry: false }))[0];
  return (
    <StaticAuthProvider
      value={{
        user,
        sendMagicLink: () => Promise.resolve(),
        signInWithPassword: () => Promise.resolve(),
        signOut: () => Promise.resolve(),
      }}
    >
      <QueryClientProvider client={client}>
        <UserScopedQueryCache storage={localStorage}>
          {user ? <Budget data={data} /> : <p>login</p>}
        </UserScopedQueryCache>
      </QueryClientProvider>
    </StaticAuthProvider>
  );
}

describe('UserScopedQueryCache: зміна акаунта в тому ж браузері', () => {
  it('після входу іншим користувачем показує лише його бюджет', async () => {
    const data: Record<string, string> = { current: 'Сімʼя' };
    let setUser: (u: User) => void = () => undefined;
    render(
      <Harness
        initial={{ id: 'main', email: 'max@example.test' }}
        data={data}
        expose={(s) => (setUser = s)}
      />,
    );
    expect(await screen.findByText('budget:Сімʼя')).toBeTruthy();

    data.current = 'Демо-бюджет';
    act(() => {
      setUser({ id: 'demo', email: 'demo@crabs.test' });
    });
    expect(await screen.findByText('budget:Демо-бюджет')).toBeTruthy();
    expect(screen.queryByText('budget:Сімʼя')).toBeNull();
  });

  it('після виходу стирає збережений кеш, а новий вхід не бачить старих даних', async () => {
    const data: Record<string, string> = { current: 'Сімʼя' };
    let setUser: (u: User) => void = () => undefined;
    render(
      <Harness
        initial={{ id: 'main', email: 'max@example.test' }}
        data={data}
        expose={(s) => (setUser = s)}
      />,
    );
    expect(await screen.findByText('budget:Сімʼя')).toBeTruthy();
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(localStorage.getItem(QUERY_CACHE_STORAGE_KEY)).toContain('Сімʼя');

    act(() => {
      setUser(null);
    });
    expect(await screen.findByText('login')).toBeTruthy();
    expect(localStorage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();

    data.current = 'Демо-бюджет';
    act(() => {
      setUser({ id: 'demo', email: 'demo@crabs.test' });
    });
    expect(await screen.findByText('budget:Демо-бюджет')).toBeTruthy();
  });

  it('при старті не відновлює знімок, що лишився від іншого користувача', async () => {
    localStorage.setItem(
      QUERY_CACHE_STORAGE_KEY,
      JSON.stringify({
        v: 2,
        userId: 'main',
        queries: [{ queryKey: ['households'], dataUpdatedAt: Date.now(), data: 'Сімʼя' }],
      }),
    );
    const data: Record<string, string> = { current: 'Демо-бюджет' };
    render(
      <Harness
        initial={{ id: 'demo', email: 'demo@crabs.test' }}
        data={data}
        expose={() => undefined}
      />,
    );
    expect(await screen.findByText('budget:Демо-бюджет')).toBeTruthy();
    expect(screen.queryByText('budget:Сімʼя')).toBeNull();
  });
});
