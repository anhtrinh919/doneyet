import type { Database } from "bun:sqlite";
import webpush from "web-push";

import { clearDevicePush, deviceExists, getMember, inviterId, memberPushTargets, pushTargets } from "./db";
import { PUBLIC_URL, type Language, type Role } from "./shared/constants";
import { hm, slotLabel, t } from "./shared/i18n";

type SlotFacts = {
  date: string;
  slotId: number;
  choreId: number;
  choreName: string;
  choreEmoji: string;
  /** null for an all-day chore. */
  slotTime: string | null;
};

export type MarkEvent = SlotFacts & { kind: "done" | "undone"; memberId: number; markedAt: number };
export type PushEvent = MarkEvent | (SlotFacts & { kind: "reminder" | "late" })
  | (SlotFacts & { kind: "overdue"; days: number });

export type Pusher = {
  send(event: PushEvent): void;
  sendRole(memberId: number, role: Role): void;
  /** Alerts the first family's owner that a stranger asked for an invite, or, with `sent`, got their link by email. */
  sendInviteRequest(id: number, name: string, email: string, sent?: boolean): void;
  /** Alerts the first family's owner that open sign-up is paused: `count` families started in the last hour. */
  sendSignupsPaused(count: number): void;
  /** Alerts the first family's owner that a new family started, by sign-up or a new-family link. */
  sendNewFamily(name: string, memberId: number): void;
  idle(): Promise<void>;
  close(): void;
};

type WebPushDetails = {
  endpoint: string;
  method: string;
  headers: Record<string, string | number>;
  body: Buffer | null;
};

type WebPushModule = {
  generateRequestDetails(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: {
      vapidDetails: { subject: string; publicKey: string; privateKey: string };
      TTL: number;
      urgency: "high";
      topic: string;
      contentEncoding: "aes128gcm";
    },
  ): WebPushDetails;
};

type Delivery = {
  deviceId: number;
  choreId: number | null;
  endpoint: string;
  p256dh: string;
  auth: string;
  payload: string;
  topic: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
};

type Task = () => Promise<void>;

function bodyFor(
  language: Language,
  markerName: string,
  event: PushEvent,
  timeZone: string,
): string {
  const vars = { emoji: event.choreEmoji, name: markerName, chore: event.choreName, slot: slotLabel(language, event.slotTime) };
  switch (event.kind) {
    case "done":
      return t(language, "alert.done", { ...vars, time: hm(event.markedAt, timeZone) });
    case "undone":
      return t(language, "alert.undone", vars);
    case "reminder":
      return t(language, "alert.reminder", vars);
    case "late":
      return t(language, "alert.late", vars);
    case "overdue":
      return t(language, event.days === 1 ? "alert.dayLate" : "alert.daysLate", { ...vars, n: String(event.days) });
  }
}

/** Push services take only an https: or mailto: contact, so an http address (a self-hosted copy on its own network) uses the project's email. */
export function vapidSubject(publicUrl: string): string {
  return publicUrl.startsWith("https:") ? publicUrl : "mailto:hello@doneyet.me";
}

export function createPusher(opts: {
  db: Database;
  retryDelayMs?: number;
  timeoutMs?: number;
  log?: (msg: string) => void;
}): Pusher {
  const retryDelayMs = opts.retryDelayMs ?? 30_000;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const writeLog = opts.log ?? ((message: string) => console.error(message));
  const log = (message: string): void => {
    try {
      writeLog(message);
    } catch {
      // Logging must not turn an alert failure into a failed mark response.
    }
  };
  const requestBuilder = webpush as unknown as WebPushModule;
  const queue: Task[] = [];
  const retryTimers = new Set<ReturnType<typeof setTimeout>>();
  const versions = new Map<string, number>();
  const idleWaiters = new Set<() => void>();
  let running = false;
  let closed = false;

  function isIdle(): boolean {
    return !running && queue.length === 0 && retryTimers.size === 0;
  }

  function resolveIdle(): void {
    if (!isIdle()) return;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  }

  async function drain(): Promise<void> {
    if (running) return;
    running = true;
    try {
      while (queue.length > 0) {
        const task = queue.shift()!;
        try {
          await task();
        } catch (error) {
          log(`PUSH_TASK_FAILED ${String(error)}`);
        }
      }
    } finally {
      running = false;
      resolveIdle();
      if (queue.length > 0) void drain();
    }
  }

  function enqueue(task: Task): void {
    if (closed) return;
    queue.push(task);
    void drain();
  }

  function retryable(status: number): boolean {
    return status === 429 || (status >= 500 && status < 600);
  }

  function bumpVersion(event: PushEvent): { key: string; version: number } {
    const key = `${event.date}|${event.slotId}`;
    const version = (versions.get(key) ?? 0) + 1;
    versions.set(key, version);
    // ponytail: keys are never pruned (~15 a day until restart); prune by age if memory matters.

    return { key, version };
  }

  function scheduleRetry(delivery: Delivery, key: string, version: number): void {
    const timer = setTimeout(() => {
      retryTimers.delete(timer);
      if (closed) {
        resolveIdle();
        return;
      }
      enqueue(() => deliver(delivery, key, version, true));
    }, retryDelayMs);
    retryTimers.add(timer);
  }

  async function deliver(
    delivery: Delivery,
    key: string,
    version: number,
    isRetry: boolean,
  ): Promise<void> {
    if (closed) return;
    try {
      if (!deviceExists(opts.db, delivery.deviceId)) {
        log(`PUSH_RETRY_DROPPED gone ${delivery.endpoint}`);
        return;
      }
      // A chore can turn private or muted before a retry: send only to who would get it now.
      if (isRetry && delivery.choreId !== null
        && !pushTargets(opts.db, null, delivery.choreId).some(({ id }) => id === delivery.deviceId)) {
        log(`PUSH_RETRY_DROPPED unwanted ${delivery.endpoint}`);
        return;
      }
      if (isRetry && versions.get(key) !== version) {
        log(`PUSH_RETRY_DROPPED stale ${delivery.endpoint}`);
        return;
      }
      const details = requestBuilder.generateRequestDetails(
        {
          endpoint: delivery.endpoint,
          keys: { p256dh: delivery.p256dh, auth: delivery.auth },
        },
        delivery.payload,
        {
          vapidDetails: {
            subject: vapidSubject(PUBLIC_URL),
            publicKey: delivery.vapidPublicKey,
            privateKey: delivery.vapidPrivateKey,
          },
          TTL: 21_600,
          urgency: "high",
          topic: delivery.topic,
          contentEncoding: "aes128gcm",
        },
      );
      const response = await fetch(details.endpoint, {
        method: details.method,
        headers: details.headers as HeadersInit,
        body: details.body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const status = response.status;
      await response.body?.cancel();
      if (closed) return;
      if (status >= 200 && status < 300) return;
      if (status === 404 || status === 410) {
        if (!closed) {
          clearDevicePush(opts.db, delivery.deviceId, delivery.endpoint);
        }
        if (isRetry) {
          log(`PUSH_RETRY_FAILED ${status} ${delivery.endpoint}`);
        }
        return;
      }
      if (retryable(status) && !isRetry) {
        scheduleRetry(delivery, key, version);
        return;
      }
      if (isRetry) {
        log(`PUSH_RETRY_FAILED ${status} ${delivery.endpoint}`);
      } else {
        log(`PUSH_DROPPED ${status} ${delivery.endpoint}`);
      }
    } catch (error) {
      if (closed) return;
      if (!isRetry) {
        scheduleRetry(delivery, key, version);
        return;
      }
      log(`PUSH_RETRY_FAILED ${String(error)} ${delivery.endpoint}`);
    }
  }

  /** Alerts every phone of the first family's owner, each in its own language; never throws. */
  function alertOwner(topic: string, bodyFor: (language: Language) => string): void {
    if (closed) return;
    try {
      const ownerId = inviterId(opts.db);
      if (ownerId === null) return;
      const version = (versions.get(topic) ?? 0) + 1;
      versions.set(topic, version);
      for (const target of memberPushTargets(opts.db, ownerId)) {
        enqueue(() => deliver({
          deviceId: target.id,
          choreId: null,
          endpoint: target.pushEndpoint,
          p256dh: target.pushP256dh,
          auth: target.pushAuth,
          payload: JSON.stringify({ title: "DoneYet", body: bodyFor(target.language), tag: topic }),
          topic,
          vapidPublicKey: target.vapidPublicKey,
          vapidPrivateKey: target.vapidPrivateKey,
        }, topic, version, false));
      }
    } catch (error) {
      log(`PUSH_EVENT_DROPPED ${String(error)}`);
    }
  }

  return {
    send(event) {
      if (closed) return;
      try {
        const { key, version } = bumpVersion(event);
        const markerId = "memberId" in event ? event.memberId : null;
        const marker = markerId === null ? null : getMember(opts.db, markerId);
        if (markerId !== null && !marker) {
          log(`PUSH_EVENT_DROPPED missing member ${markerId}`);
          return;
        }
        const topic = `${event.date}-${event.slotId}`;
        for (const target of pushTargets(opts.db, markerId, event.choreId)) {
          const payload = JSON.stringify({
            title: "DoneYet",
            body: bodyFor(target.language, marker?.name ?? "", event, target.timeZone),
            tag: topic,
          });
          const delivery: Delivery = {
            deviceId: target.id,
            choreId: event.choreId,
            endpoint: target.pushEndpoint,
            p256dh: target.pushP256dh,
            auth: target.pushAuth,
            payload,
            topic,
            vapidPublicKey: target.vapidPublicKey,
            vapidPrivateKey: target.vapidPrivateKey,
          };
          enqueue(() => deliver(delivery, key, version, false));
        }
      } catch (error) {
        log(`PUSH_EVENT_DROPPED ${String(error)}`);
      }
    },
    sendRole(memberId, role) {
      if (closed) return;
      try {
        const key = `role|${memberId}`;
        const version = (versions.get(key) ?? 0) + 1;
        versions.set(key, version);
        const topic = `role-${memberId}`;
        for (const target of memberPushTargets(opts.db, memberId)) {
          const body = t(target.language, role === "manager" ? "alert.madeManager" : "alert.unmadeManager");
          enqueue(() => deliver({
            deviceId: target.id,
            choreId: null,
            endpoint: target.pushEndpoint,
            p256dh: target.pushP256dh,
            auth: target.pushAuth,
            payload: JSON.stringify({ title: "DoneYet", body, tag: topic }),
            topic,
            vapidPublicKey: target.vapidPublicKey,
            vapidPrivateKey: target.vapidPrivateKey,
          }, key, version, false));
        }
      } catch (error) {
        log(`PUSH_EVENT_DROPPED ${String(error)}`);
      }
    },
    sendInviteRequest(id, name, email, sent = false) {
      alertOwner(`invite-${id}`, (language) => t(language, sent ? "alert.inviteSent" : "alert.inviteRequest", { name, email }));
    },
    sendSignupsPaused(count) {
      alertOwner("signups-paused", (language) => t(language, "alert.signupsPaused", { n: String(count) }));
    },
    sendNewFamily(name, memberId) {
      alertOwner(`new-family-${memberId}`, (language) => t(language, "alert.newFamily", { name }));
    },
    idle() {
      if (isIdle()) return Promise.resolve();
      return new Promise<void>((resolve) => idleWaiters.add(resolve));
    },
    close() {
      if (closed) return;
      closed = true;
      queue.length = 0;
      for (const timer of retryTimers) clearTimeout(timer);
      retryTimers.clear();
      resolveIdle();
    },
  };
}
