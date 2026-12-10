// Carry only the visible username across one of Keycloak's own language links in this tab.
// Capture the destination before main.tsx shortens the displayed sign-in URL to /login.
const key = "imbc:login-language";
export function keepLoginUsername(href: string) {
  const field = document.querySelector<HTMLInputElement>('#kc-form-login input[name="username"]');
  if (!field || !href) return;
  try {
    const target = new URL(href, location.href);
    if (target.origin === location.origin) sessionStorage.setItem(key, JSON.stringify({
      target: target.href, value: field.value.slice(0, 254), until: Date.now() + 60_000,
    }));
  } catch { /* Browser storage is optional; language navigation still works. */ }
}
export function consumeLoginUsername(): string | undefined {
  try {
    const raw = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved?.target === location.href && saved.until >= Date.now() && typeof saved.value === "string") return saved.value;
  } catch { /* Sign-in works without storage. */ }
}
