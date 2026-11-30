// Espelha electron/settings.ts e electron/main.ts.
export type GameWindowMode = 'fullscreen' | 'windowed' | 'borderless' | 'unknown';
export type InvisibleStatus = 'online' | 'offline' | 'mobile';
export type InvisibleStartupStatus = InvisibleStatus | 'last';
export type RankedQueue = 'solo' | 'flex';

/** Espelha electron/lcu/friends-ranking.ts. O cliente não informa derrotas de outros jogadores. */
export interface FriendQueueRank {
  tier: string;
  division: string;
  lp: number;
  ladder: number;
  wins: number;
  peakTier: string;
  peakDivision: string;
  previousTier: string;
  previousDivision: string;
}

export interface FriendRecent {
  weekWins: number;
  weekLosses: number;
  /** Positivo = vitórias seguidas, negativo = derrotas seguidas. */
  streak: number;
  lastPlayed: number | null;
}

export interface FriendRankRow {
  puuid: string;
  gameName: string;
  tagLine: string;
  icon: number;
  availability: string;
  gameStatus: string;
  isMe: boolean;
  ranks: Record<RankedQueue, FriendQueueRank | null>;
  /** null enquanto o histórico deste amigo ainda não foi lido. */
  recent: Record<RankedQueue, FriendRecent> | null;
  weekLp: Record<RankedQueue, number | null>;
}

export interface FriendsRanking {
  rows: FriendRankRow[];
  weekStart: number;
  baseTakenAt: number;
  fetchedAt: number;
  historyPending: boolean;
  /** Ranking salvo na tela enquanto a versão nova é lida em segundo plano. */
  refreshing?: boolean;
}

export interface RadarPoint {
  u: number;
  v: number;
  gameTime: number;
  zone: string;
  confidence: number;
}

export interface JungleRadarState {
  active: boolean;
  black: boolean;
  championKey: string | null;
  championName: string | null;
  lastSeen: RadarPoint | null;
  trail: RadarPoint[];
}

/** Espelha electron/lcu/rank-tracker.ts. */
export interface RankEntry {
  at: number;
  queue: RankedQueue;
  tier: string;
  division: string;
  lp: number;
  lpChange: number;
  win: boolean | null;
  championId: number;
  note: 'promo' | 'demote' | null;
}

export interface Preferences {
  autoAccept: boolean;
  appearOffline: boolean;
  invisibleStatus: InvisibleStatus;
  invisibleStartupStatus: InvisibleStartupStatus;
  invisibleLobbyChat: boolean;
  autoNavigate: boolean;
  matchMode: boolean;
  matchModeWindow: boolean;
  matchModeFullscreen: boolean;
  focusOnChampSelect: boolean;
  autoRunes: boolean;
  minimizeToTray: boolean;
  startWithWindows: boolean;
  showAsRiftUser: boolean;
  chatObjectiveAlerts: boolean;
  voiceAlerts: boolean;
  voiceVolume: number;
  appShortcut: boolean;
  liveRead: boolean;
  liveReadVoice: boolean;
  jungleHotkeys: boolean;
  jungleRadar: boolean;
  screenVision: boolean;
  visionSamples: boolean;
  autoJungle: boolean;
  sendErrorReports: boolean;
  detailedDiagnostics: boolean;
  telegramReadyCheck: boolean;
  telegramChampion: boolean;
  telegramGameStart: boolean;
  telegramGameEnd: boolean;
}

export interface AppInfo {
  version: string;
  /** Mostra e esconde o app de qualquer lugar ("Ctrl+Shift+R"). Ausente em versões antigas. */
  appShortcut?: string;
  /** Atalhos da selva na partida ("Ctrl+Alt+1" -> "Seu azul"). */
  jungleHotkeys?: Array<{ keys: string; label: string }>;
  buildsDirectory: string;
  /** Instalado pela Microsoft Store: a Store atualiza e o Windows cuida da inicialização. */
  store?: boolean;
}

/** Imagem gerada a partir de um pedaço da tela (card de compartilhar). */
export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ReleaseInfo {
  version: string;
  file: string;
  sha256: string;
  size: number;
  notes: string[];
}

export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'available'; release: ReleaseInfo }
  | { state: 'downloading'; release: ReleaseInfo; progress: number }
  | { state: 'error'; message: string };

export interface AppBridge {
  info(): Promise<AppInfo>;
  getPreferences(): Promise<Preferences>;
  setPreferences(changes: Partial<Preferences>): Promise<Preferences>;
  openBuildsFolder(): Promise<void>;
  /** Versão da Store: abre Configurações > Aplicativos > Inicialização do Windows. */
  openStartupSettings?(): Promise<void>;
  /** Estado da inicialização com o Windows (pacote: StartupTask). Ausente no celular. */
  startupState?(): Promise<string>;
  /** Versão da Store: abre a página de avaliação na Microsoft Store. */
  openStoreReview?(): Promise<void>;
  /** Envia um erro ao servidor (anônimo), respeitando a preferência da pessoa. */
  report(context: string, message: string, stack?: string): Promise<void>;
  /** Diagnóstico detalhado (só tem efeito com a opção ligada). Ausente no celular. */
  diagEvent?(kind: string, fields?: unknown): Promise<void>;
  /** Histórico de PDL das partidas ranqueadas (registrado localmente). */
  rankHistory(): Promise<RankEntry[]>;
  onRankUpdated(callback: () => void): () => void;
  /** Ranking dos amigos, lido do cliente do LoL. Ausente no celular. */
  friendsRanking?(force?: boolean): Promise<FriendsRanking>;
  onFriendsUpdated?(callback: () => void): () => void;
  launchLeague(): Promise<
    'riot-client' | 'already-open' | 'started' | 'restart-required' | 'restarted' | 'waiting' | 'declined' | null
  >;
  /** O LoL está aberto sem o modo invisível (aberto pelo atalho da Riot). Só no PC. */
  invisibleMissing?(): Promise<boolean>;
  onInvisibleMissing?(callback: (missing: boolean) => void): () => void;
  /** Fecha o LoL e o Riot Client e abre de novo já invisível (sai da sala, se houver). Só no PC. */
  restartInvisible?(): Promise<'restarted' | 'waiting' | 'declined' | 'not-needed'>;
  onAutoAccepted(callback: (timestamp: number) => void): () => void;
  onPreferencesChanged(callback: (preferences: Preferences) => void): () => void;
  onAutoRunesApplied(callback: (result: { championId: number; pageName: string }) => void): () => void;
  gameWindowMode(): Promise<GameWindowMode>;
  /** Modo partida: aumenta a janela (true) ou volta ao tamanho de antes (false). App antigo não tem. */
  /** true = janela aumentada; 'fullscreen' = tela cheia (carregamento e jogo); false = tamanho de antes. */
  setMatchWindow?(mode: boolean | 'fullscreen'): Promise<void>;
  updateStatus(): Promise<UpdateStatus>;
  checkUpdate(): Promise<UpdateStatus>;
  /** false = adiada pelo usuário na confirmação (durante a seleção ou a partida). */
  installUpdate(): Promise<boolean | void>;
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void;
  /** A janela entrou ou saiu da tela cheia (modo partida). Só no PC. */
  onFullscreenChanged?(callback: (fullscreen: boolean) => void): () => void;
  /** Frase para falar em voz alta (avisos de objetivos da partida). Só no PC. */
  onSpeak?(callback: (text: string) => void): () => void;
  /** Atalho da selva apertado no jogo ("ally:red"). Só no PC. */
  onJungleMark?(callback: (camp: string) => void): () => void;
  /** Campo da selva que o app viu morrer pela tela (timer lido do minimapa). Só no PC. */
  onJungleAuto?(callback: (camp: { key: string; backAt: number; exact: boolean }) => void): () => void;
  /** Estado atual do Radar do Jungler inimigo (Nível 2). Funciona no PC e no Android pareado. */
  getJungleRadar?(): Promise<JungleRadarState | null>;
  onJungleRadar?(callback: (state: JungleRadarState) => void): () => void;
  /** Recorte do minimapa agora (JPEG em base64); null fora da partida. Só no PC. */
  visionMinimap?(): Promise<{ jpeg: string; black: boolean } | null>;
  /** Troca o jogo para Sem bordas pela API do cliente (vale na próxima partida). Só no PC. */
  setBorderless?(): Promise<'changed' | 'already' | 'in-game' | 'no-client'>;
  visionStatus?(): Promise<{ black: boolean | null; samples: number; folder: string }>;
  openVisionSamples?(): Promise<void>;
  /** Copia (ou salva) como imagem um pedaço da janela. false = cancelado. Só no PC. */
  captureImage?(rect: CaptureRect, action: 'copy' | 'save', fileName: string): Promise<boolean>;
}

declare global {
  interface Window {
    app?: AppBridge;
  }
}
