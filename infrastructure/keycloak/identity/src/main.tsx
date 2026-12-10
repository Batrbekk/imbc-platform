import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { KcContext } from "./login/KcContext";
import { consumeLoginUsername } from "./login/locale-username";
import KcPage from "./login/KcPage";
import "./portal/portal.css";

// The tab icon is served by the web app on the same origin. It is set here because the theme build
// rewrites root-absolute links in index.html to the theme's own resource path.
const icon = document.createElement("link");
icon.rel = "icon";
icon.type = "image/png";
icon.href = "/favicon.png";
document.head.append(icon);

async function start() {
  let kcContext = (window as unknown as { kcContext?: KcContext }).kcContext;
  if (!kcContext && import.meta.env.DEV) {
    const { createPreviewContext } = await import("./preview");
    kcContext = createPreviewContext();
  }
  const username = consumeLoginUsername();
  if (username !== undefined && kcContext && (kcContext.pageId === "login.ftl" || kcContext.pageId === "login-username.ftl")) {
    kcContext.login = { ...kcContext.login, username };
  }
  if (
    !import.meta.env.DEV &&
    kcContext?.pageId === "login.ftl" &&
    kcContext.client.clientId === "imbc-bff" &&
    /^\/kc\/realms\/[^/]+\/(?:protocol\/openid-connect\/auth|login-actions\/authenticate)\/?$/.test(window.location.pathname)
  ) {
    // Only the displayed address changes. Native form actions and the BFF PKCE cookie stay intact.
    // Reloading or sharing /login starts a fresh sign-in; email action links keep their original URL.
    try {
      window.history.replaceState(window.history.state, "", new URL("/login", window.location.origin));
    } catch {
      // Address cleanup must never prevent the native sign-in form from rendering.
    }
  }
  createRoot(document.getElementById("root")!).render(<StrictMode>{kcContext ? <KcPage kcContext={kcContext} /> : <main id="main-content" className="grid min-h-screen"><a className="auth-link" style={{ margin: "auto" }} href="/api/auth/login">IMBC — Кіру / Войти / Sign in</a></main>}</StrictMode>);
}
void start();
