import { AdminContentFrame } from "@/features/admin-portal/content-frame";
import { AdminForecastImportPage } from "@/routes/app/admin-forecast-import";
import { AdminForecastVersionPage } from "@/routes/app/admin-forecast-version";
import { adminForecastRoutes, ForecastRoutesContext } from "./publication-session";

/** P1-10 (решение владельца 05.12.2026): «Контент» → «Прогноз спроса» Администратора IMBC, как в прототипе
 * (`admin-publications.js`): мастер импорта в три шага, PDF по направлениям, история и восстановление версий. */
export function AdminContentForecastPage() {
  return (
    <AdminContentFrame current="forecast">
      <ForecastRoutesContext value={adminForecastRoutes}>
        <AdminForecastImportPage />
      </ForecastRoutesContext>
    </AdminContentFrame>
  );
}

/** Проверка строк сохранённой версии Администратором — тот же экран, что у SME, по маршрутам Администратора. */
export function AdminContentForecastVersionPage() {
  return (
    <ForecastRoutesContext value={adminForecastRoutes}>
      <AdminForecastVersionPage />
    </ForecastRoutesContext>
  );
}
