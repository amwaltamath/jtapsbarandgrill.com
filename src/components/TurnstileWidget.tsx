import { useEffect, useRef } from "react";
import {
  mountTurnstile,
  resetTurnstile,
  turnstileBrowserSiteKey,
} from "../lib/turnstileClient";

export type TurnstileWidgetHandle = {
  getToken: () => string;
  reset: () => void;
};

type Props = {
  widgetRef: React.RefObject<TurnstileWidgetHandle | null>;
  className?: string;
};

/** Cloudflare Turnstile widget; no-op when PUBLIC_TURNSTILE_SITE_KEY is unset. */
export default function TurnstileWidget({ widgetRef, className }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const siteKey = turnstileBrowserSiteKey();

  useEffect(() => {
    if (!siteKey || !containerRef.current) return;

    let cancelled = false;
    void mountTurnstile(containerRef.current, siteKey).then((id) => {
      if (!cancelled && id) widgetIdRef.current = id;
    });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, [siteKey]);

  useEffect(() => {
    if (!widgetRef) return;
    widgetRef.current = {
      getToken: () => {
        const id = widgetIdRef.current ?? undefined;
        return window.turnstile?.getResponse(id)?.trim() || "";
      },
      reset: () => {
        const id = widgetIdRef.current ?? undefined;
        resetTurnstile(id);
      },
    };
    return () => {
      widgetRef.current = null;
    };
  }, [widgetRef]);

  if (!siteKey) return null;

  return <div ref={containerRef} className={className} />;
}