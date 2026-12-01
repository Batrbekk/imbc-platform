import { useEffect, useRef } from "react";
import { useLocation } from "react-router";

import { api } from "@/lib/api";

/** Не чаще раза в минуту: сервер и сам продлевает бездействие не чаще раза в минуту (session.service). */
export const ACTIVITY_PING_INTERVAL_MS = 60_000;

/**
 * AUTH-05: сеанс завершается после 30 минут бездействия. Фоновые и служебные чтения помечены пассивными
 * и сеанс не продлевают, но ими же загружается часть страниц, поэтому человек, который только читает и
 * переходит по страницам, выпадал через 30 минут. Здесь настоящая активность — щелчок, нажатие клавиши,
 * переход по адресу — раз в минуту отправляет обычный (не пассивный) запрос сеанса. Таймеры и опросы
 * по-прежнему пассивны: ушедший от компьютера пользователь выходит через 30 минут.
 */
export function useActivityKeepAlive(enabled = true) {
  const last = useRef(0);
  const location = useLocation();
  const ping = useRef(() => {
    const now = Date.now();
    if (now - last.current < ACTIVITY_PING_INTERVAL_MS) return;
    last.current = now;
    void api("/auth/me").catch(() => undefined);
  });

  // Загрузка страницы сама продлила сеанс: следующий сигнал — не раньше чем через минуту.
  useEffect(() => {
    last.current = Date.now();
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const onActivity = () => ping.current();
    window.addEventListener("pointerdown", onActivity, true);
    window.addEventListener("keydown", onActivity, true);
    return () => {
      window.removeEventListener("pointerdown", onActivity, true);
      window.removeEventListener("keydown", onActivity, true);
    };
  }, [enabled]);

  useEffect(() => {
    if (enabled) ping.current();
  }, [enabled, location.pathname, location.search]);
}
