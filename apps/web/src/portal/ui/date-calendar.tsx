import type { ComponentProps } from "react";
import { useLocale } from "use-intl";
import { enGB } from "react-day-picker/locale/en-GB";
import { kk } from "react-day-picker/locale/kk";
import { ru } from "react-day-picker/locale/ru";
import { Calendar } from "@/components/ui/calendar";

export default function DateCalendar(props: ComponentProps<typeof Calendar>) {
  const locale = useLocale();
  return <Calendar {...props} locale={locale === "kk" ? kk : locale === "ru" ? ru : enGB} />;
}
