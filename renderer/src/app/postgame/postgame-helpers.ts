import type { MatchTimelineParticipant, PostGame, PostGamePlayer } from '../history/riot.types';

/**
 * Casa o participante da timeline da Riot (PUUID da Riot API) com o jogador correspondente
 * no placar do cliente LCU (PUUID local diferente), usando ouro, CS e nível finais.
 */
export function findTimelineOpponentPlayer(
  game: PostGame,
  me: PostGamePlayer,
  opp: MatchTimelineParticipant,
): PostGamePlayer | null {
  if (opp.puuid) {
    const byPuuid = game.players.find((p) => p.puuid === opp.puuid);
    if (byPuuid) return byPuuid;
  }
  const enemies = game.players.filter((p) => p.teamId !== me.teamId);
  const oppLast = opp.points[opp.points.length - 1];
  if (!enemies.length || !oppLast) return null;

  let best: PostGamePlayer | null = null;
  let bestScore = Infinity;
  for (const p of enemies) {
    const goldDiff = Math.abs(p.gold - oppLast.gold) / Math.max(1000, oppLast.gold, p.gold);
    const csDiff = Math.abs(p.cs - oppLast.cs) / Math.max(10, oppLast.cs, p.cs);
    const lvlDiff = Math.abs(p.level - oppLast.level);
    const score = goldDiff * 2 + csDiff + lvlDiff * 0.2;
    if (score < bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return bestScore < 1.2 ? best : null;
}

/**
 * Oponente de comparação quando a timeline ainda não veio ou o modo não tem timeline:
 * em mapas com rotas, casa pela mesma posição na lista de cada time; nos demais, pelo ranking mais próximo.
 */
export function findFallbackOpponent(
  game: PostGame,
  me: PostGamePlayer,
  hasLanes: boolean,
): PostGamePlayer | null {
  const allies = game.players.filter((p) => p.teamId === me.teamId);
  const enemies = game.players.filter((p) => p.teamId !== me.teamId);
  if (!enemies.length) return null;

  if (hasLanes && enemies.length === allies.length) {
    const idx = allies.indexOf(me);
    if (idx >= 0 && enemies[idx]) return enemies[idx];
  }

  let best = enemies[0];
  let bestDist = Math.abs(best.rank - me.rank);
  let bestDmgDiff = Math.abs(best.damageToChampions - me.damageToChampions);
  for (let i = 1; i < enemies.length; i++) {
    const p = enemies[i];
    const dist = Math.abs(p.rank - me.rank);
    const dmgDiff = Math.abs(p.damageToChampions - me.damageToChampions);
    if (dist < bestDist || (dist === bestDist && dmgDiff < bestDmgDiff)) {
      best = p;
      bestDist = dist;
      bestDmgDiff = dmgDiff;
    }
  }
  return best;
}

/** Formata os valores da barra de comparação direta (ouro/dano em `k`, CS/nível/visão inteiros). */
export function formatComparisonValue(value: number, compact: boolean): string {
  if (compact) return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(Math.round(value));
  return String(Math.round(value));
}
