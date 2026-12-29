const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js";

let scriptPromise: Promise<void> | null = null;

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement | string,
        options: {
          sitekey: string;
          theme?: "light" | "dark" | "auto";
          callback?: (token: string) => void;
          "expired-callback"?: () => void;
          "error-callback"?: () => void;
        },
      ) => string;
      getResponse: (widgetId?: string) => string | undefined;
      reset: (widgetId?: string) => void;
      remove: (widgetId: string) => void;
    };
  }
}

export function turnstileBrowserSiteKey(): string {
  return import.meta.env.PUBLIC_TURNSTILE_SITE_KEY || "";
}

export function loadTurnstileScript(): Promise<void> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Turnstile runs in the browser only."));
  }
  if (window.turnstile) return Promise.resolve();
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(
      `script[src^="${TURNSTILE_SCRIPT}"]`,
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () => reject(new Error("Turnstile script failed to load.")),
        { once: true },
      );
      return;
    }

    const script = document.createElement("script");
    script.src = `${TURNSTILE_SCRIPT}?render=explicit`;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Turnstile script failed to load."));
    document.head.appendChild(script);
  });

  return scriptPromise;
}

export async function mountTurnstile(
  container: HTMLElement,
  siteKey: string,
): Promise<string | null> {
  await loadTurnstileScript();
  if (!window.turnstile) return null;
  return window.turnstile.render(container, { sitekey: siteKey, theme: "dark" });
}

export function getTurnstileToken(widgetId?: string): string {
  return window.turnstile?.getResponse(widgetId)?.trim() || "";
}

export function resetTurnstile(widgetId?: string): void {
  window.turnstile?.reset(widgetId);
}