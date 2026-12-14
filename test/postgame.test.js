const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const raw = require('./fixtures/postgame/eog-stats-block.json');
const http = require('../dist-electron/lcu/http.js');
const { parsePostGame, parseLcuMatchToPostGame, PostGameService } = require('../dist-electron/lcu/postgame.js');

test('placar de fim de jogo: 10 jogadores, você marcado e estatísticas do cliente', () => {
  const game = parsePostGame(raw, 1000);
  assert.equal(game.players.length, 10);
  assert.equal(game.durationSeconds, raw.gameLength);
  assert.equal(game.queueId, 480);
  assert.equal(game.endedAt, 1000);
  const me = game.players.find((p) => p.isMe);
  assert.ok(me, 'acha você pelo puuid do localPlayer');
  assert.equal(game.myTeamWon, me.win);
  const source = raw.teams.flatMap((t) => t.players).find((p) => p.puuid === me.puuid);
  assert.equal(me.damageTaken, source.stats.TOTAL_DAMAGE_TAKEN);
  assert.equal(me.cs, source.stats.MINIONS_KILLED + source.stats.NEUTRAL_MINIONS_KILLED);
  assert.match(me.riotId, /#/);
});

test('nota: o melhor tem 10, posições de 1 a 10 sem empate e participação entre 0 e 1', () => {
  const { players } = parsePostGame(raw);
  assert.deepEqual(players.map((p) => p.rank).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const byRank = [...players].sort((a, b) => a.rank - b.rank);
  assert.equal(byRank[0].score, 10);
  for (let i = 1; i < byRank.length; i++) assert.ok(byRank[i].score <= byRank[i - 1].score);
  for (const p of players) {
    assert.ok(p.killShare >= 0 && p.killShare <= 1);
    assert.ok(p.score >= 0 && p.score <= 10);
  }
  for (const teamId of [100, 200]) {
    const share = players.filter((p) => p.teamId === teamId).reduce((t, p) => t + p.damageShare, 0);
    assert.ok(Math.abs(share - 1) < 1e-9, 'fatias de dano do time somam 100%');
  }
});

test('morrer muito derruba a nota; números em texto também valem', () => {
  const worse = structuredClone(raw);
  const target = worse.teams[0].players[0];
  const before = parsePostGame(raw).players.find((p) => p.puuid === target.puuid).score;
  target.stats.NUM_DEATHS = 25;
  target.stats.CHAMPIONS_KILLED = String(target.stats.CHAMPIONS_KILLED);
  const after = parsePostGame(worse).players.find((p) => p.puuid === target.puuid);
  assert.ok(after.score < before);
  assert.equal(typeof after.kills, 'number');
});

test('sem placar ainda (lista vazia ou zerada) não mostra nada', () => {
  assert.equal(parsePostGame(null), null);
  assert.equal(parsePostGame({ teams: [] }), null);
  const empty = structuredClone(raw);
  for (const p of empty.teams.flatMap((t) => t.players)) p.stats = {};
  assert.equal(parsePostGame(empty), null);
});

function sampleLcuMatch(gameId = 99887766, now = Date.now()) {
  const duration = 1200;
  return {
    gameId,
    queueId: 420,
    gameType: 'MATCHED_GAME',
    gameMode: 'CLASSIC',
    gameCreation: now - duration * 1000,
    gameDuration: duration,
    participantIdentities: [
      { participantId: 1, player: { puuid: 'meu-puuid', gameName: 'Tester', tagLine: 'BR1' } },
      { participantId: 2, player: { puuid: 'inimigo-puuid', gameName: 'Rival', tagLine: 'BR1' } },
    ],
    participants: [
      {
        participantId: 1,
        championId: 103,
        teamId: 100,
        spell1Id: 4,
        spell2Id: 14,
        stats: {
          win: true,
          champLevel: 16,
          kills: 10,
          deaths: 2,
          assists: 8,
          totalDamageDealtToChampions: 28000,
          physicalDamageDealtToChampions: 2000,
          magicDamageDealtToChampions: 24000,
          trueDamageDealtToChampions: 2000,
          totalDamageTaken: 15000,
          damageSelfMitigated: 9000,
          totalHeal: 3500,
          goldEarned: 14200,
          totalMinionsKilled: 185,
          neutralMinionsKilled: 12,
          visionScore: 28,
          wardsPlaced: 11,
          wardsKilled: 4,
          largestMultiKill: 3,
          damageDealtToTurrets: 4100,
          item0: 6655,
          item1: 3020,
          item6: 3363,
        },
      },
      {
        participantId: 2,
        championId: 238,
        teamId: 200,
        spell1Id: 4,
        spell2Id: 14,
        stats: {
          win: false,
          champLevel: 15,
          kills: 4,
          deaths: 7,
          assists: 3,
          totalDamageDealtToChampions: 16000,
          physicalDamageDealtToChampions: 15000,
          magicDamageDealtToChampions: 500,
          trueDamageDealtToChampions: 500,
          totalDamageTaken: 21000,
          damageSelfMitigated: 8000,
          totalHeal: 1200,
          goldEarned: 10800,
          totalMinionsKilled: 160,
          neutralMinionsKilled: 4,
          visionScore: 14,
          item0: 6692,
        },
      },
    ],
  };
}

test('parseLcuMatchToPostGame converte partida do histórico local com tipos de dano e ranking', () => {
  const now = 2_000_000_000_000;
  const game = parseLcuMatchToPostGame(sampleLcuMatch(123456, now), 'meu-puuid', now);
  assert.ok(game);
  assert.equal(game.gameId, 123456);
  assert.equal(game.queueId, 420);
  assert.equal(game.endedAt, now);
  assert.equal(game.myTeamWon, true);
  assert.equal(game.players.length, 2);

  const me = game.players.find((p) => p.isMe);
  assert.ok(me);
  assert.equal(me.riotId, 'Tester#BR1');
  assert.equal(me.physicalToChampions, 2000);
  assert.equal(me.magicToChampions, 24000);
  assert.equal(me.trueToChampions, 2000);
  assert.equal(me.damageMitigated, 9000);
  assert.equal(me.cs, 197);
  assert.equal(me.structureDamage, 4100);
  assert.deepEqual(me.items, [6655, 3020, 3363]);
  assert.equal(me.rank, 1);
  assert.equal(me.score, 10);

  assert.equal(parseLcuMatchToPostGame({ participants: [] }, 'meu-puuid'), null);
});

test('PostGameService captura partida pelo histórico local quando sai de InProgress para TerminatedInError', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rift-pg-'));
  const origRequest = http.lcuRequest;
  const matchRaw = sampleLcuMatch(555666777, Date.now());
  http.lcuRequest = async (_creds, _method, endpoint) => {
    if (endpoint === '/lol-end-of-game/v1/eog-stats-block') return null;
    if (endpoint.startsWith('/lol-match-history/v1/products/lol/current-summoner/matches')) {
      return { games: { games: [{ gameId: matchRaw.gameId, gameCreation: matchRaw.gameCreation, gameDuration: matchRaw.gameDuration }] } };
    }
    if (endpoint === `/lol-match-history/v1/games/${matchRaw.gameId}`) return matchRaw;
    return null;
  };
  try {
    const connector = new EventEmitter();
    let state = { status: 'connected', gameflowPhase: 'InProgress', summoner: { puuid: 'meu-puuid' } };
    connector.getCredentials = () => ({ port: 1, password: 'x' });
    connector.getState = () => state;

    const svc = new PostGameService(connector, dir);
    const readyPromise = new Promise((resolve) => svc.once('ready', resolve));

    connector.emit('state', state);
    state = { status: 'connected', gameflowPhase: 'TerminatedInError', summoner: { puuid: 'meu-puuid' } };
    connector.emit('state', state);

    const captured = await readyPromise;
    assert.equal(captured.gameId, 555666777);
    assert.ok(fs.existsSync(path.join(dir, 'last.json')));
    const disk = JSON.parse(fs.readFileSync(path.join(dir, 'last.json'), 'utf8'));
    assert.equal(disk.gameId, 555666777);
  } finally {
    http.lcuRequest = origRequest;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
