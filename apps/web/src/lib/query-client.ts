import { focusManager, QueryCache, QueryClient } from "@tanstack/react-query";
import { ZodError } from "zod";

import { ApiError } from "./api";
import { meKey } from "./session";

/**
 * Повтор запроса: сбой сети и 5xx — до двух раз. 4xx не повторяем: это ответ сервера, а не сбой сети.
 * `503 nda_unavailable` — тоже ответ (NDA не опубликована): повтор только тратит лимит маршрута (FC-02).
 * Ответ неверной формы (ZodError разбора) повтор не исправит.
 */
export function retryQuery(count: number, error: unknown): boolean {
  if (error instanceof ZodError) return false;
  if (error instanceof ApiError && (error.status < 500 || error.code === "nda_unavailable")) return false;
  return count < 2;
}

/**
 * Клиент запросов приложения; тесты берут его же, чтобы реакция на 401 была как в браузере.
 *
 * Общее правило загрузки (замечания IMBC 03.12.2026):
 * - `staleTime` 30 с: возврат на страницу в пределах полуминуты берёт данные из кэша без запроса; позже — тот же кэш на
 *   экране и перечитывание в фоне (`refetchOnMount`/`refetchOnWindowFocus` по умолчанию — только для устаревших данных);
 * - `gcTime` 5 мин: уже показанная страница переживает переход на соседнюю вкладку. Чувствительные чтения (журналы,
 *   записи с подтверждением сеанса) по-прежнему ставят своё `gcTime: 0`;
 * - смена фильтра, страницы или сортировки не стирает показанное: `keepPreviousWithin` (`keep-previous.ts`) с префиксом
 *   ключа владельца, фон — `Refreshing` (`portal/ui/refreshing.tsx`), первая загрузка — скелетоны (`portal/ui/skeleton.tsx`).
 *   Это не умолчание клиента: без префикса прежние данные одной записи показались бы на месте другой.
 * - устаревший запрос отменяется: TanStack Query прерывает `signal` чтения, у которого не осталось наблюдателей.
 *
 * Фоновое обновление (P1-№13 пакета дизайнера №1, 06.12.2026; `apps/web/AGENTS.md`, «Background refresh»): окно
 * «в фокусе» для TanStack Query — только видимое окно с фокусом (`pauseIntervalsWhenUnfocused`). За другим приложением
 * `refetchInterval` страниц пропускает свои такты (`refetchIntervalInBackground` выключен по умолчанию), поэтому
 * основное содержимое там не перечитывается и не перерисовывается. События «фокуса» по-прежнему дают только смена
 * видимости вкладки (умолчание TanStack): щелчок обратно в окно ничего не перечитывает, а возвращение на вкладку
 * перечитывает устаревшее, как раньше (сеанс, права, приватные записи сверяются при возвращении). Счётчики
 * (колокольчик, значки навигации) обновляются тихо своими таймерами (`useLiveRefresh` с `background`).
 */
let intervalsPaused = false;
export function pauseIntervalsWhenUnfocused() {
  if (intervalsPaused) return;
  intervalsPaused = true;
  const visible = focusManager.isFocused.bind(focusManager);
  focusManager.isFocused = () => visible() && (typeof document === "undefined" || document.hasFocus());
}

export function createQueryClient(): QueryClient {
  pauseIntervalsWhenUnfocused();
  const client: QueryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        retry: retryQuery,
      },
    },
    queryCache: new QueryCache({
      onError: (error, query) => {
        // Сеанс истёк (простой 30 минут или 12 часов): перечитываем /me,
        // и AppShell уводит на вход с возвратом на текущую страницу.
        if (error instanceof ApiError && error.status === 401 && query.queryKey[0] !== meKey[0]) {
          void client.invalidateQueries({ queryKey: meKey });
        }
      },
    }),
  });
  // A retry that waited for focus in an unfocused window (`pauseIntervalsWhenUnfocused`) resumes when focus comes back;
  // nothing else is re-read on that focus.
  if (typeof window !== "undefined")
    window.addEventListener("focus", () => {
      for (const query of client.getQueryCache().getAll()) if (query.state.fetchStatus === "paused") query.onFocus();
    });
  return client;
}
