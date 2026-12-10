import type { Server } from "bun";

type Client = {
  controller: ReadableStreamDefaultController<Uint8Array>;
  signal: AbortSignal;
  abort: () => void;
  memberId: number;
  familyId: number;
  deviceKey: string;
};

const encoder = new TextEncoder();

export function createEventHub(opts: { pingMs?: number } = {}) {
  const clients = new Set<Client>();
  let closed = false;

  function remove(client: Client, close: boolean): void {
    if (!clients.delete(client)) return;
    client.signal.removeEventListener("abort", client.abort);
    if (!close) return;
    try {
      client.controller.close();
    } catch {
      // The stream may already have been cancelled by the client.
    }
  }

  function write(client: Client, value: string): void {
    const desiredSize = client.controller.desiredSize;
    if (desiredSize !== null && desiredSize < -65_536) {
      remove(client, true);
      return;
    }
    try {
      client.controller.enqueue(encoder.encode(value));
    } catch {
      remove(client, true);
    }
  }

  function broadcast(value: string): void {
    for (const client of [...clients]) write(client, value);
  }

  const pingTimer = setInterval(
    () => broadcast(": ping\n\n"),
    opts.pingMs ?? 15_000,
  );

  return {
    response(request: Request, server: Server, memberId: number, familyId: number, deviceKey: string): Response {
      if (closed) return new Response("Service Unavailable", { status: 503 });
      server.timeout(request, 0);
      let client: Client;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const abort = () => remove(client, true);
          client = { controller, signal: request.signal, abort, memberId, familyId, deviceKey };
          clients.add(client);
          request.signal.addEventListener("abort", abort, { once: true });
          if (request.signal.aborted) {
            remove(client, true);
            return;
          }
          write(client, ": open\n\n");
        },
        cancel() {
          remove(client, false);
        },
      }, new ByteLengthQueuingStrategy({ highWaterMark: 0 }));
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "X-Accel-Buffering": "no",
        },
      });
    },

    /** Tells only this family's screens to refresh, or only one member's: one family never hears another. */
    emit(familyId: number, memberId?: number): void {
      for (const client of [...clients]) {
        if (client.familyId === familyId && (memberId === undefined || client.memberId === memberId)) {
          write(client, "event: changed\ndata: {}\n\n");
        }
      }
    },

    close(): void {
      closed = true;
      clearInterval(pingTimer);
      for (const client of [...clients]) remove(client, true);
    },

    closeMember(memberId: number): void {
      for (const client of [...clients]) {
        if (client.memberId === memberId) remove(client, true);
      }
    },

    /** A phone that joined again: its page reconnects with the new device. */
    closeDevice(deviceKey: string): void {
      for (const client of [...clients]) {
        if (client.deviceKey === deviceKey) remove(client, true);
      }
    },

    size(): number {
      return clients.size;
    },
  };
}
