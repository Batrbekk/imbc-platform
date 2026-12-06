import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";

import { focusFirstInvalid } from "./validate";

/** SYS-06: id текста ошибки поля — его называет `aria-describedby` элемента ввода. */
export const fieldErrorId = (id: string) => `${id}-error`;

/**
 * SYS-06: признаки ошибки и обязательности для элемента ввода — `aria-invalid` и связь с текстом ошибки под полем
 * (`aria-describedby`), `aria-required` у обязательного. Передавайте в input, textarea, SelectTrigger, RadioGroup.
 */
export function fieldInvalidProps(id: string, error: ReactNode | null | undefined, required = false) {
  return {
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? fieldErrorId(id) : undefined,
    "aria-required": required ? true : undefined,
  } as const;
}

/**
 * SYS-06: «фокус — на первое ошибочное поле при отправке». Возвращает ref области (форма, тело окна) и `request()`:
 * после того как React нарисует ошибки, фокус получает первый элемент с `aria-invalid="true"` в порядке документа.
 * Значения других полей не трогаются.
 */
export function useFocusFirstInvalid<T extends HTMLElement = HTMLFormElement>(): [RefObject<T | null>, () => void] {
  const scope = useRef<T>(null);
  const [request, setRequest] = useState(0);
  useEffect(() => {
    if (request) focusFirstInvalid(scope.current);
  }, [request]);
  const [ask] = useState(() => () => setRequest((count) => count + 1));
  return [scope, ask];
}
