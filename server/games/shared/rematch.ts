/**
 * Revancha: el servidor anota quien la pidio y la partida arranca cuando estan todos, sin importar el orden, si
 * apretaron a la vez o si alguno estaba sin conexion. Pedirla dos veces cuenta una sola.
 *
 * Anota el voto (muta `votes`) y devuelve true si hay que arrancar; en ese caso los votos quedan limpios.
 * Si queda menos gente que `minPlayers` (alguien se fue) no arranca.
 */
export function voteRematch(votes: Set<string>, members: string[], playerId: string, minPlayers: number): boolean {
  votes.add(playerId);
  if (members.length < minPlayers || !members.every(id => votes.has(id))) return false;
  votes.clear();
  return true;
}
