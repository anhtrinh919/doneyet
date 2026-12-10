import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import crypto from 'node:crypto';
import type { Page } from '@playwright/test';

/**
 * A fake Web Push service on 127.0.0.1. It plays the role of the endpoint a
 * real push service (FCM, Mozilla's autopush, ...) exposes: the product
 * POSTs an encrypted aes128gcm body to it, we answer 201 like the contract
 * says a push service does, and we decrypt the body (RFC 8291 key
 * derivation over RFC 8188 aes128gcm content coding) so the test can assert
 * on the plaintext `{ title, body, tag }`.
 */

export interface DecryptedPush {
  title: string;
  body: string;
  tag: string;
}

export interface RecordedPush {
  headers: IncomingMessage['headers'];
  payload: DecryptedPush;
  receivedAt: number;
}

function base64url(buf: Uint8Array): string {
  return Buffer.from(buf).toString('base64url');
}

function hmac(key: Buffer, data: Buffer): Buffer {
  return crypto.createHmac('sha256', key).update(data).digest();
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

export class PushInbox {
  private server!: Server;
  private messages: RecordedPush[] = [];
  private receiverPrivateKey!: CryptoKey;
  private receiverPublicKeyRaw!: Buffer;
  private authSecret!: Buffer;
  private port = 0;

  private constructor() {}

  static async start(): Promise<PushInbox> {
    const inbox = new PushInbox();
    const keyPair = await crypto.webcrypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits'],
    );
    inbox.receiverPrivateKey = keyPair.privateKey as CryptoKey;
    inbox.receiverPublicKeyRaw = Buffer.from(
      await crypto.webcrypto.subtle.exportKey('raw', keyPair.publicKey as CryptoKey),
    );
    inbox.authSecret = Buffer.from(crypto.webcrypto.getRandomValues(new Uint8Array(16)));

    await new Promise<void>((resolve) => {
      inbox.server = createServer((req, res) => inbox.handle(req, res));
      inbox.server.listen(0, '127.0.0.1', resolve);
    });
    const address = inbox.server.address();
    if (address && typeof address === 'object') inbox.port = address.port;
    return inbox;
  }

  /** Base64url of the receiver's raw P-256 public key — this is the subscription's `p256dh`. */
  get p256dhB64url(): string {
    return base64url(this.receiverPublicKeyRaw);
  }

  /** Base64url of the 16-byte shared auth secret — this is the subscription's `auth`. */
  get authB64url(): string {
    return base64url(this.authSecret);
  }

  /** A distinct endpoint URL per device, so recorded pushes can be told apart by device. */
  endpoint(deviceId: string): string {
    return `http://127.0.0.1:${this.port}/push/${encodeURIComponent(deviceId)}`;
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    try {
      const body = await readBody(req);
      const payload = await this.decrypt(body);
      this.messages.push({ headers: req.headers, payload, receivedAt: Date.now() });
    } catch (err) {
      // Recorded (not thrown) so a test asserting "nobody was pushed to" can
      // still tell an undecryptable body apart from true silence.
      this.messages.push({
        headers: req.headers,
        payload: { title: '', body: `<undecryptable: ${String(err)}>`, tag: '' },
        receivedAt: Date.now(),
      });
    }
    res.statusCode = 201;
    res.end();
  }

  private async decrypt(body: Buffer): Promise<DecryptedPush> {
    // RFC 8188 aes128gcm header: salt(16) | rs(4) | idlen(1) | keyid(idlen)
    const salt = body.subarray(0, 16);
    const idlen = body.readUInt8(20);
    const senderPublicKeyRaw = body.subarray(21, 21 + idlen);
    const ciphertext = body.subarray(21 + idlen);

    const senderPublicKey = await crypto.webcrypto.subtle.importKey(
      'raw',
      senderPublicKeyRaw,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    );
    const ecdhSecret = Buffer.from(
      await crypto.webcrypto.subtle.deriveBits(
        { name: 'ECDH', public: senderPublicKey },
        this.receiverPrivateKey,
        256,
      ),
    );

    // RFC 8291 §3.4 — derive the aes128gcm IKM from the ECDH secret and auth secret.
    const prkKey = hmac(this.authSecret, ecdhSecret);
    const keyInfo = Buffer.concat([
      Buffer.from('WebPush: info\0'),
      this.receiverPublicKeyRaw,
      senderPublicKeyRaw,
    ]);
    const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([0x01])])).subarray(0, 32);

    // RFC 8188 §2.1 — single record (sequence 0), so the nonce needs no XOR.
    const prk = hmac(salt, ikm);
    const cek = hmac(
      prk,
      Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([0x01])]),
    ).subarray(0, 16);
    const nonce = hmac(
      prk,
      Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([0x01])]),
    ).subarray(0, 12);

    const tag = ciphertext.subarray(ciphertext.length - 16);
    const encrypted = ciphertext.subarray(0, ciphertext.length - 16);
    const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
    decipher.setAuthTag(tag);
    const padded = Buffer.concat([decipher.update(encrypted), decipher.final()]);

    // RFC 8188 padding: content || delimiter(0x02, last record) || zero padding.
    let end = padded.length;
    while (end > 0 && padded[end - 1] === 0x00) end -= 1;
    const plaintext = padded.subarray(0, end - 1);

    return JSON.parse(plaintext.toString('utf8'));
  }

  async waitForMessage(
    predicate: (m: RecordedPush) => boolean,
    timeoutMs = 8000,
  ): Promise<RecordedPush> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.messages.find(predicate);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(
      `no matching push arrived within ${timeoutMs}ms. Received: ${JSON.stringify(this.messages)}`,
    );
  }

  async assertNoMessage(predicate: (m: RecordedPush) => boolean, quietMs = 2000): Promise<void> {
    await new Promise((r) => setTimeout(r, quietMs));
    const found = this.messages.find(predicate);
    if (found) {
      throw new Error(`expected no matching push, but got one: ${JSON.stringify(found)}`);
    }
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

/**
 * Registers this device's subscription with the inbox from the page's own
 * context (so it rides on the device's `toggle_device` cookie), exactly as
 * `PUT /api/devices/current/push-subscription` expects.
 */
export async function registerPushSubscription(
  page: Page,
  inbox: PushInbox,
  deviceId: string,
): Promise<void> {
  const result = await page.evaluate(
    async ([endpoint, p256dh, auth]) => {
      const res = await fetch('/api/devices/current/push-subscription', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ endpoint, keys: { p256dh, auth } }),
      });
      return { ok: res.ok, status: res.status };
    },
    [inbox.endpoint(deviceId), inbox.p256dhB64url, inbox.authB64url] as [string, string, string],
  );
  if (!result.ok) {
    throw new Error(`push-subscription registration failed: ${result.status}`);
  }
}

/**
 * Patches `PushManager.prototype.subscribe` to resolve with a subscription
 * pointed at this inbox, so the "turn on alerts" flow (BR-44) exercises the
 * product's own code without depending on a real browser push service being
 * reachable from a sandboxed test run. Call before the first navigation
 * (e.g. before `joinAsNewMember`), since it only affects future page loads.
 */
export async function stubPushManagerSubscribe(
  page: Page,
  inbox: PushInbox,
  deviceId: string,
): Promise<void> {
  await page.addInitScript(
    ([endpoint, p256dh, auth]) => {
      function b64urlToBuffer(b64url: string): ArrayBuffer {
        const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
        const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
        const bin = atob(b64 + pad);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        return bytes.buffer;
      }
      const fakeSubscription = {
        endpoint,
        expirationTime: null,
        getKey(name: string) {
          if (name === 'p256dh') return b64urlToBuffer(p256dh);
          if (name === 'auth') return b64urlToBuffer(auth);
          return null;
        },
        toJSON() {
          return { endpoint, keys: { p256dh, auth } };
        },
        unsubscribe: async () => true,
      };
      const patch = () => {
        const pm = (window as unknown as { PushManager?: { prototype: Record<string, unknown> } })
          .PushManager;
        if (pm?.prototype) {
          pm.prototype.subscribe = async () => fakeSubscription;
        }
      };
      patch();
    },
    [inbox.endpoint(deviceId), inbox.p256dhB64url, inbox.authB64url] as [string, string, string],
  );
}
