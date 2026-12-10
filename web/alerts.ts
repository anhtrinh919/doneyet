import type { platform } from './platform';

export type AlertsState = 'on' | 'off-can-ask' | 'off-install-first' | 'off-denied' | 'off-unsupported';

export type NotifPermission = 'default' | 'granted' | 'denied' | null;

/** BR-70's test can't tell "browser has no Notification API" from "denied";
 * both should behave like "can't ask", so this reads null instead of
 * throwing when Notification doesn't exist at all. */
export function currentPermission(): NotifPermission {
  return typeof Notification !== 'undefined' ? Notification.permission : null;
}

/** display-mode: standalone covers installed PWAs generally; iOS Safari
 * (pre-manifest-driven display-mode support on older versions) also sets
 * navigator.standalone directly for the home-screen app. */
export function isStandalone(): boolean {
  const displayModeStandalone = window.matchMedia?.('(display-mode: standalone)').matches === true;
  const iosStandalone = (navigator as unknown as { standalone?: boolean }).standalone === true;
  return displayModeStandalone || iosStandalone;
}

export function alertsState(input: {
  supportsPush: boolean;
  permission: 'default' | 'granted' | 'denied' | null;
  alertsOn: boolean;
  plat: ReturnType<typeof platform>;
}): AlertsState {
  // BR-46: "On" needs both the server's subscription and the phone's permission.
  if (input.alertsOn && input.permission === 'granted') return 'on';

  if ((input.plat.os === 'iphone' || input.plat.os === 'ipad') && !input.plat.standalone) {
    return input.plat.iosVersion !== null && input.plat.iosVersion >= 16.4
      ? 'off-install-first'
      : 'off-unsupported';
  }

  if (!input.supportsPush) return 'off-unsupported';
  if (input.permission === 'denied') return 'off-denied';
  return 'off-can-ask';
}

export function bannerKind(
  state: AlertsState,
  permission: 'default' | 'granted' | 'denied' | null,
): 'turn-on' | 'install-first' | null {
  if (state === 'off-install-first') return 'install-first';
  if (state === 'off-can-ask' && permission === 'default') return 'turn-on';
  return null;
}

export async function turnOnAlerts(): Promise<'on' | 'denied' | 'failed'> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'denied';

  try {
    const registration = await navigator.serviceWorker.ready;
    const keyRes = await fetch('/api/push-key', { credentials: 'same-origin' });
    if (!keyRes.ok) return 'failed';
    const { vapidPublicKey } = await keyRes.json();
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource,
    });
    const json = subscription.toJSON();
    const putRes = await fetch('/api/devices/current/push-subscription', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys }),
    });
    return putRes.ok ? 'on' : 'failed';
  } catch {
    return 'failed';
  }
}

export async function resyncSubscription(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();

    if (!subscription) {
      const keyRes = await fetch('/api/push-key', { credentials: 'same-origin' });
      if (!keyRes.ok) return;
      const { vapidPublicKey } = await keyRes.json();
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource,
      });
    }

    const json = subscription.toJSON();
    await fetch('/api/devices/current/push-subscription', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys }),
    });
  } catch {
    // Re-sync is best effort; the next app open will try again.
  }
}

export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(b64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}
