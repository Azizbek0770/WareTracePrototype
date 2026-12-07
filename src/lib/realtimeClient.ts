import type { SystemEventItem } from '../domain/types';
import { getAuthToken } from './apiClient';

export type RealtimeConnectionState =
  | 'CONNECTING'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'DISCONNECTED';

export type RealtimeMessage =
  | {
      type: 'connection.established';
      warehouseId: string | null;
      transport: string;
      timestamp: string;
    }
  | {
      type: 'pong';
      timestamp: string;
    }
  | {
      type: 'subscription.updated';
      warehouseId: string | null;
      timestamp: string;
    }
  | {
      type: 'system.event';
      warehouseId: string | null;
      timestamp: string;
      event: SystemEventItem;
    }
  | {
      type: 'warehouse.updated';
      warehouseId: string | null;
      timestamp: string;
      reason: string;
      entities: string[];
      auditId?: string;
      findingId?: string;
    }
  | {
      type: 'mission.telemetry';
      warehouseId: string | null;
      timestamp: string;
      missionId: string;
      code?: string;
      robotId: string;
      state: string;
      travelDistanceMeters?: number;
      elapsedSeconds?: number;
      mastHeightMeters?: number;
    }
  | {
      type: 'notification.created' | 'notification.acknowledged';
      warehouseId: string | null;
      timestamp: string;
      notificationId: string;
    }
  | {
      type: 'knowledge.updated';
      warehouseId: string | null;
      timestamp: string;
      documentId: string;
      status: string;
    }
  | {
      type: 'demo.reset';
      warehouseId: string | null;
      timestamp: string;
      message: string;
    }
  | {
      type: 'amr.telemetry' | 'shuttle.telemetry';
      warehouseId: string | null;
      timestamp: string;
      data: Record<string, unknown>;
    };

function buildWsUrl(warehouseId: string | null): string {
  const explicitBase = (import.meta.env?.VITE_WS_BASE_URL as string | undefined)?.replace(/\/+$/, '');
  const path = warehouseId ? `/ws/warehouses/${encodeURIComponent(warehouseId)}` : '/ws/events';
  const token = getAuthToken();
  const query = token ? `?token=${encodeURIComponent(token)}` : '';
  if (explicitBase) {
    return `${explicitBase}${path}${query}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${path}${query}`;
}

export class WaretraceRealtimeClient {
  private ws: WebSocket | null = null;
  private warehouseId: string | null = null;
  private disposed = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private status: RealtimeConnectionState = 'DISCONNECTED';

  private statusListeners = new Set<(status: RealtimeConnectionState) => void>();
  private messageListeners = new Set<(msg: RealtimeMessage) => void>();

  public getStatus(): RealtimeConnectionState {
    return this.status;
  }

  public onStatus(listener: (status: RealtimeConnectionState) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.status);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  public onMessage(listener: (msg: RealtimeMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => {
      this.messageListeners.delete(listener);
    };
  }

  private setStatus(next: RealtimeConnectionState): void {
    this.status = next;
    this.statusListeners.forEach((fn) => fn(next));
  }

  public connect(warehouseId: string | null): void {
    this.disposed = false;
    if (this.ws && this.warehouseId === warehouseId && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.warehouseId = warehouseId;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendJson({ type: 'subscribe.warehouse', warehouseId });
      return;
    }
    this.openSocket();
  }

  public sendJson(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  public refreshAuth(): void {
    if (this.disposed || this.warehouseId === null) return;
    this.reconnectAttempt = 0;
    this.openSocket();
  }

  public disconnect(): void {
    this.disposed = true;
    this.clearTimers();
    if (this.ws) {
      this.ws.close(1000, 'Client disconnect');
      this.ws = null;
    }
    this.setStatus('DISCONNECTED');
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private openSocket(): void {
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }

    this.setStatus(this.reconnectAttempt > 0 ? 'RECONNECTING' : 'CONNECTING');
    const url = buildWsUrl(this.warehouseId);
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = socket;

    socket.onopen = () => {
      if (this.disposed || this.ws !== socket) return;
      this.reconnectAttempt = 0;
      this.setStatus('CONNECTED');
      this.pingTimer = window.setInterval(() => {
        this.sendJson({ type: 'ping' });
      }, 25000);
    };

    socket.onmessage = (ev) => {
      if (this.disposed || this.ws !== socket) return;
      try {
        const parsed = JSON.parse(String(ev.data)) as RealtimeMessage;
        this.messageListeners.forEach((fn) => fn(parsed));
      } catch {
        // ignore malformed frames
      }
    };

    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.clearTimers();
      if (!this.disposed) {
        this.scheduleReconnect();
      } else {
        this.setStatus('DISCONNECTED');
      }
    };

    socket.onerror = () => {
      // onclose handles reconnect cleanly
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed) return;
    this.setStatus('RECONNECTING');
    const delayMs = Math.min(8000, 1000 * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      if (!this.disposed) {
        this.openSocket();
      }
    }, delayMs);
  }
}

export const realtimeClient = new WaretraceRealtimeClient();
