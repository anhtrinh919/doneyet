import { AppMark } from "./NoAccess";

/** The orange header block every screen starts with (round 11). Its white words are all 20px/700 or bigger. */
export function Hero({ back, title, sub, logo = false }: {
  back?: { label: string; onClick: () => void };
  title: string;
  sub?: string;
  logo?: boolean;
}) {
  return (
    <header class={`hero${logo ? " hero-logo" : ""}`}>
      {back && (
        <button type="button" class="back-link" onClick={back.onClick}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
          {back.label}
        </button>
      )}
      {logo && <div class="app-icon" aria-hidden="true"><AppMark /></div>}
      <h1 class="screen-title">{title}</h1>
      {sub && <p class="hero-sub">{sub}</p>}
    </header>
  );
}

export function ChevronRight() {
  return (
    <svg class="chevron" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
  );
}
