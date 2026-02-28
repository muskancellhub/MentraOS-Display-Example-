import { AppServer, AppSession, ViewType } from '@mentra/sdk';
import { WebSocket, WebSocketServer } from 'ws';

const PACKAGE_NAME = process.env.PACKAGE_NAME ?? (() => { throw new Error('PACKAGE_NAME is not set in .env file'); })();
const MENTRAOS_API_KEY = process.env.MENTRAOS_API_KEY ?? (() => { throw new Error('MENTRAOS_API_KEY is not set in .env file'); })();
const PORT = parseInt(process.env.PORT || '8080', 10);
const BRIDGE_PORT = parseInt(process.env.BRIDGE_PORT || '8787', 10);

// SDK compatibility workaround:
// Mentra cloud can emit "device_state_update" before the installed SDK understands it.
// Swallow this message type so sessions remain stable until SDK support lands.
const appSessionPrototype = AppSession.prototype as unknown as {
  handleMessage?: (message: unknown) => void;
};
if (typeof appSessionPrototype.handleMessage === 'function') {
  const originalHandleMessage = appSessionPrototype.handleMessage;
  appSessionPrototype.handleMessage = function patchedHandleMessage(this: unknown, message: unknown): void {
    if (
      message &&
      typeof message === 'object' &&
      'type' in message &&
      (message as { type?: unknown }).type === 'device_state_update'
    ) {
      return;
    }
    originalHandleMessage.call(this, message);
  };
}

type GamePhase = 'disconnected' | 'lobby' | 'submit' | 'watch' | 'vote' | 'results' | 'final';

type BridgeEventType =
  | 'status_update'
  | 'score_update'
  | 'leaderboard_update'
  | 'toast'
  | 'connection_state'
  | 'heartbeat';

interface BridgeEventEnvelope {
  sessionId?: string;
  playerId?: string;
  eventSeq?: number;
  ts?: string;
  type: BridgeEventType | string;
  payload?: Record<string, unknown>;
}

interface LeaderboardEntry {
  playerId?: string;
  name: string;
  score: number;
  rank: number;
  isSelf?: boolean;
}

interface HudState {
  phase: GamePhase;
  secondsRemaining?: number;
  points: number;
  rank?: number;
  pointsDelta?: number;
  connected: boolean;
  lobbyPlayers?: number;
  lobbyCapacity?: number;
  leaderboard: LeaderboardEntry[];
  lastBridgeEventAt: number;
  toast?: {
    text: string;
    expiresAt: number;
  };
}

class HudController {
  private readonly state: HudState = {
    phase: 'disconnected',
    points: 0,
    connected: false,
    leaderboard: [],
    lastBridgeEventAt: 0,
  };

  private ticker?: NodeJS.Timeout;
  private lastRendered = '';
  private renderFailures = 0;

  constructor(
    private readonly session: AppSession,
    private readonly sessionId: string,
    private readonly userId: string,
  ) {}

  start(): void {
    this.render(true);
    this.ticker = setInterval(() => this.tick(), 1000);
  }

  stop(): void {
    if (this.ticker) {
      clearInterval(this.ticker);
      this.ticker = undefined;
    }
  }

  applyEvent(event: BridgeEventEnvelope): void {
    this.state.lastBridgeEventAt = Date.now();

    const payload = event.payload ?? {};
    switch (event.type) {
      case 'status_update':
        this.applyStatusPayload(payload);
        break;
      case 'score_update':
      case 'leaderboard_update':
        this.applyScorePayload(payload);
        break;
      case 'toast':
        this.applyToast(payload);
        break;
      case 'connection_state':
        this.applyConnectionPayload(payload);
        break;
      case 'heartbeat':
        break;
      default:
        console.warn(`[bridge] Unsupported event type "${event.type}" for session ${this.sessionId}`);
    }

    this.render();
  }

  private tick(): void {
    if ((this.state.phase === 'submit' || this.state.phase === 'vote') && typeof this.state.secondsRemaining === 'number') {
      this.state.secondsRemaining = Math.max(0, this.state.secondsRemaining - 1);
    }

    if (this.state.toast && Date.now() >= this.state.toast.expiresAt) {
      this.state.toast = undefined;
    }

    this.render();
  }

  private applyStatusPayload(payload: Record<string, unknown>): void {
    this.state.phase = this.parsePhase(payload.phase);
    this.state.secondsRemaining = this.readNumber(payload.secondsRemaining, payload.timeRemainingSec, payload.timeLeftSec);
    this.state.points = this.readNumber(payload.points, payload.score) ?? this.state.points;
    this.state.rank = this.readNumber(payload.rank, payload.position);
    this.state.pointsDelta = this.readNumber(payload.pointsDelta, payload.delta);
    this.state.lobbyPlayers = this.readNumber(payload.playersInLobby, payload.players);
    this.state.lobbyCapacity = this.readNumber(payload.lobbyCapacity, payload.maxPlayers, payload.capacity);
    this.state.connected = this.readBoolean(payload.connected) ?? true;
    this.state.leaderboard = this.parseLeaderboard(payload.leaderboard);

    if (typeof payload.toast === 'string' && payload.toast.trim()) {
      this.state.toast = {
        text: payload.toast.trim(),
        expiresAt: Date.now() + 2000,
      };
    }
  }

  private applyScorePayload(payload: Record<string, unknown>): void {
    this.state.points = this.readNumber(payload.points, payload.score) ?? this.state.points;
    this.state.rank = this.readNumber(payload.rank, payload.position, payload.currentRank) ?? this.state.rank;
    this.state.pointsDelta = this.readNumber(payload.pointsDelta, payload.delta);

    const leaderboard = this.parseLeaderboard(payload.leaderboard);
    if (leaderboard.length > 0) {
      this.state.leaderboard = leaderboard;
    }
  }

  private applyConnectionPayload(payload: Record<string, unknown>): void {
    this.state.connected = this.readBoolean(payload.connected) ?? false;
    if (!this.state.connected) {
      this.state.phase = 'disconnected';
    }

    if (typeof payload.message === 'string' && payload.message.trim()) {
      this.state.toast = {
        text: payload.message.trim(),
        expiresAt: Date.now() + 2000,
      };
    }
  }

  private applyToast(payload: Record<string, unknown>): void {
    const text = typeof payload.message === 'string' ? payload.message.trim() : '';
    if (!text) {
      return;
    }

    const requestedDuration = this.readNumber(payload.durationMs);
    const durationMs = Math.min(2500, Math.max(1500, requestedDuration ?? 2000));
    this.state.toast = {
      text,
      expiresAt: Date.now() + durationMs,
    };
  }

  private render(force = false): void {
    const frame = this.buildFrame();
    if (!force && frame === this.lastRendered) {
      return;
    }

    this.lastRendered = frame;
    try {
      this.session.layouts.showTextWall(frame, {
        view: ViewType.MAIN,
      });
      this.renderFailures = 0;
    } catch (error) {
      this.renderFailures += 1;
      console.error(`[hud] Failed to render for session ${this.sessionId}:`, error);
      if (this.renderFailures >= 3) {
        this.stop();
      }
    }
  }

  private buildFrame(): string {
    const lines: string[] = [this.buildPrimaryLine(), this.buildSecondaryLine()];
    const tertiary = this.buildTertiaryLine();
    if (tertiary) {
      lines.push(tertiary);
    }
    return lines.join('\n');
  }

  private buildPrimaryLine(): string {
    if (!this.state.connected || this.state.phase === 'disconnected') {
      return 'OFFLINE';
    }

    const sec = this.state.secondsRemaining ?? 0;
    switch (this.state.phase) {
      case 'lobby':
        return 'LOBBY';
      case 'submit':
        return `SUBMIT • ${sec}s`;
      case 'watch':
        return 'WATCH';
      case 'vote':
        return `VOTE • ${sec}s`;
      case 'results':
        return 'RESULTS';
      case 'final':
        return 'FINAL';
      default:
        return 'OFFLINE';
    }
  }

  private buildSecondaryLine(): string {
    if (!this.state.connected || this.state.phase === 'disconnected') {
      return 'Reconnecting...';
    }

    if (this.state.phase === 'lobby') {
      const players = this.state.lobbyPlayers ?? 0;
      const cap = this.state.lobbyCapacity ?? 0;
      return cap > 0 ? `Players: ${players}/${cap}` : `Players: ${players}`;
    }

    if (this.state.phase === 'results' && typeof this.state.pointsDelta === 'number') {
      const sign = this.state.pointsDelta >= 0 ? '+' : '';
      return `${sign}${this.state.pointsDelta} PTS`;
    }

    if (this.state.phase === 'final') {
      const rank = this.state.rank ? `#${this.state.rank}` : '--';
      return `RANK ${rank} • ${this.state.points} PTS`;
    }

    const rank = this.state.rank ? `#${this.state.rank}` : '--';
    return `PTS: ${this.state.points}   RANK: ${rank}`;
  }

  private buildTertiaryLine(): string | undefined {
    if (this.state.toast) {
      return this.state.toast.text;
    }

    const isGameActive =
      this.state.phase === 'submit' ||
      this.state.phase === 'watch' ||
      this.state.phase === 'vote' ||
      this.state.phase === 'results';

    if (isGameActive && this.state.lastBridgeEventAt > 0 && Date.now() - this.state.lastBridgeEventAt > 5000) {
      return 'SYNC...';
    }

    if (this.state.leaderboard.length > 0) {
      const top = [...this.state.leaderboard]
        .sort((a, b) => a.rank - b.rank)
        .slice(0, 3)
        .map((entry) => `#${entry.rank} ${this.shortLabel(entry.name, entry.isSelf)}:${entry.score}`)
        .join('  ');
      return `LEAD ${top}`;
    }

    return undefined;
  }

  private parsePhase(value: unknown): GamePhase {
    if (typeof value !== 'string') {
      return this.state.phase;
    }

    const normalized = value.trim().toLowerCase();
    if (normalized === 'disconnected' || normalized === 'offline') {
      return 'disconnected';
    }
    if (normalized === 'lobby') {
      return 'lobby';
    }
    if (normalized === 'submit') {
      return 'submit';
    }
    if (normalized === 'watch' || normalized === 'wait' || normalized === 'reveal') {
      return 'watch';
    }
    if (normalized === 'vote') {
      return 'vote';
    }
    if (normalized === 'results' || normalized === 'result') {
      return 'results';
    }
    if (normalized === 'final' || normalized === 'game_end' || normalized === 'end') {
      return 'final';
    }
    return this.state.phase;
  }

  private parseLeaderboard(raw: unknown): LeaderboardEntry[] {
    if (!Array.isArray(raw)) {
      return [];
    }

    const entries: LeaderboardEntry[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') {
        continue;
      }

      const record = item as Record<string, unknown>;
      const name = typeof record.name === 'string' ? record.name : this.readString(record.playerId) ?? 'PLAYER';
      const score = this.readNumber(record.score, record.points) ?? 0;
      const rank = this.readNumber(record.rank, record.position) ?? (entries.length + 1);
      const isSelf = this.readBoolean(record.isSelf) ?? (this.readString(record.playerId) === this.userId);
      entries.push({
        playerId: this.readString(record.playerId),
        name,
        score,
        rank,
        isSelf,
      });
    }
    return entries;
  }

  private shortLabel(name: string, isSelf?: boolean): string {
    if (isSelf) {
      return 'YOU';
    }
    const trimmed = name.trim();
    return trimmed.length > 8 ? trimmed.slice(0, 8) : trimmed;
  }

  private readNumber(...values: unknown[]): number | undefined {
    for (const value of values) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        return Math.round(value);
      }
      if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) {
          return Math.round(parsed);
        }
      }
    }
    return undefined;
  }

  private readBoolean(value: unknown): boolean | undefined {
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      if (value.toLowerCase() === 'true') {
        return true;
      }
      if (value.toLowerCase() === 'false') {
        return false;
      }
    }
    return undefined;
  }

  private readString(value: unknown): string | undefined {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
    return undefined;
  }
}

class PlotTwistMentraOSApp extends AppServer {
  private readonly sessions = new Map<string, HudController>();
  private readonly sessionsByUser = new Map<string, Set<HudController>>();
  private bridgeServer?: WebSocketServer;

  constructor() {
    super({
      packageName: PACKAGE_NAME,
      apiKey: MENTRAOS_API_KEY,
      port: PORT,
      publicDir: './public',
    });

    this.startBridgeServer();
  }

  protected async onSession(session: AppSession, sessionId: string, userId: string): Promise<void> {
    const controller = new HudController(session, sessionId, userId);
    this.sessions.set(sessionId, controller);

    const byUser = this.sessionsByUser.get(userId) ?? new Set<HudController>();
    byUser.add(controller);
    this.sessionsByUser.set(userId, byUser);

    controller.start();

    // Compatibility guard: newer cloud events can appear before SDK support lands.
    // Handle SDK error events so unknown message types don't crash the session.
    session.events.onError((error) => {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('Unrecognized message type: device_state_update')) {
        console.warn(`[${sessionId}] Ignoring unsupported cloud message: device_state_update`);
        return;
      }
      console.error(`[${sessionId}] session error`, error);
    });

    session.events.onGlassesBattery((data) => {
      console.log(`[${sessionId}] glasses battery`, data);
    });

    // Best-effort cleanup for SDKs that expose disconnection hooks.
    const eventsWithDisconnect = session.events as unknown as {
      onDisconnected?: (listener: () => void) => void;
    };
    eventsWithDisconnect.onDisconnected?.(() => this.unregisterSession(sessionId, userId, controller));
  }

  private startBridgeServer(): void {
    this.bridgeServer = new WebSocketServer({ port: BRIDGE_PORT });

    this.bridgeServer.on('listening', () => {
      console.log(`[bridge] WebSocket server listening on ws://0.0.0.0:${BRIDGE_PORT}`);
    });

    this.bridgeServer.on('connection', (socket) => {
      socket.send(JSON.stringify({
        ok: true,
        message: 'PlotTwist bridge connected',
      }));

      socket.on('message', (raw) => {
        this.routeBridgeEvent(raw.toString(), socket);
      });
    });

    this.bridgeServer.on('error', (error) => {
      console.error('[bridge] WebSocket error:', error);
    });
  }

  private routeBridgeEvent(rawMessage: string, socket: WebSocket): void {
    let envelope: BridgeEventEnvelope;
    try {
      envelope = JSON.parse(rawMessage) as BridgeEventEnvelope;
    } catch {
      socket.send(JSON.stringify({ ok: false, error: 'invalid_json' }));
      return;
    }

    if (!envelope || typeof envelope !== 'object' || typeof envelope.type !== 'string') {
      socket.send(JSON.stringify({ ok: false, error: 'invalid_event_envelope' }));
      return;
    }

    const targets = this.resolveTargets(envelope.sessionId, envelope.playerId);
    if (targets.length === 0) {
      socket.send(JSON.stringify({
        ok: false,
        error: 'no_matching_session',
        sessionId: envelope.sessionId,
        playerId: envelope.playerId,
      }));
      return;
    }

    for (const target of targets) {
      target.applyEvent(envelope);
    }

    socket.send(JSON.stringify({
      ok: true,
      delivered: targets.length,
      type: envelope.type,
      sessionId: envelope.sessionId,
      playerId: envelope.playerId,
      eventSeq: envelope.eventSeq,
    }));
  }

  private resolveTargets(sessionId?: string, playerId?: string): HudController[] {
    if (sessionId) {
      const bySession = this.sessions.get(sessionId);
      return bySession ? [bySession] : [];
    }

    if (playerId) {
      const byUser = this.sessionsByUser.get(playerId);
      return byUser ? [...byUser] : [];
    }

    return [...this.sessions.values()];
  }

  private unregisterSession(sessionId: string, userId: string, controller: HudController): void {
    controller.stop();

    this.sessions.delete(sessionId);

    const byUser = this.sessionsByUser.get(userId);
    if (!byUser) {
      return;
    }
    byUser.delete(controller);
    if (byUser.size === 0) {
      this.sessionsByUser.delete(userId);
    }
  }
}

const app = new PlotTwistMentraOSApp();
app.start().catch(console.error);
