import { Injectable } from '@angular/core';
import { io, Socket } from 'socket.io-client';
import { BehaviorSubject, Subject } from 'rxjs';
import { GameService } from './game.service';
import { environment } from '../../enviroments/environment';
import { MoveEffect } from '../models/effect.model';

// Cuanto espera el cliente la respuesta del servidor a un rejoin antes de rendirse.
const REJOIN_TIMEOUT_MS = 20000;
// Cuanto espera el cliente la respuesta a una accion antes de darla por perdida.
const ACTION_TIMEOUT_MS = 8000;
type StateMode = 'full' | 'opponent' | 'rejoin';
export type GameAction =
  | { type: 'draw' }
  | { type: 'play'; cardId: string; stairIdx: number }
  | { type: 'discard'; cardId: string; pileIdx: number };
// Acciones de los juegos que no son Azes: el servidor de cada juego define cuales acepta.
export type TableAction = { type: string; [key: string]: unknown };
export interface ActionResult { ok?: boolean; error?: string }

// Lo que sobrevive a recargar la pestaña (sessionStorage: una por pestaña, asi se puede jugar de a dos en el mismo navegador).
const KEY_ID = 'azes.playerId';
const KEY_SESSION = 'azes.session';
interface SavedSession { roomId?: string; gameId: string; name: string }

@Injectable({ providedIn: 'root' })
export class SocketService {
  private socket: Socket;
  // Identidad estable del jugador (la genera el cliente y el servidor la usa como id). No cambia al reconectar.
  private readonly playerId: string = SocketService.loadPlayerId();
  private session: SavedSession | null = SocketService.loadSession();
  // true mientras se vuelve a una partida despues de recargar la pestaña (hasta que el servidor contesta)
  restoring: boolean = !!this.session?.roomId;
  public socketId: string = "non-multiplayer";
  private gameServerData: any

  startTurn$ = new Subject<void>();
  disconnect$ = new Subject<void>();
  internetConnectionLost$ = new Subject<void>();
  internetConnectionOn$ = new Subject<void>();
  rejoinFailed$ = new Subject<void>();
  opponentOffline$ = new BehaviorSubject<boolean>(false);
  private rejoinTimeout: any = null;

  // Modo autoritativo (fase 2): el servidor valida y aplica las acciones; el cliente solo las pide y muestra el estado.
  authoritative = false;
  // Paso que el servidor indica para mi turno (null si no es mi turno).
  phase$ = new BehaviorSubject<'drawing' | 'playing' | null>(null);
  won$ = new Subject<void>();
  // Movimiento del rival recien confirmado, para animarlo. Solo se emite en el momento (nunca al reconstruir).
  opponentMove$ = new Subject<MoveEffect>();
  // Estado de sala de los juegos que no son Azes (Chinchon...): el servidor ya manda la vista de este jugador.
  table$ = new BehaviorSubject<any | null>(null);
  // Movimiento recien confirmado en un juego que no es Azes (de cualquiera de los dos jugadores), ya aplicado en table$.
  tableMove$ = new Subject<any>();
  private pendingActions = new Set<(res: ActionResult) => void>();

  public currentPlayerId$ = new BehaviorSubject<string>("non-multiplayer");
  public opponentName$ = new BehaviorSubject<string>("Oponente");
  public room$ = new BehaviorSubject<string>("");

  private gameStatus = new BehaviorSubject<string>("idle"); // idle | waiting | ready | full
  gameStatus$ = this.gameStatus.asObservable();
  private lastGameId = this.session?.gameId ?? 'azes';
  /** Juego de la sala actual (o el ultimo pedido). */
  get gameId(): string { return this.lastGameId; }

  constructor(private gameService: GameService, ) {
    this.socket = io(environment.apiUrl, {
      transports: ["websocket"],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      auth: { playerId: this.playerId },
    });
    this.socket.on("identification", (data) => {
      this.socketId = data.socketId;
    });
    this.socket.on("waiting", (data) => {
      // con el id de sala ya se muestra la etiqueta "Sala: ..." (y su Salir) mientras se espera al rival
      if (data?.roomId) this.room$.next(data.roomId);
      this.gameStatus.next("waiting");
    });
    this.socket.on("ready", (data) => {
      this.saveSession({ roomId: data.gameState.roomId, gameId: this.lastGameId });
      this.room$.next(data.gameState.roomId);
      this.gameStatus.next("ready");
      this.currentPlayerId$.next(data.gameState.currentPlayerId);
      this.applyServerState(data.gameState);
    });
    // Modo autoritativo: el servidor difunde el estado completo despues de cada accion.
    this.socket.on("state", (data) => {
      const tableMove = this.tableMoveOf(data);
      this.announceOpponentMove(data);
      this.applyServerState(data.gameState);
      // despues de aplicar el estado: la pantalla lo dibuja y prepara el vuelo en la misma pasada
      if (tableMove) this.tableMove$.next(tableMove);
    });
    this.socket.on("youWon", () => {
      this.won$.next();
    });
    this.socket.on("opponentPlayed", (data) => {
      this.updateGameState(data.gameState, 'opponent');
    });
    this.socket.on("displayOpponentName", (data) => {
      this.opponentName$.next(data.opponentName);
    });
    this.socket.on("newCurrentPlayer", (data) => {
      this.currentPlayerId$.next(data.newCurrentPlayer);
      if (this.gameServerData) {
        this.gameServerData.currentPlayerId = data.newCurrentPlayer;
        if (typeof data.turn === 'number') this.gameServerData.turn = data.turn;
      }
      this.startTurn$.next();
    });
    this.socket.on("lose", (data) => {
      this.gameService.gameResult$.next('lose');
    });
    this.socket.on("tie", (data) => {
      this.gameService.gameResult$.next('tie');
    });
    this.socket.on("rematchAccepted", (data) => {
      this.gameService.gameResult$.next(null)
      this.applyServerState(data.gameState);
    });
    // Resincronizacion pedida (boton) o corregida por el servidor: manda el servidor.
    this.socket.on("stateSync", (data) => {
      this.applyServerState(data.gameState);
    });
    this.socket.on("rejoined", (data) => {
      this.clearRejoinTimeout();
      this.socketId = data.socketId;
      if (this.restoring) {
        // recarga de pestaña: reconstruir la pantalla de partida con lo que dice el servidor
        this.restoring = false;
        this.lastGameId = this.session?.gameId ?? this.lastGameId;
        this.room$.next(data.gameState.roomId);
        this.gameStatus.next('ready');
      }
      if (data.gameState.authoritative) this.applyServerState(data.gameState);
      else this.handleRejoined(data.gameState);
      this.internetConnectionOn$.next();
    });
    this.socket.on("rejoinFailed", () => {
      this.clearRejoinTimeout();
      this.abandonRestore();
      this.rejoinFailed$.next();
    });
    this.socket.on("opponentOffline", () => {
      this.opponentOffline$.next(true);
    });
    this.socket.on("opponentOnline", () => {
      this.opponentOffline$.next(false);
    });
    this.socket.on('opponentLeft', (data) => {
      console.log("desconectado")
      this.opponentOffline$.next(false);
      this.disconnect$.next();
    });
    this.socket.on("connect", () => {
      console.log("Conectado al servidor:", this.socket.id);
      if (this.restoring && this.session?.roomId) {
        this.requestRejoin(this.session.roomId);
      } else if (this.room$.getValue() && this.gameStatus.getValue() === 'ready') {
        // partida en curso: pedir volver a ella (el servidor nos reconoce por playerId)
        this.requestRejoin(this.room$.getValue());
      } else {
        if (this.gameStatus.getValue() === 'waiting') {
          // el servidor saca de la sala de espera a quien se cae; volvemos a pedir lugar
          this.socket.emit('joinRoom', this.lastGameId);
        }
        this.internetConnectionOn$.next();
      }
    });
    this.socket.on("disconnect", (reason) => {
      console.warn("Se desconectó:", reason);
      this.clearRejoinTimeout();
      // las acciones en vuelo no van a recibir respuesta: liberar a quien las espera
      this.pendingActions.forEach(resolve => resolve({ error: 'offline' }));
      this.pendingActions.clear();
      // un disconnect() voluntario no es una caida de internet
      if (reason !== 'io client disconnect') {
        this.internetConnectionLost$.next();
      }
    });
    this.socket.on("connect_error", (err) => {
      console.error("Error de conexión:", err.message);
    });
    // Los celulares duermen las pestañas: al volver, reconectar sin esperar el backoff.
    if (typeof window !== 'undefined') {
      const wake = () => { if (!this.socket.connected && !this.socket.active) this.socket.connect(); };
      window.addEventListener('online', wake);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake(); });
    }
  }

  private requestRejoin(roomId: string) {
    this.clearRejoinTimeout();
    this.socket.emit('rejoin', roomId);
    this.rejoinTimeout = setTimeout(() => {
      this.rejoinTimeout = null;
      this.abandonRestore();
      this.rejoinFailed$.next();
    }, REJOIN_TIMEOUT_MS);
  }
  private abandonRestore() {
    if (!this.restoring) return;
    this.restoring = false;
    this.clearSession();
  }
  get savedName(): string { return this.session?.name ?? ''; }
  get savedGameId(): string { return this.session?.gameId ?? ''; }
  setPlayerName(name: string) { this.saveSession({ name }); }

  private static storage(): Storage | null {
    try { return typeof sessionStorage !== 'undefined' ? sessionStorage : null; } catch { return null; }
  }
  private static loadPlayerId(): string {
    const st = SocketService.storage();
    try {
      const saved = st?.getItem(KEY_ID);
      if (saved) return saved;
    } catch { /* sin almacenamiento: id nuevo en cada carga */ }
    const id = SocketService.newPlayerId();
    try { st?.setItem(KEY_ID, id); } catch { /* idem */ }
    return id;
  }
  private static loadSession(): SavedSession | null {
    try {
      const raw = SocketService.storage()?.getItem(KEY_SESSION);
      if (!raw) return null;
      const s = JSON.parse(raw);
      return s && typeof s.gameId === 'string' && typeof s.name === 'string' ? s : null;
    } catch { return null; }
  }
  private saveSession(patch: Partial<SavedSession>) {
    this.session = { gameId: this.lastGameId, name: '', ...this.session, ...patch };
    try { SocketService.storage()?.setItem(KEY_SESSION, JSON.stringify(this.session)); } catch { /* opcional */ }
  }
  private clearSession() {
    this.session = null;
    try { SocketService.storage()?.removeItem(KEY_SESSION); } catch { /* opcional */ }
  }

  private static newPlayerId(): string {
    const c: any = typeof crypto !== 'undefined' ? crypto : null;
    if (c?.randomUUID) return c.randomUUID();
    return 'p-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
  private clearRejoinTimeout() {
    if (this.rejoinTimeout) clearTimeout(this.rejoinTimeout);
    this.rejoinTimeout = null;
  }

  async joinRoom(gameId: string = 'azes') {
    this.lastGameId = gameId;
    this.socket.emit('joinRoom', gameId);
  }
  async playCard() {
    if (!this.gameServerData?.roomId) return;
    this.socket.emit('playCard', this.gameServerData);
  }
  async changePlayersOnline() {
    const opponentId = Object.keys(this.gameServerData.playerHands).find(id => id !== this.socketId);
    const fromTurn = this.gameServerData.turn ?? 0;
    this.currentPlayerId$.next(opponentId as string);
    this.gameServerData.currentPlayerId = opponentId as string;
    this.gameServerData.turn = fromTurn + 1;
    this.socket.emit('changePlayers', this.gameServerData.roomId, opponentId, fromTurn);
  }
  async disconnect() {
    this.socket.disconnect();
  }
  async leaveRoom() {
    this.socket.emit('leaveRoom', this.room$.getValue());
  }
  async updateReShufle() {
    if (!this.gameServerData?.roomId) return;
    this.gameServerData.deck = this.gameService.deck;
    this.gameServerData.stairs = this.gameService.getStairs;
    this.socket.emit('playCard', this.gameServerData);
  }
  async sendDisplayOpponentName(playerName: string) {
    this.socket.emit('displayOpponentName', this.room$.getValue(), playerName);
  }
  // Solo se pide: el servidor lleva la cuenta y manda "rematchAccepted" cuando la pidieron los dos.
  async sendRematch(){
    this.socket.emit('requestRematch', this.room$.getValue());
  }
  async sendWin() {
    this.socket.emit('win', this.gameServerData.roomId);
  }
  async sendTie() {
    this.socket.emit('tie', this.gameServerData.roomId);
  }
  async checkSync() {
    this.socket.emit('getGameState', this.gameServerData.roomId);
  }

  // Pide una accion al servidor y espera su respuesta (ok / error). Nunca rechaza: los fallos de red vuelven como error.
  sendAction(action: GameAction | TableAction): Promise<ActionResult> {
    const roomId = this.gameServerData?.roomId;
    if (!roomId || !this.socket.connected) return Promise.resolve({ error: 'offline' });
    return new Promise<ActionResult>(resolve => {
      const finish = (res: ActionResult) => {
        clearTimeout(timer);
        this.pendingActions.delete(finish);
        resolve(res ?? {});
      };
      const timer = setTimeout(() => finish({ error: 'timeout' }), ACTION_TIMEOUT_MS);
      this.pendingActions.add(finish);
      this.socket.emit('action', { ...action, roomId, matchId: this.gameServerData.matchId }, finish);
    });
  }

  // Avisa del movimiento del rival solo si este estado es el siguiente al que ya tengo (no un salto por reconexion),
  // la pestaña se ve y la persona no pidio menos animaciones.
  private announceOpponentMove(data: any) {
    // los juegos que no son Azes animan por su cuenta (tableMove$): el tablero de Azes no tiene que reaccionar
    if (data?.gameState?.gameId && data.gameState.gameId !== 'azes') return;
    const effect: MoveEffect | undefined = data?.effect;
    const prev = this.gameServerData;
    if (!effect || effect.playerId === this.socketId || !prev) return;
    if (prev.matchId !== data.gameState?.matchId || data.gameState.version !== prev.version + 1) {
      console.debug('[fx] descartado: salto de version', prev.version, '->', data.gameState?.version, effect.kind);
      return;
    }
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
      console.debug('[fx] descartado: pestaña oculta', effect.kind);
      return;
    }
    if (typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    this.opponentMove$.next(effect);
  }

  // Efecto de un juego que no es Azes: lo animan los dos jugadores, pero solo si este estado es el siguiente al que ya
  // tengo (no un salto por reconexion), la pestaña se ve y la persona no pidio menos animaciones.
  private tableMoveOf(data: any): any | null {
    const effect = data?.effect;
    const next = data?.gameState;
    const prev = this.gameServerData;
    if (!effect || !next?.gameId || next.gameId === 'azes' || !prev) return null;
    if (prev.matchId !== next.matchId || next.version !== prev.version + 1) return null;
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return null;
    if (typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
    return effect;
  }

  // Estado que manda el servidor. En modo autoritativo es la unica fuente de verdad: se reemplaza todo
  // (salvo que llegue uno mas viejo que el que ya tengo) y el paso del turno sale de `phase`.
  private applyServerState(gameState: any) {
    this.closeResultIfNewMatch(gameState);
    if (gameState?.gameId && gameState.gameId !== 'azes') {
      this.applyTableState(gameState);
      return;
    }
    if (!gameState?.authoritative) {
      this.authoritative = false;
      this.updateGameState(gameState, 'full');
      return;
    }
    const prev = this.gameServerData;
    if (prev?.matchId === gameState.matchId && typeof prev.version === 'number' && gameState.version < prev.version) return;
    this.authoritative = true;
    this.room$.next(gameState.roomId);
    this.updateGameState(gameState, 'full');
    this.currentPlayerId$.next(gameState.currentPlayerId);
    this.phase$.next(gameState.currentPlayerId === this.socketId ? (gameState.phase ?? null) : null);
  }

  // Si la revancha arranco mientras estaba desconectado no llego "rematchAccepted": el cartel viejo se cierra igual.
  private closeResultIfNewMatch(gameState: any) {
    if (gameState?.matchId > this.gameServerData?.matchId) this.gameService.gameResult$.next(null);
  }

  // Juegos nuevos: el estado del servidor se muestra tal cual (sin mezclar con zonas locales). Un estado mas viejo se descarta.
  private applyTableState(gameState: any) {
    const prev = this.gameServerData;
    if (prev?.matchId === gameState.matchId && typeof prev.version === 'number' && gameState.version < prev.version) return;
    this.authoritative = true;
    this.lastGameId = gameState.gameId;
    this.gameServerData = gameState;
    this.room$.next(gameState.roomId);
    this.currentPlayerId$.next(gameState.currentPlayerId);
    this.table$.next(gameState);
  }

  // Tras reconectar: cada lado conserva lo que solo el puede haber cambiado.
  private handleRejoined(serverState: any) {
    this.closeResultIfNewMatch(serverState);
    const me = this.socketId;
    const prev = this.gameServerData;
    const sameMatch = !!prev && prev.matchId === serverState.matchId;
    const localTurn = typeof prev?.turn === 'number' ? prev.turn : 0;
    const serverTurn = typeof serverState.turn === 'number' ? serverState.turn : 0;
    const wasMyTurnLocal = this.currentPlayerId$.getValue() === me;
    // Mi cambio de turno se perdio en el aire: el servidor cree que sigo siendo yo.
    const turnChangeLost = sameMatch && localTurn > serverTurn && !wasMyTurnLocal && serverState.currentPlayerId === me;
    const keepShared = sameMatch && wasMyTurnLocal && serverState.currentPlayerId === me;

    this.updateGameState(serverState, sameMatch ? 'rejoin' : 'full', keepShared || turnChangeLost);
    if (!sameMatch) {
      this.currentPlayerId$.next(serverState.currentPlayerId);
      if (serverState.currentPlayerId === me) this.startTurn$.next();
      return;
    }
    // Reenviar mis zonas por si algun mensaje mio no llego, y luego el cambio de turno pendiente.
    this.socket.emit('playCard', this.gameServerData);
    if (turnChangeLost) {
      const opponentId = Object.keys(this.gameServerData.playerHands).find(id => id !== me);
      this.gameServerData.currentPlayerId = opponentId;
      this.gameServerData.turn = localTurn;
      this.socket.emit('changePlayers', this.gameServerData.roomId, opponentId, serverTurn);
      return;
    }
    this.gameServerData.turn = Math.max(localTurn, serverTurn);
    this.currentPlayerId$.next(serverState.currentPlayerId);
    this.gameServerData.currentPlayerId = serverState.currentPlayerId;
    // Si el turno cambio a mi mientras estaba offline lo arranco; si ya lo estaba jugando no lo reinicio.
    if (serverState.currentPlayerId === me && !wasMyTurnLocal) {
      this.startTurn$.next();
    }
  }

  // mode:
  //  full     -> el estado del servidor manda completo (inicio, revancha, resincronizacion)
  //  opponent -> mensaje del rival: conservo mis zonas (solo yo las modifico) y, si es mi turno, tambien las compartidas
  //  rejoin   -> como opponent pero la decision sobre las compartidas la toma el llamador
  private updateGameState(gameState: any, mode: StateMode = 'full', keepShared?: boolean) {
    const me = this.socketId as string;
    const prev = this.gameServerData;
    let next = gameState;
    if (mode !== 'full' && prev && prev.matchId === gameState.matchId && prev.playerHands?.[me]) {
      const keepSharedZones = keepShared ?? (this.currentPlayerId$.getValue() === me);
      next = {
        ...gameState,
        playerHands: { ...gameState.playerHands, [me]: prev.playerHands[me] },
        playerDecks: { ...gameState.playerDecks, [me]: prev.playerDecks[me] },
        playerPiles: { ...gameState.playerPiles, [me]: prev.playerPiles[me] },
        deck: keepSharedZones ? prev.deck : gameState.deck,
        stairs: keepSharedZones ? prev.stairs : gameState.stairs,
      };
      // el contador de turnos nunca retrocede por un mensaje atrasado
      if (typeof prev.turn === 'number' && prev.turn > (gameState.turn ?? 0)) next.turn = prev.turn;
      if (mode === 'opponent' && this.currentPlayerId$.getValue() === me) next.currentPlayerId = prev.currentPlayerId;
    }
    this.gameServerData = next;
    this.gameService.deck = next.deck;
    this.gameService.setStairs(next.stairs);

    this.gameService.playerDeck = next.playerDecks[me];
    this.gameService.playerHand = next.playerHands[me];
    this.gameService.playerPiles = next.playerPiles[me];

    const opponentId = Object.keys(next.playerHands).find(id => id !== me);
    this.gameService.opponentHand = next.playerHands[opponentId as string];
    this.gameService.opponentDeck = next.playerDecks[opponentId as string];
    this.gameService.opponentPiles = next.playerPiles[opponentId as string];
  }
  async resetValues() {
    this.socketId= "non-multiplayer";
    this.gameServerData = {};
    this.currentPlayerId$.next("non-multiplayer");
    this.opponentName$.next("Oponente");
    this.room$.next("");
    this.gameStatus.next("idle"); // idle | waiting | ready | full
    this.opponentOffline$.next(false);
    this.authoritative = false;
    this.phase$.next(null);
    this.table$.next(null);
    this.restoring = false;
    this.clearSession();
  }
}
