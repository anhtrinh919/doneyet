import { describe, expect, test } from "bun:test";

import { colorName, dateLine, hm, ordinal, repeatLine, scheduleSummary, shortDate, slotLabel, t, type StringKey } from "../src/shared/i18n";

// 2026-09-27 is a Sunday: `new Date(Date.UTC(2026, 8, 27)).getUTCDay()` === 0.
// Verified independently before writing this test.

const ALL_KEYS: StringKey[] = [
  "join.whoAreYou", "join.pickLine", "join.notListed", "join.emptyTitle", "join.emptyLine",
  "join.addMyName", "join.addYourself", "join.yourName", "join.color", "join.emoji",
  "join.joinFamily", "join.back", "join.pickMyName",
  "start.title", "start.line", "start.familyName", "start.button", "start.usedTitle", "start.usedLine",
  "start.invalidTitle", "start.invalidLine", "start.closedTitle", "start.closedLine", "start.newFamily",
  "error.tooMany", "error.busy", "error.familyNameEmpty", "error.familyNameTooLong",
  "switch.title", "switch.joinLine", "switch.startLine", "switch.stay", "switch.switch",
  "error.memberNotFound", "error.nameEmpty", "error.nameTooLong", "error.nameTaken",
  "error.generic",
  "install.title", "install.iphoneLine", "install.androidLine", "install.step1",
  "install.step1Note", "install.step2", "install.step3", "install.step3Note",
  "install.notNow", "install.installApp", "install.androidFallback",
  "inAppBrowser.openSafariTitle", "inAppBrowser.openSafariLine",
  "inAppBrowser.openChromeTitle", "inAppBrowser.openChromeLine", "inAppBrowser.copyLink",
  "inAppBrowser.linkCopied",
  "today.title", "today.atTime", "today.saving",
  "today.notDone", "today.doneByName", "today.doneByYou", "today.flipBackToUndo",
  "today.dayLate", "today.daysLate", "today.muteChore", "today.unmuteChore",
  "today.pausedUntil", "today.paused", "today.emptyTitle", "today.emptyLine", "today.allTitle", "today.notDueToday",
  "toast.offlineTitle", "toast.offlineLine",
  "toast.alreadyDoneTitle", "toast.alreadyDoneLine", "alert.done", "alert.undone",
  "toast.mutedTitle", "toast.mutedLine", "toast.unmutedTitle", "toast.unmutedLine",
  "banner.alertsOffTitle", "banner.alertsOffLine", "banner.turnOn", "banner.installFirstTitle",
  "banner.installFirstLine", "banner.howToInstall",
  "settings.title", "settings.you", "settings.nameColorEmoji", "settings.edit",
  "settings.languageSection", "settings.tiengViet", "settings.english", "settings.alerts",
  "settings.alertsOnTitle", "settings.alertsOnLine", "settings.alertsOffTitle",
  "settings.alertsOffLine", "settings.alertsDeniedLine", "settings.alertsUnsupportedLine",
  "settings.alertsChoresLine", "settings.alertsForChore", "settings.editYouTitle", "settings.save",
  "settings.inviteSection", "settings.shareLink", "settings.shareLinkLine",
  "settings.shareMessage", "settings.manageSection", "settings.familyRow",
  "settings.familyRowLine", "settings.familyRowLineOne", "settings.choresRow", "settings.choresRowLine", "settings.choresRowLineOne",
  "family.count", "family.countOne", "family.owner", "family.manager", "family.actionsFor",
  "family.makeManager", "family.makeManagerLine", "family.removeManager",
  "family.removeManagerLine", "family.remove", "family.removeLine", "family.cancel",
  "family.confirmRemoveTitle", "family.confirmRemoveLine", "family.confirmRemoveButton",
  "family.linkSection", "family.resetTitle", "family.resetLine", "family.resetButton",
  "family.confirmResetTitle", "family.confirmResetLine", "family.confirmResetButton",
  "family.newLinkTitle", "family.newLinkLine", "family.shareNewLink",
  "family.newFamilySection", "family.inviteTitle", "family.inviteLine", "family.inviteButton",
  "family.requestsTitle", "family.requestRemove", "family.requestsWaiting", "family.requestSend", "family.requestSent", "family.requestSendFailed",
  "family.inviteReadyTitle", "family.inviteReadyLine", "family.shareInvite", "family.inviteMessage",
  "sample.waterPlants",
  "family.alertsOff", "family.alertsOffNote",
  "chores.add", "color.pink", "color.peach", "color.yellow", "color.green", "color.blue", "color.lavender", "color.sand", "chores.count", "chores.countOne", "chores.emptyTitle", "chores.emptyLine",
  "sched.everyDay", "sched.everyN", "sched.everyWeek", "sched.everyMonth", "sched.afterLastDone", "sched.unitDay", "sched.unitWeek", "sched.unitMonth", "sched.unitDayOne", "sched.unitWeekOne", "sched.unitMonthOne", "sched.monthlyOn", "sched.weekdaysShort", "sched.weekdaysLong", "sched.everyWeekdays", "sched.allDay",
  "editor.newTitle", "editor.editTitle", "editor.name", "editor.nameHint",
  "editor.emojiOwn", "editor.note", "editor.notePlaceholder", "editor.repeat",
  "editor.weekdays", "editor.everyN", "editor.fromLastDone", "editor.fromLastDoneLine", "editor.monthly", "editor.every", "editor.unit",
  "editor.countsFromToday", "editor.onDay", "editor.shortMonths", "editor.times",
  "editor.addTime", "editor.removeTime", "editor.marksStay", "editor.doneToday",
  "editor.pauseSection", "editor.activeTitle", "editor.activeLine", "editor.pause",
  "editor.pauseTitle", "editor.pauseLine", "editor.untilDate", "editor.untilDateLine",
  "editor.untilResume", "editor.untilResumeLine", "editor.pauseButton", "editor.backOn",
  "editor.backOnResume", "editor.resume", "editor.delete", "editor.confirmDeleteTitle",
  "editor.confirmDeleteLine", "editor.confirmDeleteButton",
  "error.choreNameEmpty", "error.noWeekday", "error.noTime", "error.noMonthDay", "error.choreNameTooLong",
  "error.noteTooLong", "error.timeDuplicate",
  "noAccess.title", "noAccess.line", "offline.title", "offline.line",
  "history.title", "history.yesterday", "history.all", "history.filterLabel",
  "history.notDone", "history.nothingDue", "history.loadingMore", "history.started",
  "history.emptyTitle", "history.emptyLine", "history.offlineLine", "history.retry",
  "alert.reminder", "alert.late", "alert.dayLate", "alert.daysLate", "alert.madeManager", "alert.unmadeManager", "alert.inviteRequest", "alert.signupsPaused", "alert.newFamily", "alert.inviteSent",
  "today.skipChore", "today.undoSkip", "today.skippedByYou", "today.skippedByName",
  "today.missedOnce", "today.missedTimes", "today.private",
  "toast.skippedTitle", "toast.skippedLine", "toast.unskippedTitle", "toast.unskippedLine", "toast.alreadySkippedTitle",
  "editor.onlyMe", "editor.onlyMeLine",
];

describe("i18n", () => {
  test("every key has a non-empty English and Vietnamese string", () => {
    for (const key of ALL_KEYS) {
      expect(t("en", key).length).toBeGreaterThan(0);
      expect(t("vi", key).length).toBeGreaterThan(0);
    }
  });

  test("singular counts use singular English copy", () => {
    expect(t("en", "family.countOne")).toBe("1 person");
    expect(t("en", "settings.familyRowLineOne")).toBe("1 person · roles and link");
    expect(t("en", "settings.choresRowLineOne")).toBe("1 chore · add, edit, pause");
    expect(t("en", "chores.countOne")).toBe("1 chore");
  });

  test("dateLine reads the date string's own weekday, not the local clock", () => {
    expect(dateLine("en", "2026-09-27")).toBe("Sunday, 27 September");
    expect(dateLine("vi", "2026-09-27")).toBe("Chủ nhật, 27 tháng 9");
    expect(dateLine("en", "2026-09-28")).toBe("Monday, 28 September");
    expect(dateLine("vi", "2026-09-28")).toBe("Thứ hai, 28 tháng 9");
  });

  test("phase 2 date and slot labels", () => {
    expect(slotLabel("en", "07:00")).toBe("7:00");
    expect(slotLabel("en", "19:05")).toBe("19:05");
    expect(slotLabel("vi", "00:30")).toBe("0:30");
    expect(slotLabel("en", null)).toBe("All\u00a0day");
    expect(slotLabel("vi", null)).toBe("Cả\u00a0ngày");
    expect(shortDate("en", "2026-10-05")).toBe("5 Oct");
    expect(shortDate("vi", "2026-10-05")).toBe("5/10");
  });

  test("English ordinals include teen exceptions", () => {
    for (const [n, expected] of [[1, "1st"], [2, "2nd"], [3, "3rd"], [4, "4th"],
      [11, "11th"], [12, "12th"], [13, "13th"], [21, "21st"], [22, "22nd"],
      [23, "23rd"], [31, "31st"]] as const) {
      expect(ordinal(n)).toBe(expected);
    }
  });

  test("schedule summaries use translated repeat words and compact times", () => {
    expect(scheduleSummary("en", { kind: "daily" }, ["07:00", "19:00"]))
      .toBe("Every day · 7:00, 19:00");
    const weekdays = { kind: "weekdays" as const, weekdays: [1, 3, 5] };
    expect(scheduleSummary("en", weekdays, ["09:00"]))
      .toBe("Every Mon, Wed, Fri · 9:00");
    expect(scheduleSummary("vi", weekdays, ["09:00"]))
      .toBe("Mỗi T2, T4, T6 · 9:00");
    const everyThreeDays = { kind: "everyN" as const, n: 3, unit: "day" as const, anchorDate: "2026-09-27", fromLastDone: false };
    expect(scheduleSummary("en", everyThreeDays, ["08:00"]))
      .toBe("Every 3 days · 8:00");
    expect(scheduleSummary("vi", everyThreeDays, ["08:00"]))
      .toBe("3 ngày một lần · 8:00");
    expect(scheduleSummary("en", { kind: "monthly", monthDays: [31] }, ["10:00"]))
      .toBe("Monthly on the 31st · 10:00");
    expect(scheduleSummary("vi", { kind: "monthly", monthDays: [1, 15] }, [null]))
      .toBe("Ngày 1, 15 hằng tháng · Cả\u00a0ngày");
    expect(scheduleSummary("vi", { kind: "monthly", monthDays: [31] }, ["10:00"]))
      .toBe("Ngày 31 hằng tháng · 10:00");
    expect(scheduleSummary("en", { ...everyThreeDays, n: 1 }, ["08:00"]))
      .toBe("Every day · 8:00");
  });

  test("repeatLine says how often a chore repeats, and nothing for an every-day chore", () => {
    const every = (n: number, unit: "day" | "week" | "month", fromLastDone = false) =>
      ({ kind: "everyN" as const, n, unit, anchorDate: "2026-09-27", fromLastDone });
    expect(repeatLine("en", every(14, "day"))).toBe("Every 14 days");
    expect(repeatLine("vi", every(14, "day"))).toBe("14 ngày một lần");
    expect(repeatLine("en", every(2, "week"))).toBe("Every 2 weeks");
    expect(repeatLine("vi", every(2, "week"))).toBe("2 tuần một lần");
    expect(repeatLine("en", every(1, "week"))).toBe("Every week");
    expect(repeatLine("vi", every(1, "week"))).toBe("Hằng tuần");
    expect(repeatLine("en", every(1, "month"))).toBe("Every month");
    expect(repeatLine("vi", every(1, "month"))).toBe("Hằng tháng");
    expect(repeatLine("en", every(3, "month"))).toBe("Every 3 months");
    expect(repeatLine("vi", every(3, "month"))).toBe("3 tháng một lần");
    expect(repeatLine("en", every(2, "week", true))).toBe("Every 2 weeks after last done");
    expect(repeatLine("vi", every(2, "week", true))).toBe("2 tuần sau lần làm trước");
    expect(repeatLine("en", every(1, "day", true))).toBe("Every day after last done");
    expect(repeatLine("vi", every(1, "day", true))).toBe("1 ngày sau lần làm trước");
    expect(repeatLine("en", { kind: "monthly", monthDays: [1, 15] })).toBe("Monthly on the 1st and 15th");
    expect(repeatLine("en", { kind: "monthly", monthDays: [1, 10, 20] })).toBe("Monthly on the 1st, 10th and 20th");
    expect(repeatLine("vi", { kind: "monthly", monthDays: [1, 15] })).toBe("Ngày 1, 15 hằng tháng");
    expect(repeatLine("en", { kind: "weekdays", weekdays: [2] })).toBe("Every Tuesday");
    expect(repeatLine("vi", { kind: "weekdays", weekdays: [2] })).toBe("Mỗi thứ Ba");
    expect(repeatLine("en", { kind: "weekdays", weekdays: [7] })).toBe("Every Sunday");
    expect(repeatLine("vi", { kind: "weekdays", weekdays: [7] })).toBe("Mỗi Chủ nhật");
    expect(repeatLine("en", { kind: "weekdays", weekdays: [1, 3, 5] })).toBe("Every Mon, Wed, Fri");
    expect(repeatLine("en", { kind: "monthly", monthDays: [10] })).toBe("Monthly on the 10th");
    expect(repeatLine("en", { kind: "monthly", monthDays: [1] })).toBe("Monthly on the 1st");
    expect(repeatLine("vi", { kind: "monthly", monthDays: [10] })).toBe("Ngày 10 hằng tháng");
    expect(repeatLine("en", { kind: "daily" })).toBeNull();
    expect(repeatLine("en", { kind: "weekdays", weekdays: [1, 2, 3, 4, 5, 6, 7] })).toBeNull();
    expect(repeatLine("en", every(1, "day"))).toBeNull();
    expect(repeatLine("en", { kind: "monthly", monthDays: Array.from({ length: 31 }, (_, i) => i + 1) })).toBeNull();
  });

  test("phase 2 alerts interpolate all fields in both languages", () => {
    const done = { emoji: "🐕", name: "Bình", chore: "Cho chó ăn", slot: "19:00", time: "19:05" };
    expect(t("en", "alert.done", done)).toBe("🐕 Bình did Cho chó ăn (19:00) at 19:05");
    expect(t("vi", "alert.done", done)).toBe("🐕 Bình đã làm Cho chó ăn (19:00) lúc 19:05");
    const undone = { name: "Anh", chore: "Cho chó ăn", slot: "7:00" };
    expect(t("en", "alert.undone", undone)).toBe("↩️ Anh undid Cho chó ăn (7:00)");
    expect(t("vi", "alert.undone", undone)).toBe("↩️ Anh đã hoàn tác Cho chó ăn (7:00)");
  });

  test("phase 3 reminder and history copy matches the approved English and Vietnamese text, starting with history.title", () => {
    const chore = "Cho chó ăn";
    const date = "28 September";
    const alert = { emoji: "🐕", chore, slot: "19:00" };
    const expected: Array<[StringKey, Record<string, string> | undefined, string, string]> = [
      ["history.title", undefined, "History", "Lịch sử"],
      ["today.dayLate", undefined, "1 day late", "Trễ 1 ngày"],
      ["today.daysLate", { n: "2" }, "2 days late", "Trễ 2 ngày"],
      ["today.muteChore", { chore }, "Mute alerts for Cho chó ăn", "Tắt thông báo cho Cho chó ăn"],
      ["today.unmuteChore", { chore }, "Turn on alerts for Cho chó ăn", "Bật thông báo cho Cho chó ăn"],
      ["toast.mutedTitle", undefined, "Muted for you", "Đã tắt thông báo cho bạn"],
      ["toast.mutedLine", { chore }, "No alerts about Cho chó ăn on your phones.", "Điện thoại của bạn sẽ không báo về Cho chó ăn."],
      ["toast.unmutedTitle", undefined, "Alerts on for you", "Đã bật thông báo cho bạn"],
      ["toast.unmutedLine", { chore }, "You hear about Cho chó ăn again.", "Bạn sẽ lại nhận thông báo về Cho chó ăn."],
      ["history.yesterday", undefined, "Yesterday", "Hôm qua"],
      ["history.all", undefined, "All", "Tất cả"],
      ["history.filterLabel", undefined, "Filter by chore", "Lọc theo việc"],
      ["history.notDone", undefined, "Nobody did it", "Không ai làm"],
      ["history.nothingDue", undefined, "Nothing was due", "Không có việc nào"],
      ["history.loadingMore", undefined, "Loading older days…", "Đang tải các ngày trước…"],
      ["history.started", { date }, "DoneYet started on 28 September", "Nhà mình bắt đầu dùng DoneYet từ 28 September"],
      ["history.emptyTitle", undefined, "No history yet", "Chưa có lịch sử"],
      ["history.emptyLine", undefined, "Past days show here from tomorrow.", "Từ ngày mai, các ngày đã qua sẽ hiện ở đây."],
      ["toast.offlineLine", undefined, "Check your internet, then try again.", "Kiểm tra mạng, rồi thử lại."],
      ["history.offlineLine", undefined, "Check your internet, then try again.", "Kiểm tra mạng, rồi thử lại."],
      ["history.retry", undefined, "Try again", "Thử lại"],
      ["settings.alertsOnLine", undefined, "You hear when a chore is due, done, or late.", "Bạn sẽ biết khi việc tới giờ, xong, hoặc bị trễ."],
      ["settings.alertsOffLine", undefined, "Turn on to hear when a chore is due, done, or late.", "Bật để biết khi việc tới giờ, xong, hoặc bị trễ."],
      ["settings.alertsChoresLine", undefined, "Alert by chore", "Thông báo theo việc"],
      ["alert.madeManager", undefined, "⭐ You are now a manager.", "⭐ Bạn đã được làm quản lý."],
      ["alert.unmadeManager", undefined, "You are no longer a manager.", "Bạn không còn là quản lý."],
      ["settings.alertsForChore", { chore }, "Alerts for Cho chó ăn", "Thông báo cho Cho chó ăn"],
      ["family.alertsOff", undefined, "Alerts off", "Thông báo đang tắt"],
      ["family.alertsOffNote", undefined, "🔕 None of their phones can get alerts.", "🔕 Không điện thoại nào của họ nhận được thông báo."],
      ["alert.reminder", alert, "⏰ Time for 🐕 Cho chó ăn (19:00)", "⏰ Đến giờ 🐕 Cho chó ăn (19:00)"],
      ["alert.late", alert, "⚠️ Still not done: 🐕 Cho chó ăn (19:00)", "⚠️ Vẫn chưa làm: 🐕 Cho chó ăn (19:00)"],
      ["alert.dayLate", alert, "⚠️ 🐕 Cho chó ăn (19:00) is 1 day late", "⚠️ 🐕 Cho chó ăn (19:00) đã trễ 1 ngày"],
      ["alert.daysLate", { ...alert, n: "2" }, "⚠️ 🐕 Cho chó ăn (19:00) is 2 days late", "⚠️ 🐕 Cho chó ăn (19:00) đã trễ 2 ngày"],
    ];

    for (const [key, vars, en, vi] of expected) {
      expect(t("en", key, vars)).toBe(en);
      expect(t("vi", key, vars)).toBe(vi);
    }
  });

  test("hm formats the family's own time, including the day boundary", () => {
    expect(hm(Date.UTC(2026, 8, 26, 17, 0), "Asia/Ho_Chi_Minh")).toBe("0:00");
    expect(hm(Date.UTC(2026, 8, 27, 0, 12), "Asia/Ho_Chi_Minh")).toBe("7:12");
    expect(hm(Date.UTC(2026, 8, 27, 12, 5), "Asia/Ho_Chi_Minh")).toBe("19:05");
    // 23:00 UTC is 19:00 in New York in summer (UTC-4) and 18:00 in winter (UTC-5).
    expect(hm(Date.UTC(2026, 8, 27, 23, 0), "America/New_York")).toBe("19:00");
    expect(hm(Date.UTC(2026, 11, 9, 23, 0), "America/New_York")).toBe("18:00");
  });

});

test("colorName gives each member colour a spoken name", () => {
  expect(colorName("en", "#F4C6D3")).toBe("Pink");
  expect(colorName("vi", "#BFD7F2")).toBe("Xanh dương");
  expect(colorName("en", "#000000")).toBe("#000000");
});

test("no word on any screen or alert names the app Toggle", async () => {
  const source = await Bun.file(new URL("../src/shared/i18n.ts", import.meta.url)).text();
  const words = source.split("\n").filter((line) => !line.trimStart().startsWith("//")).join("\n");
  expect(words).not.toContain("Toggle");
});
