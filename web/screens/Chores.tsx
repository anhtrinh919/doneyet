import { scheduleSummary, shortDate, t } from "../../src/shared/i18n";
import type { ChoreJson } from "../../src/shared/constants";
import type { TodayData } from "./Today";
import { ChevronRight, Hero } from "./Hero";

/** Mirrors the server rule: managers manage every chore, others only the ones they added. */
export function canManage(data: TodayData, chore: ChoreJson): boolean {
  return data.me.role === "manager" || chore.createdBy === data.me.memberId;
}

type Props = {
  data: TodayData;
  onBack: () => void;
  onAdd: () => void;
  onEdit: (choreId: number) => void;
};

export function Chores({ data, onBack, onAdd, onEdit }: Props) {
  const lang = data.me.language;
  const chores = data.chores;

  return (
    <div class="screen">
      <Hero
        back={{ label: t(lang, "settings.title"), onClick: onBack }}
        title={t(lang, "settings.choresRow")}
        sub={chores.length > 0 ? t(lang, chores.length === 1 ? "chores.countOne" : "chores.count", { n: String(chores.length) }) : undefined}
      />

      {chores.length === 0
        ? (
          <div class="empty-box chores-empty">
            <p class="empty-title">{t(lang, "chores.emptyTitle")}</p>
            <p class="empty-line">{t(lang, "chores.emptyLine")}</p>
          </div>
        )
        : (
          <div class="chore-list">
            {chores.map((chore) => {
              const manageable = canManage(data, chore);
              const Row = manageable ? "button" : "div";
              return (
              <Row type={manageable ? "button" : undefined} class="chore-list-row" key={chore.id} onClick={manageable ? () => onEdit(chore.id) : undefined}>
                <span class="chore-emoji small" aria-hidden="true">{chore.emoji}</span>
                <span class="chore-list-copy">
                  <span class="chore-list-name">{chore.name}{chore.private && <span class="private-mark" role="img" aria-label={t(lang, "today.private")}>🔒</span>}</span>
                  <span class="chore-list-summary">{scheduleSummary(lang, chore.schedule, chore.slots.map((slot) => slot.time))}</span>
                  {chore.pause && (
                    <span class="paused-badge">
                      {chore.pause.until === null
                        ? t(lang, "today.paused")
                        : t(lang, "today.pausedUntil", { date: shortDate(lang, chore.pause.until) })}
                    </span>
                  )}
                </span>
                {manageable && <ChevronRight />}
              </Row>
              );
            })}
          </div>
        )}

      <button type="button" class="primary-button chores-add" onClick={onAdd}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        {t(lang, "chores.add")}
      </button>
    </div>
  );
}
