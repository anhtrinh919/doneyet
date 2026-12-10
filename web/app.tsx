import "@fontsource/be-vietnam-pro/400.css";
import "@fontsource/be-vietnam-pro/500.css";
import "@fontsource/be-vietnam-pro/600.css";
import "@fontsource/be-vietnam-pro/700.css";
import "@fontsource/be-vietnam-pro/800.css";
import "@fontsource/be-vietnam-pro/900.css";
import "./styles.css";

import { render } from "preact";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

import { api } from "./api";
import { isStandalone, registerServiceWorker, resyncSubscription } from "./alerts";
import { createReplyOrder, LIVE_BACKOFF_START_MS, nextBackoff } from "./live";
import { platform } from "./platform";
import { Join, type JoinedMember, type JoinMember } from "./screens/Join";
import {
  guideKind,
  InstallGuide,
  shouldAutoShow,
  type GuideKind,
} from "./screens/InstallGuide";
import { NoAccess, AppMark } from "./screens/NoAccess";
import { Start, StartClosed, SwitchFamily, type ClosedReason } from "./screens/Start";
import { EditYou, Settings } from "./screens/Settings";
import { Today, type TodayData } from "./screens/Today";
import { Family } from "./screens/Family";
import { Developer } from "./screens/Developer";
import { canManage, Chores } from "./screens/Chores";
import { ChoreEditor } from "./screens/ChoreEditor";
import { History } from "./screens/History";
import { showToast, Toast } from "./toast";
import { t, type Lang } from "../src/shared/i18n";

type JoinScreen = { kind: "join"; familyKey: string; familyName: string; members: JoinMember[] };
type StartScreen = { kind: "start"; code: string | null };

type Screen =
  | { kind: "loading" }
  | JoinScreen
  | StartScreen
  | { kind: "start-closed"; reason: ClosedReason }
  | { kind: "switch"; data: TodayData; next: JoinScreen | StartScreen }
  | { kind: "today"; data: TodayData; all?: boolean }
  | { kind: "settings"; data: TodayData }
  | { kind: "edit-you"; data: TodayData }
  | { kind: "family"; data: TodayData }
  | { kind: "developer"; data: TodayData }
  | { kind: "chores"; data: TodayData }
  | { kind: "chore-editor"; data: TodayData; choreId: number | null; from: "today" | "chores"; all?: boolean }
  | { kind: "history"; data: TodayData }
  | { kind: "no-access" }
  | { kind: "offline" };

type DataScreen = Extract<Screen, { data: TodayData }>;

function isDataScreen(screen: Screen): screen is DataScreen {
  return screen.kind === "today" || screen.kind === "settings" || screen.kind === "edit-you"
    || screen.kind === "family" || screen.kind === "developer" || screen.kind === "chores" || screen.kind === "chore-editor"
    || screen.kind === "history";
}

function isInner(screen: Screen): screen is DataScreen {
  return isDataScreen(screen) && screen.kind !== "today";
}

function withData(screen: DataScreen, data: TodayData): DataScreen {
  if (screen.kind === "family" && data.me.role !== "manager") return { kind: "today", data };
  if (screen.kind === "developer" && !data.me.canInviteFamily) return { kind: "today", data };
  if (screen.kind === "chore-editor" && screen.choreId !== null) {
    const chore = data.chores.find(({ id }) => id === screen.choreId);
    // A deleted chore is left to the editor's own not-found handling.
    if (chore && !canManage(data, chore)) return leaveEditor(screen, data);
  }
  return { ...screen, data };
}

/** Back from the editor: to Chores, or to Today in the view (Today or All chores) it was opened from. */
function leaveEditor(screen: Extract<Screen, { kind: "chore-editor" }>, data = screen.data): DataScreen {
  return screen.from === "today" ? { kind: "today", data, all: screen.all } : { kind: "chores", data };
}

function preJoinLang(): Lang {
  return navigator.language.toLowerCase().startsWith("vi") ? "vi" : "en";
}

function joinKeyFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/join\/([^/]+)$/u);
  return match ? decodeURIComponent(match[1]!) : null;
}

function startCodeFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/start\/([^/]+)$/u);
  return match ? decodeURIComponent(match[1]!) : null;
}

/** /start, where anyone may start a family when this server allows it. */
function isOpenStartPath(pathname: string): boolean {
  return pathname === "/start";
}

async function fetchToday(): Promise<Screen> {
  const result = await api("GET", "/api/today");
  if (result.ok) return { kind: "today", data: result.data as TodayData };
  if ("network" in result) return { kind: "offline" };
  return { kind: "no-access" };
}

async function fetchJoinList(familyKey: string): Promise<Screen> {
  const result = await api("GET", `/api/families/${familyKey}/members`);
  if (result.ok) {
    const { familyName, members } = result.data as { familyName: string; members: JoinMember[] };
    return { kind: "join", familyKey, familyName, members };
  }
  if ("network" in result) return { kind: "offline" };
  return { kind: "no-access" };
}

function App() {
  const [screen, setScreen] = useState<Screen>({ kind: "loading" });
  const [order] = useState(createReplyOrder);
  const [editorKey, setEditorKey] = useState(0);
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const [langBeforeJoin] = useState<Lang>(preJoinLang);
  const [openGuide, setOpenGuide] = useState<GuideKind | null>(null);
  // Whether anyone may start a family here; null until the server says.
  const [openSignup, setOpenSignup] = useState<boolean | null>(null);

  function currentGuideKind(): GuideKind | null {
    const standalone = isStandalone();
    const plat = platform(navigator.userAgent, navigator.maxTouchPoints, standalone);
    return guideKind(plat, { standalone });
  }

  function showInstallGuide(): void {
    const kind = currentGuideKind();
    if (kind === null) return;
    localStorage.setItem("installGuideSeen", "true");
    setOpenGuide(kind);
  }

  const refetchToday = useCallback(async (): Promise<void> => {
    const stamp = order.next();
    const result = await api("GET", "/api/today");
    if (result.ok) {
      // A write landed while this GET was out: its data is older, so ask again.
      if (!order.accept(stamp)) return refetchToday();
      const data = result.data as TodayData;
      setScreen((current) => isDataScreen(current) ? withData(current, data) : current);
      return;
    }
    if ("network" in result) {
      const current = screenRef.current;
      if (isDataScreen(current)) {
        const lang = current.data.me.language;
        showToast(t(lang, "toast.offlineTitle"), t(lang, "toast.offlineLine"), "offline");
      }
      return;
    }
    if (result.error.code === "NO_ACCESS") {
      setScreen((current) => (isDataScreen(current) ? { kind: "no-access" } : current));
    }
  }, [order]);

  function applyWrite(update: (data: TodayData) => TodayData): void {
    order.accept(order.next());
    setScreen((s) => isDataScreen(s) ? withData(s, update(s.data)) : s);
  }

  async function boot(): Promise<Screen> {
    const joinKey = joinKeyFromPath(location.pathname);
    if (joinKey !== null) {
      const today = await fetchToday();
      // Its own family's link just opens Today; another family's asks first.
      const join = today.kind === "today" && today.data.familyKey === joinKey ? null : await fetchJoinList(joinKey);
      if (today.kind === "today" && join?.kind !== "join") {
        history.replaceState(null, "", "/app");
        setScreen(today);
        return today;
      }
      const next: Screen = today.kind === "today" && join?.kind === "join" ? { kind: "switch", data: today.data, next: join } : join!;
      setScreen(next);
      return next;
    }
    const startCode = startCodeFromPath(location.pathname);
    if (startCode !== null || isOpenStartPath(location.pathname)) {
      const next = await bootStart(startCode);
      setScreen(next);
      return next;
    }
    const today = await fetchToday();
    setScreen(today);
    return today;
  }

  async function bootStart(code: string | null): Promise<Screen> {
    if (code === null) {
      // /start: only when this server lets anyone start a family.
      const config = await api("GET", "/api/config");
      if (!config.ok) return { kind: "offline" };
      const open = (config.data as { openSignup: boolean }).openSignup;
      setOpenSignup(open);
      if (!open) return { kind: "start-closed", reason: "closed" };
    } else {
      const invite = await api("GET", `/api/invites/${encodeURIComponent(code)}`);
      if (!invite.ok) {
        if ("network" in invite) return { kind: "offline" };
        return { kind: "start-closed", reason: invite.status === 409 ? "used" : "invalid" };
      }
    }
    const today = await fetchToday();
    if (today.kind === "offline") return today;
    const start: StartScreen = { kind: "start", code };
    return today.kind === "today" ? { kind: "switch", data: today.data, next: start } : start;
  }

  // A used link or No access offers a new family only where sign-up is open; asked once, when one of them shows.
  const needsConfig = screen.kind === "no-access" || (screen.kind === "start-closed" && screen.reason !== "closed");
  useEffect(() => {
    if (!needsConfig || openSignup !== null) return;
    void api("GET", "/api/config").then((config) => {
      if (config.ok) setOpenSignup((config.data as { openSignup: boolean }).openSignup);
    });
  }, [needsConfig, openSignup]);

  useEffect(() => {
    void boot();
    registerServiceWorker();
  }, []);

  // BR-45: re-send the current subscription once per page load, so a
  // subscription the server cleared (expired endpoint) comes back. Only
  // once — not on every screen switch back to Today.
  const resyncedRef = useRef(false);
  useEffect(() => {
    if (screen.kind !== "today" || resyncedRef.current) return;
    resyncedRef.current = true;
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      resyncSubscription();
    }
  }, [screen.kind]);

  const keepsLiveStream = isDataScreen(screen);
  useEffect(() => {
    if (!keepsLiveStream) return;

    let stream: EventSource | null = null;
    let backoff = LIVE_BACKOFF_START_MS;
    let reopenTimer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;

    function close(): void {
      if (reopenTimer !== null) {
        clearTimeout(reopenTimer);
        reopenTimer = null;
      }
      stream?.close();
      stream = null;
    }

    function open(): void {
      if (stopped || document.visibilityState === "hidden" || stream !== null) return;

      const source = new EventSource("/api/events");
      stream = source;
      source.addEventListener("open", () => {
        if (source !== stream) return;
        backoff = LIVE_BACKOFF_START_MS;
        void refetchToday();
      });
      source.addEventListener("changed", () => {
        if (source !== stream) return;
        void refetchToday();
      });
      source.addEventListener("error", () => {
        if (source !== stream || source.readyState !== EventSource.CLOSED) return;

        source.close();
        stream = null;
        void refetchToday().then(() => {
          if (stopped || document.visibilityState === "hidden" || stream !== null) return;
          const wait = backoff;
          backoff = nextBackoff(backoff);
          reopenTimer = setTimeout(() => {
            reopenTimer = null;
            open();
          }, wait);
        });
      });
    }

    function onVisibility(): void {
      close();
      if (document.visibilityState === "visible") {
        backoff = LIVE_BACKOFF_START_MS;
        open();
      }
    }

    open();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisibility);
      close();
    };
  }, [keepsLiveStream, refetchToday]);

  useEffect(() => {
    if (screen.kind !== "offline") return;

    let backoff = LIVE_BACKOFF_START_MS;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retrying = false;
    let stopped = false;

    function scheduleRetry(): void {
      if (retryTimer !== null) clearTimeout(retryTimer);
      const wait = backoff;
      backoff = nextBackoff(backoff);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void retry();
      }, wait);
    }

    async function retry(): Promise<void> {
      if (stopped || retrying) return;
      retrying = true;
      const next = await boot();
      retrying = false;
      if (!stopped && next.kind === "offline") scheduleRetry();
    }

    function retryNow(): void {
      if (stopped || retrying) return;
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      void retry();
    }

    scheduleRetry();
    window.addEventListener("online", retryNow);
    document.addEventListener("visibilitychange", retryNow);
    return () => {
      stopped = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
      window.removeEventListener("online", retryNow);
      document.removeEventListener("visibilitychange", retryNow);
    };
  }, [screen.kind]);

  const lang = isDataScreen(screen) ? screen.data.me.language : langBeforeJoin;

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  // The phone's Back button: one history step per visit to an inner screen, which returns to Today.
  // Leaving inner screens in-app (to Today, or to No access) drops that step; until it lands, the next screen waits to push its own.
  const dropping = useRef(false);

  useLayoutEffect(() => {
    if (dropping.current) return;
    if (isInner(screen) && !history.state?.inner) history.pushState({ inner: true }, "");
    if (!isInner(screen) && history.state?.inner) {
      dropping.current = true;
      history.back();
    }
  }, [screen.kind]);

  useEffect(() => {
    const onPop = () => {
      if (dropping.current) {
        dropping.current = false;
        if (isInner(screenRef.current)) history.pushState({ inner: true }, "");
        return;
      }
      setScreen((current) => isInner(current) ? { kind: "today", data: current.data, all: current.kind === "chore-editor" && current.all } : current);
    };
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);

  async function afterJoin(_member: JoinedMember): Promise<void> {
    history.replaceState(null, "", "/app");
    const nextScreen = await fetchToday();
    setScreen(nextScreen);
    if (nextScreen.kind !== "today") return;

    const kind = currentGuideKind();
    const seen = localStorage.getItem("installGuideSeen") !== null;
    if (shouldAutoShow(kind, seen)) showInstallGuide();
  }

  const guideData = isDataScreen(screen) ? screen.data : null;

  return (
    <>
      {screen.kind === "loading" && (
        <div class="screen screen-center">
          <div class="app-icon" aria-hidden="true">
            <AppMark />
          </div>
        </div>
      )}
      {screen.kind === "switch" && (
        <SwitchFamily
          lang={screen.data.me.language}
          from={screen.data.familyName}
          to={screen.next.kind === "join" ? screen.next.familyName : null}
          onStay={() => {
            history.replaceState(null, "", "/app");
            setScreen({ kind: "today", data: screen.data });
          }}
          onSwitch={() => setScreen(screen.next)}
        />
      )}
      {screen.kind === "start" && (
        <Start
          lang={langBeforeJoin}
          code={screen.code}
          onJoined={afterJoin}
          onClosed={(reason) => setScreen({ kind: "start-closed", reason })}
        />
      )}
      {screen.kind === "start-closed" && <StartClosed lang={langBeforeJoin} reason={screen.reason} openSignup={openSignup === true} />}
      {screen.kind === "join" && (
        <Join
          lang={langBeforeJoin}
          familyKey={screen.familyKey}
          familyName={screen.familyName}
          members={screen.members}
          onMembersChanged={(members) => setScreen({ ...screen, members })}
          onJoined={afterJoin}
        />
      )}
      {/* Apply write replies to the current data without changing the user's screen. */}
      {screen.kind === "today" && (
        <Today
          data={screen.data}
          all={screen.all}
          onWrite={applyWrite}
          onRefetch={refetchToday}
          onNoAccess={() => setScreen({ kind: "no-access" })}
          onOpenSettings={() => setScreen({ kind: "settings", data: screen.data })}
          onOpenInstallGuide={showInstallGuide}
          onAddChore={(all) => setScreen({ kind: "chore-editor", data: screen.data, choreId: null, from: "today", all })}
          onEditChore={(choreId, all) => setScreen({ kind: "chore-editor", data: screen.data, choreId, from: "today", all })}
          onOpenHistory={() => setScreen({ kind: "history", data: screen.data })}
        />
      )}
      {screen.kind === "settings" && (
        <Settings
          data={screen.data}
          onWrite={applyWrite}
          onRefetch={refetchToday}
          onNoAccess={() => setScreen({ kind: "no-access" })}
          onBack={() => setScreen({ kind: "today", data: screen.data })}
          onEdit={() => setScreen({ kind: "edit-you", data: screen.data })}
          onOpenFamily={() => setScreen({ kind: "family", data: screen.data })}
          onOpenChores={() => setScreen({ kind: "chores", data: screen.data })}
          onOpenDeveloper={() => setScreen({ kind: "developer", data: screen.data })}
          onOpenInstallGuide={showInstallGuide}
        />
      )}
      {screen.kind === "edit-you" && (
        <EditYou
          data={screen.data}
          onNoAccess={() => setScreen({ kind: "no-access" })}
          onBack={() => setScreen((current) => current.kind === "edit-you" ? { kind: "settings", data: current.data } : current)}
          onWrite={applyWrite}
        />
      )}
      {screen.kind === "family" && (
        <Family
          data={screen.data}
          onBack={() => setScreen((current) => current.kind === "family" ? { kind: "settings", data: current.data } : current)}
          onRefetch={refetchToday}
          onNoAccess={() => setScreen({ kind: "no-access" })}
          onManagerDenied={() => setScreen((current) => isDataScreen(current) ? { kind: "today", data: current.data } : current)}
        />
      )}
      {screen.kind === "developer" && (
        <Developer
          data={screen.data}
          onBack={() => setScreen((current) => current.kind === "developer" ? { kind: "settings", data: current.data } : current)}
          onNoAccess={() => setScreen({ kind: "no-access" })}
        />
      )}
      {screen.kind === "chores" && (
        <Chores
          data={screen.data}
          onBack={() => setScreen((current) => current.kind === "chores" ? { kind: "settings", data: current.data } : current)}
          onAdd={() => setScreen((current) => current.kind === "chores" ? { kind: "chore-editor", data: current.data, choreId: null, from: "chores" } : current)}
          onEdit={(choreId) => setScreen((current) => current.kind === "chores" ? { kind: "chore-editor", data: current.data, choreId, from: "chores" } : current)}
        />
      )}
      {screen.kind === "chore-editor" && (
        <ChoreEditor
          key={`${screen.choreId}:${editorKey}`}
          data={screen.data}
          choreId={screen.choreId}
          backTo={screen.from === "today" && screen.all ? "all" : screen.from}
          onRefetch={refetchToday}
          onNoAccess={() => setScreen({ kind: "no-access" })}
          onManagerDenied={() => setScreen((current) => current.kind === "chore-editor" ? leaveEditor(current) : current)}
          onBack={() => setScreen((current) => current.kind === "chore-editor" ? leaveEditor(current) : current)}
          onSlotNotFound={() => setEditorKey((current) => current + 1)}
        />
      )}
      {screen.kind === "history" && (
        <History
          data={screen.data}
          onBack={() => setScreen((current) => current.kind === "history" ? { kind: "today", data: current.data } : current)}
          onNoAccess={() => setScreen({ kind: "no-access" })}
        />
      )}
      {screen.kind === "no-access" && <NoAccess lang={langBeforeJoin} kind="no-access" openSignup={openSignup === true} />}
      {screen.kind === "offline" && <NoAccess lang={langBeforeJoin} kind="offline" />}
      {openGuide && guideData && (
        <InstallGuide
          kind={openGuide}
          lang={guideData.me.language}
          familyKey={guideData.familyKey}
          onClose={() => setOpenGuide(null)}
        />
      )}
      <Toast />
    </>
  );
}

render(<App />, document.getElementById("app")!);
