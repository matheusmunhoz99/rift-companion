import { diag, errorText } from '../core/diag';
import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { DataDragonService } from '../data-dragon/data-dragon.service';
import type { CoachTimeline, MatchTimelineParticipant, MatchTimelinePoint, PostGame, PostGamePlayer } from '../history/riot.types';
import { NavigationService } from '../core/navigation.service';
import { LcuService } from '../lcu/lcu.service';
import { queueName } from '../riot/labels';
import { PostGameService } from './postgame.service';
import { PostGameScoreboard } from './scoreboard';
import { ShareCard } from './share-card';
import { ScreenLayout } from '../core/screen-layout';
import { LayoutMenu } from '../ui/layout-menu';
import { isAndroid } from '../mobile/mobile-client';
import { partiesOf } from '../match/parties';
import { BASELINE_SIZE, buildCoachReport, postGameMode, toCoachRequest, type CoachMetric, type CoachReport } from './coach';
import { findFallbackOpponent, findTimelineOpponentPlayer, formatComparisonValue } from './postgame-helpers';

type MetricKey =
  | 'damageToChampions'
  | 'damageTaken'
  | 'damageMitigated'
  | 'gold'
  | 'cs'
  | 'vision'
  | 'healing'
  | 'structureDamage';

const METRICS: Array<{ key: MetricKey; label: string }> = [
  { key: 'damageToChampions', label: 'Dano a campeões' },
  { key: 'damageTaken', label: 'Dano recebido' },
  { key: 'damageMitigated', label: 'Dano mitigado' },
  { key: 'gold', label: 'Ouro' },
  { key: 'cs', label: 'CS' },
  { key: 'vision', label: 'Visão' },
  { key: 'healing', label: 'Cura' },
  { key: 'structureDamage', label: 'Estruturas' },
];

/** O placar do fim de jogo traz só o modo interno, não o número da fila. */
const MODE_NAMES: Record<string, string> = {
  RANKED_SOLO_5x5: 'Ranqueada Solo/Duo',
  RANKED_FLEX_SR: 'Ranqueada Flex',
  NORMAL: 'Normal',
  SWIFTPLAY: 'Partida Rápida',
  CLASSIC: 'Partida',
  ARAM: 'ARAM',
  KIWI: 'ARAM: Desordem',
  CHERRY: 'Arena',
  URF: 'URF',
  ARURF: 'URF',
  ONEFORALL: 'Um por Todos',
  ULTBOOK: 'Livro de Ultimates',
  NEXUSBLITZ: 'Blitz do Nexus',
  STRAWBERRY: 'Swarm',
  PRACTICETOOL: 'Modo de treino',
};

const MULTIKILL: Record<number, string> = {
  2: 'Abate duplo',
  3: 'Abate triplo',
  4: 'Abate quádruplo',
  5: 'Pentakill',
};

/**
 * O que entra na nota (os mesmos pesos do cálculo em electron/lcu/postgame.ts).
 * Cada quesito compara você com o melhor da partida naquele quesito.
 */
const FORMULA: Array<{ label: string; weight: number; detail: string }> = [
  { label: 'Participação em abates', weight: 20, detail: '(abates + assistências) ÷ abates do seu time' },
  { label: 'Dano a campeões', weight: 20, detail: 'dano total causado a campeões inimigos' },
  { label: 'KDA', weight: 16, detail: '(abates + assistências) ÷ mortes' },
  { label: 'Ouro', weight: 10, detail: 'ouro ganho na partida' },
  { label: 'Visão', weight: 10, detail: 'placar de visão (sentinelas colocadas e destruídas)' },
  { label: 'Linha de frente', weight: 9, detail: 'dano recebido + dano mitigado' },
  { label: 'CS', weight: 6, detail: 'tropas e monstros abatidos' },
  { label: 'Estruturas', weight: 5, detail: 'dano a torres e inibidores' },
  { label: 'Vitória', weight: 4, detail: 'bônus para quem venceu' },
  { label: 'Mortes', weight: -12, detail: 'desconta quanto mais você morreu' },
];

interface Highlight {
  title: string;
  player: PostGamePlayer;
  value: string;
  /** "bom" (dourado) ou "ruim" (o lanterna do quesito). */
  tone: 'good' | 'bad' | 'neutral';
}

/**
 * Fim de partida: pódio dos 3 melhores, ranking de 1 a 10 pela nota, gráficos
 * por estatística e os destaques (quem mais fez e quem mais sofreu).
 */
@Component({
  selector: 'app-postgame-view',
  templateUrl: './postgame-view.html',
  styleUrl: './postgame-view.scss',
  imports: [PostGameScoreboard, LayoutMenu, ShareCard],
})
export class PostGameView {
  protected readonly ddragon = inject(DataDragonService);
  private readonly nav = inject(NavigationService);
  private readonly lcu = inject(LcuService);
  protected readonly game = inject(PostGameService).game;

  /**
   * Ordem das seções, escolhida por quem usa (botão "Organizar"). Padrão: o placar dos dois
   * times primeiro (composição, itens, Duo/Trio), depois ranking e gráficos, e o coach por IA
   * por último, para não empurrar o que mais se procura depois da partida.
   */
  protected readonly layout = new ScreenLayout('rift.layout.postgame.v1', [
    { id: 'placar', label: 'Placar', description: 'Os dois times: KDA, itens, dano e Duo/Trio' },
    { id: 'graficos', label: 'Gráficos', description: 'Ouro, XP e CS por minuto vs seu oponente de rota, e seu dano por tipo' },
    { id: 'desempenho', label: 'Ranking e gráficos', description: 'Nota de 1 a 10, estatísticas e destaques' },
    { id: 'coach', label: 'Seu coach', description: 'A partida contra a sua média, com a IA' },
  ]);

  /** Grupos da partida: os vistos ao vivo (guardados pela tela da partida) ou pela memória. */
  protected readonly parties = computed(() => {
    const game = this.game();
    if (!game) return new Map();
    const state = this.lcu.state();
    const platformId = state.platformId ?? state.account?.platformId ?? 'BR1';
    return partiesOf({ matchId: `${platformId}_${game.gameId}`, participants: game.players });
  });

  protected readonly hasLanes = computed(() => {
    const game = this.game();
    return game ? postGameMode(game).lanes : true;
  });

  protected readonly metrics = METRICS;
  protected readonly metric = signal<MetricKey>('damageToChampions');
  protected readonly formula = FORMULA;
  protected readonly showFormula = signal(false);
  /** Card do fim de jogo aberto (para copiar ou salvar a imagem). */
  protected readonly sharing = signal(false);
  private readonly reviewDismissed = signal(localStorage.getItem('rift.storeReviewPrompted') === '1');
  protected readonly showStoreReview = computed(() => {
    if (isAndroid || !window.app?.openStoreReview || this.reviewDismissed()) return false;
    const g = this.game();
    const m = this.me();
    return !!g && !!m && g.myTeamWon === true && (m.score >= 8 || m.rank <= 2);
  });

  protected dismissStoreReview(rate: boolean): void {
    this.reviewDismissed.set(true);
    try { localStorage.setItem('rift.storeReviewPrompted', '1'); } catch { /* noop */ }
    if (rate) void window.app?.openStoreReview?.();
  }

  // --- Coach: comparação com a sua média + narração por IA (opcional) ---
  protected readonly coach = signal<CoachReport | null>(null);
  protected readonly coachNarration = signal<string | null>(null);
  protected readonly coachTimeline = signal<CoachTimeline | null>(null);
  protected readonly coachLoading = signal(false);
  private analyzedGame = 0;

  // --- Gráficos (sem IA): série por minuto da timeline da Riot, você vs oponente de rota ---
  /** Minha série e a do oponente de rota (espelho na timeline); null enquanto a Riot não publica. */
  protected readonly timeline = signal<{ me: MatchTimelineParticipant; opp: MatchTimelineParticipant; oppPlayer: PostGamePlayer | null } | null>(null);
  protected readonly timelineStatus = signal<'loading' | 'ready' | 'unavailable'>('loading');
  protected readonly timelineReason = signal('');
  protected readonly chartMetric = signal<'gold' | 'xp' | 'cs'>('gold');
  protected readonly chartMetrics: Array<{ key: 'gold' | 'xp' | 'cs'; label: string }> = [
    { key: 'gold', label: 'Ouro' },
    { key: 'xp', label: 'XP' },
    { key: 'cs', label: 'CS' },
  ];
  private timelineTries = 0;
  private timelineTimer: ReturnType<typeof setTimeout> | null = null;
  private retryContext: { platformId: string; matchId: string; puuid: string; gameId: number } | null = null;

  private clearTimelineTimer(): void {
    if (this.timelineTimer !== null) {
      clearTimeout(this.timelineTimer);
      this.timelineTimer = null;
    }
  }

  /** Busca a timeline e casa a minha série (por PUUID) com a do oponente de rota (participante espelho). */
  private async loadTimeline(platformId: string, matchId: string, myPuuid: string, gameId: number): Promise<void> {
    if (!window.riot?.getMatchTimeline) {
      this.timelineStatus.set('unavailable');
      this.timelineReason.set('Linha do tempo indisponível neste dispositivo.');
      return;
    }
    this.clearTimelineTimer();
    const series = await window.riot.getMatchTimeline(platformId, matchId).catch(() => null);
    if (gameId !== this.analyzedGame) return; // mudou de partida enquanto buscava
    if (!series) {
      const game = this.game();
      const noTimelineMode = game?.queueId === 2400 || game?.gameMode?.toUpperCase() === 'KIWI';
      if (noTimelineMode) {
        this.timelineStatus.set('unavailable');
        this.timelineReason.set('A Riot não disponibiliza linha do tempo minuto a minuto para este modo.');
        return;
      }
      // A timeline sai alguns segundos depois da partida: tenta de novo algumas vezes.
      if (this.timelineTries++ < 4) {
        this.timelineTimer = setTimeout(() => void this.loadTimeline(platformId, matchId, myPuuid, gameId), 10_000);
      } else {
        this.timelineStatus.set('unavailable');
        this.timelineReason.set('A Riot ainda não disponibilizou a linha do tempo desta partida.');
      }
      return;
    }
    const me = series.participants.find((p) => p.puuid === myPuuid);
    if (!me) {
      this.timelineStatus.set('unavailable');
      this.timelineReason.set('Não foi possível identificar sua série na linha do tempo da Riot.');
      return;
    }
    // Oponente de rota = participante espelho (1↔6, 2↔7, …): times são 1–5 e 6–10 na match-v5.
    const oppId = me.participantId <= 5 ? me.participantId + 5 : me.participantId - 5;
    const opp = series.participants.find((p) => p.participantId === oppId);
    if (!opp) {
      this.timelineStatus.set('unavailable');
      this.timelineReason.set('Sem oponente correspondente na linha do tempo.');
      return;
    }
    const currentGame = this.game();
    const mePlayer = this.me();
    const oppPlayer = currentGame && mePlayer ? findTimelineOpponentPlayer(currentGame, mePlayer, opp) : null;
    this.timeline.set({ me, opp, oppPlayer });
    this.timelineStatus.set('ready');
    this.timelineReason.set('');
  }

  protected retryTimeline(): void {
    const game = this.game();
    if (!game) return;
    if (this.retryContext && this.retryContext.gameId === game.gameId) {
      this.timelineTries = 0;
      this.timelineStatus.set('loading');
      this.timelineReason.set('');
      const { platformId, matchId, puuid, gameId } = this.retryContext;
      void this.loadTimeline(platformId, matchId, puuid, gameId);
      return;
    }
    this.analyzedGame = 0;
    void this.analyze(game);
  }

  // Área de desenho dos gráficos de linha (viewBox sem texto; rótulos ficam em HTML).
  private readonly VB = { w: 600, h: 180, pad: 6, top: 10, bottom: 10 };

  /** Dados prontos do gráfico de linha para a métrica escolhida (duas linhas: você e oponente). */
  protected readonly lineChart = computed(() => {
    const t = this.timeline();
    if (!t) return null;
    const metric = this.chartMetric();
    const val = (p: MatchTimelinePoint) => p[metric];
    const all = [...t.me.points, ...t.opp.points];
    const maxMin = Math.max(1, ...all.map((p) => p.minute));
    const maxVal = Math.max(1, ...all.map(val));
    const mePoints = this.polyline(t.me.points, val, maxVal, maxMin);
    const { h, pad, bottom, w } = this.VB;
    const baseY = h - bottom;
    const sortedMe = [...t.me.points].sort((a, b) => a.minute - b.minute);
    const firstX = sortedMe.length ? pad + (sortedMe[0].minute / maxMin) * (w - pad * 2) : pad;
    const lastX = sortedMe.length ? pad + (sortedMe[sortedMe.length - 1].minute / maxMin) * (w - pad * 2) : pad;
    const meArea = mePoints ? `${firstX.toFixed(1)},${baseY} ${mePoints} ${lastX.toFixed(1)},${baseY}` : '';
    return {
      me: mePoints,
      opp: this.polyline(t.opp.points, val, maxVal, maxMin),
      meArea,
      maxMin,
      maxVal,
      ticks: this.minuteTicks(maxMin),
      yTicks: [this.fmtValue(maxVal), this.fmtValue(maxVal / 2), '0'],
      meLast: t.me.points.length ? val(t.me.points[t.me.points.length - 1]) : 0,
      oppLast: t.opp.points.length ? val(t.opp.points[t.opp.points.length - 1]) : 0,
    };
  });

  /** Vantagem (você − oponente) na métrica atual aos N minutos; null se não houver o quadro. */
  protected diffAt(minute: number): number | null {
    const t = this.timeline();
    if (!t) return null;
    const metric = this.chartMetric();
    const at = (p: MatchTimelineParticipant) => p.points.find((x) => x.minute === minute);
    const a = at(t.me);
    const b = at(t.opp);
    return a && b ? a[metric] - b[metric] : null;
  }

  private polyline(points: MatchTimelinePoint[], val: (p: MatchTimelinePoint) => number, maxVal: number, maxMin: number): string {
    const { w, h, pad, top, bottom } = this.VB;
    return points
      .map((p) => {
        const x = pad + (p.minute / maxMin) * (w - pad * 2);
        const y = h - bottom - (val(p) / maxVal) * (h - top - bottom);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }

  /** Marcas de minuto no eixo X (a cada 5 min). */
  private minuteTicks(maxMin: number): Array<{ x: number; pct: number; label: string }> {
    const { w, pad } = this.VB;
    const step = maxMin > 40 ? 10 : 5;
    const ticks: Array<{ x: number; pct: number; label: string }> = [];
    for (let m = 0; m <= maxMin; m += step) {
      const ratio = m / maxMin;
      ticks.push({ x: pad + ratio * (w - pad * 2), pct: ratio * 100, label: String(m) });
    }
    return ticks;
  }

  /** Seu dano a campeões por tipo (físico/mágico/verdadeiro); null se o cliente não trouxe o detalhe. */
  protected readonly damageTypes = computed(() => {
    const m = this.me();
    if (!m) return null;
    const parts = [
      { key: 'physical', label: 'Físico', value: m.physicalToChampions },
      { key: 'magic', label: 'Mágico', value: m.magicToChampions },
      { key: 'true', label: 'Verdadeiro', value: m.trueToChampions },
    ];
    const total = parts.reduce((s, p) => s + p.value, 0);
    if (total <= 0) return null;
    return { total, parts: parts.map((p) => ({ ...p, pct: (p.value / total) * 100 })) };
  });

  /** Comparação direta você × oponente ao fim da partida (timeline + LCU, ou só LCU como fallback). */
  protected readonly versusOpponent = computed(() => {
    const game = this.game();
    const me = this.me();
    if (!game || !me) return null;
    const t = this.timeline();
    const lanes = this.hasLanes();

    let oppPlayer: PostGamePlayer | null = null;
    const rawRows: Array<{ label: string; me: number; opp: number; compact: boolean }> = [];

    if (t) {
      const meLast = t.me.points[t.me.points.length - 1];
      const oppLast = t.opp.points[t.opp.points.length - 1];
      if (!meLast || !oppLast) return null;
      oppPlayer = t.oppPlayer;
      rawRows.push(
        { label: 'Ouro', me: meLast.gold, opp: oppLast.gold, compact: true },
        { label: 'CS', me: meLast.cs, opp: oppLast.cs, compact: false },
        { label: 'Nível', me: meLast.level, opp: oppLast.level, compact: false },
      );
      if (oppPlayer) {
        rawRows.push({ label: 'Dano a campeões', me: me.damageToChampions, opp: oppPlayer.damageToChampions, compact: true });
        if (lanes) rawRows.push({ label: 'Visão', me: me.vision, opp: oppPlayer.vision, compact: false });
      }
    } else {
      oppPlayer = findFallbackOpponent(game, me, lanes);
      if (!oppPlayer) return null;
      rawRows.push(
        { label: 'Dano a campeões', me: me.damageToChampions, opp: oppPlayer.damageToChampions, compact: true },
        { label: 'Ouro', me: me.gold, opp: oppPlayer.gold, compact: true },
        { label: 'CS', me: me.cs, opp: oppPlayer.cs, compact: false },
        { label: 'Nível', me: me.level, opp: oppPlayer.level, compact: false },
      );
      if (lanes) rawRows.push({ label: 'Visão', me: me.vision, opp: oppPlayer.vision, compact: false });
    }

    return {
      oppPlayer,
      rows: rawRows.map((r) => {
        const max = Math.max(1, r.me, r.opp);
        return {
          label: r.label,
          me: r.me,
          opp: r.opp,
          meText: formatComparisonValue(r.me, r.compact),
          oppText: formatComparisonValue(r.opp, r.compact),
          meWidth: (r.me / max) * 100,
          oppWidth: (r.opp / max) * 100,
          win: r.me >= r.opp,
        };
      }),
    };
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.clearTimelineTimer());
    // Quando o placar chega (ou muda de partida), monta a análise do coach.
    effect(() => {
      const game = this.game();
      if (game) untracked(() => void this.analyze(game));
    });
  }

  /** Busca histórico, monta o relatório e (se der) pede timeline + narração por IA. */
  private async analyze(game: PostGame): Promise<void> {
    if (game.gameId === this.analyzedGame) return;
    this.analyzedGame = game.gameId;
    this.clearTimelineTimer();
    this.retryContext = null;
    this.coach.set(null);
    this.coachNarration.set(null);
    this.coachTimeline.set(null);
    this.timeline.set(null);
    this.timelineTries = 0;

    const modeUpper = game.gameMode?.toUpperCase() ?? '';
    if (modeUpper === 'PRACTICETOOL' || modeUpper === 'STRAWBERRY') {
      this.timelineStatus.set('unavailable');
      this.timelineReason.set('Este modo não gera linha do tempo minuto a minuto na Riot.');
      return;
    }

    const me = game.players.find((p) => p.isMe);
    const [gameName, tagLine] = (me?.riotId ?? '').split('#');
    if (!me || !gameName || !tagLine || !window.riot) {
      this.timelineStatus.set('unavailable');
      this.timelineReason.set('Dados do jogador insuficientes para buscar a linha do tempo.');
      return;
    }

    this.timelineStatus.set('loading');
    this.timelineReason.set('');

    const state = this.lcu.state();
    let platformId = state.platformId || state.account?.platformId || '';
    if (!platformId) {
      platformId = (await window.riot.getSettings().catch(() => null))?.platformId || 'BR1';
    }

    this.coachLoading.set(true);
    try {
      // PUUID da Riot API (o do histórico), não o do cliente do LoL.
      const profile = await window.riot.findPlayer(gameName, tagLine, platformId);
      if (game.gameId !== this.analyzedGame) return;
      const matchId = `${platformId}_${game.gameId}`;
      this.retryContext = { platformId, matchId, puuid: profile.puuid, gameId: game.gameId };
      // Gráficos (sem IA): carrega a timeline em paralelo, sem travar o coach nem a tela.
      void this.loadTimeline(platformId, matchId, profile.puuid, game.gameId);
      const recent = await window.riot.getMatches(profile.puuid, platformId, 0, BASELINE_SIZE);
      if (game.gameId !== this.analyzedGame) return;
      const report = buildCoachReport(game, recent, profile.puuid);
      this.coach.set(report);
      if (!report) {
        diag('coach', { gameId: game.gameId, detail: { semRelatorio: true, partidasBase: recent.length } });
        return;
      }

      // Enriquecimento opcional (timeline + IA); nunca trava a tela nem o resto.
      const request = toCoachRequest(report, game, me, this.championName(me.championId), matchId, platformId, profile.puuid);
      const started = Date.now();
      const result = await window.riot.getCoach(request).catch(() => null);
      if (result) {
        this.coachNarration.set(result.narration);
        this.coachTimeline.set(result.timeline);
      }
      diag('coach', {
        gameId: game.gameId,
        matchId,
        ms: Date.now() - started,
        detail: { partidasBase: recent.length, narracao: !!result?.narration, timeline: !!result?.timeline },
      });
    } catch (error) {
      if (game.gameId === this.analyzedGame && !this.timeline()) {
        this.timelineStatus.set('unavailable');
        this.timelineReason.set('Linha do tempo indisponível agora (o servidor da Riot não respondeu).');
      }
      // O coach é um extra: qualquer falha apenas o deixa de fora.
      diag('falha', { gameId: game.gameId, detail: { onde: 'coach', erro: errorText(error) } });
    } finally {
      this.coachLoading.set(false);
    }
  }

  /** Arte do seu campeão no fundo do resultado. */
  protected readonly heroArt = computed(() => {
    const me = this.me();
    const champion = me ? this.ddragon.champion(me.championId) : null;
    return champion ? `url("https://ddragon.leagueoflegends.com/cdn/img/champion/centered/${champion.id}_0.jpg")` : null;
  });

  protected art(championId: number): string | null {
    const champion = this.ddragon.champion(championId);
    return champion ? `url("${this.ddragon.championLoadingUrl(champion)}")` : null;
  }

  /** Anel da nota: comprimento do traço (circunferência 2πr com r = 52). */
  protected ringDash(score: number): string {
    const length = 2 * Math.PI * 52;
    return `${(Math.max(0, Math.min(10, score)) / 10) * length} ${length}`;
  }

  protected perMinute(value: number, seconds: number): string {
    return seconds > 0 ? (value / (seconds / 60)).toFixed(1) : '0';
  }

  /** Formata um valor da métrica atual (ouro/XP em milhares; CS inteiro). */
  protected fmtValue(value: number): string {
    return this.chartMetric() === 'cs' ? String(Math.round(value)) : this.thousands(Math.round(value));
  }

  /** O mesmo com sinal (+ / −), para a vantagem vs oponente. */
  protected signedValue(value: number): string {
    const sign = value > 0 ? '+' : value < 0 ? '−' : '';
    return sign + this.fmtValue(Math.abs(value));
  }

  /** Seu time; sem você na lista (espectador), o time azul. */
  private readonly myTeam = computed(() => this.game()?.players.find((p) => p.isMe)?.teamId ?? 100);
  protected readonly me = computed(() => this.game()?.players.find((p) => p.isMe) ?? null);

  protected readonly ranking = computed(() =>
    [...(this.game()?.players ?? [])].sort((a, b) => a.rank - b.rank),
  );
  /** Ordem do pódio: 2º, 1º, 3º. */
  protected readonly podium = computed(() => {
    const [first, second, third] = this.ranking();
    return [second, first, third].filter((p): p is PostGamePlayer => !!p);
  });

  protected readonly bars = computed(() => {
    const key = this.metric();
    const players = [...(this.game()?.players ?? [])].sort((a, b) => b[key] - a[key]);
    const max = Math.max(1, ...players.map((p) => p[key]));
    return players.map((p) => ({ player: p, value: p[key], width: (p[key] / max) * 100 }));
  });

  /** Como o dano de cada time se dividiu entre os 5. */
  protected readonly damageSplit = computed(() => {
    const players = this.game()?.players ?? [];
    return [true, false].map((ally) => ({
      ally,
      players: players
        .filter((p) => (p.teamId === this.myTeam()) === ally)
        .sort((a, b) => b.damageShare - a.damageShare),
    }));
  });

  protected readonly highlights = computed<Highlight[]>(() => {
    const players = this.game()?.players ?? [];
    if (!players.length) return [];
    const top = (pick: (p: PostGamePlayer) => number) =>
      players.reduce((best, p) => (pick(p) > pick(best) ? p : best));
    const list: Highlight[] = [];
    const add = (
      title: string,
      pick: (p: PostGamePlayer) => number,
      format: (p: PostGamePlayer) => string,
      tone: Highlight['tone'] = 'good',
    ) => {
      const player = top(pick);
      if (pick(player) > 0) list.push({ title, player, value: format(player), tone });
    };
    add(
      'Mais dano',
      (p) => p.damageToChampions,
      (p) => this.thousands(p.damageToChampions),
    );
    add(
      'Mais dano recebido',
      (p) => p.damageTaken,
      (p) => this.thousands(p.damageTaken),
      'neutral',
    );
    add(
      'Mais abates',
      (p) => p.kills,
      (p) => `${p.kills} abates`,
    );
    add(
      'Melhor KDA',
      (p) => this.kdaValue(p),
      (p) => this.kda(p),
    );
    const multi = top((p) => p.largestMultiKill);
    if (multi.largestMultiKill >= 2) {
      list.push({
        title: 'Maior multiabate',
        player: multi,
        value: MULTIKILL[Math.min(5, multi.largestMultiKill)],
        tone: 'good',
      });
    }
    add(
      'Mais visão',
      (p) => p.vision,
      (p) => `${p.vision} de visão`,
    );
    add(
      'Mais ouro',
      (p) => p.gold,
      (p) => this.thousands(p.gold),
    );
    add(
      'Mais CS',
      (p) => p.cs,
      (p) => `${p.cs} CS`,
    );
    add(
      'Mais cura',
      (p) => p.healing,
      (p) => this.thousands(p.healing),
      'neutral',
    );
    add(
      'Mais dano em torres',
      (p) => p.structureDamage,
      (p) => this.thousands(p.structureDamage),
    );
    add(
      'Morreu mais',
      (p) => p.deaths,
      (p) => `${p.deaths} mortes`,
      'bad',
    );
    return list;
  });

  protected readonly title = computed(() => {
    const game = this.game();
    if (!game) return '';
    if (game.queueId) return queueName(game.queueId);
    return MODE_NAMES[game.queueType] ?? MODE_NAMES[game.gameMode] ?? 'Partida';
  });

  protected ally(player: PostGamePlayer): boolean {
    return player.teamId === this.myTeam();
  }

  protected icon(championId: number): string | null {
    const champion = this.ddragon.champion(championId);
    return champion ? this.ddragon.championIconUrl(champion) : null;
  }

  protected championName(championId: number): string {
    return this.ddragon.champion(championId)?.name ?? '';
  }

  protected name(riotId: string): string {
    return riotId.split('#')[0] || 'Jogador';
  }

  /** Rota em português no cabeçalho do coach ("jungle" -> "Selva"). */
  protected roleName(role: string | null): string | null {
    const names: Record<string, string> = { top: 'Topo', jungle: 'Selva', middle: 'Meio', bottom: 'Atirador', utility: 'Suporte' };
    return role ? (names[role.toLowerCase()] ?? null) : null;
  }

  protected kdaValue(p: PostGamePlayer): number {
    return (p.kills + p.assists) / Math.max(1, p.deaths);
  }

  protected kda(p: PostGamePlayer): string {
    return p.deaths === 0 ? 'Perfeito' : `${this.kdaValue(p).toFixed(2)} KDA`;
  }

  protected thousands(value: number): string {
    return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(Math.round(value));
  }

  protected duration(seconds: number): string {
    return `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;
  }

  protected ago(timestamp: number): string {
    const minutes = Math.max(0, Math.round((Date.now() - timestamp) / 60_000));
    if (minutes < 1) return 'agora';
    if (minutes < 60) return `há ${minutes} min`;
    const hours = Math.round(minutes / 60);
    return hours < 24 ? `há ${hours} h` : `há ${Math.round(hours / 24)} d`;
  }

  /** Cor da nota: verde a partir de 8, âmbar de 6 a 8, cinza abaixo. */
  protected scoreTone(score: number): string {
    return score >= 8 ? 'high' : score >= 6 ? 'mid' : 'low';
  }

  /** Frases da timeline do early (só as que têm dado). */
  protected readonly timelineNotes = computed<string[]>(() => {
    const t = this.coachTimeline();
    if (!t) return [];
    const notes: string[] = [];
    const s = (n: number) => (n > 0 ? `+${Math.round(n)}` : String(Math.round(n)));
    if (t.csDiff10 !== null) notes.push(`${s(t.csDiff10)} de CS vs seu oponente de rota aos 10 min.`);
    if (t.goldDiff10 !== null) notes.push(`${s(t.goldDiff10)} de ouro vs seu oponente aos 10 min.`);
    notes.push(t.deathsBefore10 > 0 ? `${t.deathsBefore10} morte(s) antes dos 10 min.` : 'Nenhuma morte antes dos 10 min.');
    if (t.firstDeathMin !== null) notes.push(`Primeira morte no minuto ${t.firstDeathMin}.`);
    return notes;
  });

  protected metricValue(m: CoachMetric): string {
    return this.fmtMetric(m.value, m.unit);
  }
  protected metricAverage(m: CoachMetric): string {
    return this.fmtMetric(m.average, m.unit);
  }
  private fmtMetric(value: number, unit: string): string {
    if (unit === 'percent') return `${Math.round(value * 100)}%`;
    if (unit === 'count') return String(Math.round(value));
    if (unit === 'ratio') return value.toFixed(2);
    return value >= 100 ? this.thousands(value) : value.toFixed(1);
  }
  /** "+12%", "−8%" ou "≈" (dentro da média), do ponto de vista de "melhor". */
  protected deltaLabel(m: CoachMetric): string {
    const pct = Math.round(m.deltaPct * 100);
    if (pct === 0) return '≈';
    return `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`;
  }

  protected hiddenLabels(): string {
    return this.layout.hiddenItems().map((item) => item.label).join(', ');
  }

  protected showAll(): void {
    for (const item of this.layout.hiddenItems()) this.layout.setVisible(item.id, true);
  }

  protected openPlayer(player: PostGamePlayer): void {
    if (player.riotId.includes('#')) {
      const state = this.lcu.state();
      this.nav.openPlayer(player.riotId, state.platformId ?? state.account?.platformId ?? null);
    }
  }
}
