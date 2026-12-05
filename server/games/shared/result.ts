import { GameResult } from "../types";

export type ResultEvent = "youWon" | "lose" | "tie";

/**
 * Que se le avisa a cada jugador al terminar la partida. Depende solo de quien gano, nunca de quien hizo la
 * ultima accion (en Chinchon la partida puede cerrarla el que pierde, al confirmar el fin de ronda).
 */
export function resultEventFor(result: GameResult, playerId: string): ResultEvent {
  if (result.type === "tie") return "tie";
  return result.winnerId === playerId ? "youWon" : "lose";
}
