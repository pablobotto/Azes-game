import { SocketService } from './socket.service';
import { GameService } from './game.service';

describe('SocketService: cartel de resultado y partida nueva', () => {
  let game: GameService;
  let socket: any;

  beforeEach(() => {
    sessionStorage.clear();
    game = new GameService();
    socket = (new SocketService(game) as any).socket;
    socket.disconnect(); // sin servidor: los mensajes se simulan llamando a los listeners
  });

  const table = (matchId: number) =>
    ({ authoritative: true, gameId: 'chinchon', roomId: 'room1', matchId, version: matchId, currentPlayerId: 'p1' });
  const receive = (event: string, matchId: number) =>
    socket.listeners(event).forEach((listener: any) => listener({ gameState: table(matchId), socketId: 'p1' }));

  it('se cierra si al reconectar la revancha ya habia arrancado', () => {
    receive('ready', 1);
    game.gameResult$.next('lose');
    receive('rejoined', 2);
    expect(game.gameResult$.value).toBeNull();
  });

  it('sigue abierto si al reconectar es la misma partida', () => {
    receive('ready', 1);
    game.gameResult$.next('lose');
    receive('rejoined', 1);
    expect(game.gameResult$.value).toBe('lose');
  });
});
