import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useMemo } from 'react';
import { useAuth } from './auth';
import { createUserQueryCache } from './query-client';

/**
 * Привʼязує кеш запитів (памʼять + localStorage) до поточного користувача.
 * Переключення відбувається синхронно ще до рендеру дерева з новим користувачем — тож жоден
 * екран не встигне показати дані попереднього акаунта (той самий браузер, інша вкладка,
 * вихід/вхід). `bind` ідемпотентний для того самого user id, тому повторний рендер безпечний.
 */
export function UserScopedQueryCache({
  storage,
  children,
}: {
  storage: Storage | null;
  children: ReactNode;
}) {
  const { user } = useAuth();
  const client = useQueryClient();
  const cache = useMemo(() => createUserQueryCache(client, storage), [client, storage]);
  const userId = user === undefined ? undefined : (user?.id ?? null);
  // Сесія ще вантажиться — App сам покаже «Завантаження», запитів ще немає.
  if (userId !== undefined && cache.userId !== userId) cache.bind(userId);
  return <>{children}</>;
}
