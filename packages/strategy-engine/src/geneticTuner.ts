import { Genome, GENOME_BOUNDS } from "@cpptrader/shared";

// Faithful port of c++trader/src/strategies/GeneticTuner.{h,cpp}.
// Evolves a user's buffer_pct/cooldown_sec/momentum_guard_pct from
// their own real trade outcomes. Per-user state (see plan: the GA
// evolves on that specific user's realized P&L sequence and cannot be
// shared across users) -- one instance of this class per user account.

function uniform(lo: number, hi: number): number {
  return lo + Math.random() * (hi - lo);
}

function randIndex(n: number): number {
  return Math.floor(Math.random() * n);
}

function randomGenome(): Genome {
  return {
    buffer_pct: uniform(GENOME_BOUNDS.buffer_pct.min, GENOME_BOUNDS.buffer_pct.max),
    cooldown_sec: uniform(GENOME_BOUNDS.cooldown_sec.min, GENOME_BOUNDS.cooldown_sec.max),
    momentum_guard_pct: uniform(GENOME_BOUNDS.momentum_guard_pct.min, GENOME_BOUNDS.momentum_guard_pct.max),
  };
}

function avgFitness(samples: number[]): number {
  if (samples.length === 0) return 0.0;
  return samples.reduce((a, b) => a + b, 0) / samples.length;
}

function crossover(a: Genome, b: Genome): Genome {
  return {
    buffer_pct: Math.random() < 0.5 ? a.buffer_pct : b.buffer_pct,
    cooldown_sec: Math.random() < 0.5 ? a.cooldown_sec : b.cooldown_sec,
    momentum_guard_pct: Math.random() < 0.5 ? a.momentum_guard_pct : b.momentum_guard_pct,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function mutate(g: Genome, rate = 0.3, strength = 0.25): Genome {
  const maybe = (v: number, lo: number, hi: number): number => {
    if (uniform(0, 1) < rate) {
      const span = hi - lo;
      return clamp(v + uniform(-1, 1) * span * strength, lo, hi);
    }
    return v;
  };
  return {
    buffer_pct: maybe(g.buffer_pct, GENOME_BOUNDS.buffer_pct.min, GENOME_BOUNDS.buffer_pct.max),
    cooldown_sec: maybe(g.cooldown_sec, GENOME_BOUNDS.cooldown_sec.min, GENOME_BOUNDS.cooldown_sec.max),
    momentum_guard_pct: maybe(
      g.momentum_guard_pct,
      GENOME_BOUNDS.momentum_guard_pct.min,
      GENOME_BOUNDS.momentum_guard_pct.max
    ),
  };
}

export interface GeneticTunerState {
  population: Genome[];
  trainFitness: number[][];
  validationFitness: number[][];
  tradeCount: number;
  bestIdx: number;
  tradesSinceEvolve: number;
  generation: number;
}

export class GeneticTuner {
  private populationSize: number;
  private evolveEvery: number;
  private validationEveryNth: number;

  private population: Genome[];
  private trainFitness: number[][];
  private validationFitness: number[][];
  private tradeCount = 0;
  private bestIdx = 0;
  private tradesSinceEvolve = 0;
  private generation = 0;

  constructor(populationSize = 6, evolveEvery = 5, validationEveryNth = 3) {
    this.populationSize = populationSize;
    this.evolveEvery = evolveEvery;
    this.validationEveryNth = validationEveryNth;
    this.population = Array.from({ length: populationSize }, randomGenome);
    this.trainFitness = Array.from({ length: populationSize }, () => []);
    this.validationFitness = Array.from({ length: populationSize }, () => []);
  }

  current(): Genome {
    return this.population[this.bestIdx];
  }

  // Read-only view of the whole population -- simulation accounts
  // score every genome against the same replayed day of swings.
  populationView(): Genome[] {
    return this.population;
  }

  // Simulation-only batch training: every genome is scored against
  // the SAME replayed day of possible buy/sell pairs (avgCaptures[i]
  // = genome i's average swing capture over that day, 0..1), then one
  // full generation evolves. This is the fast path a simulation-only
  // account uses -- no real trades needed, one generation per pass.
  trainOnDay(avgCaptures: number[]): void {
    if (avgCaptures.length !== this.populationSize) return;
    for (let i = 0; i < this.populationSize; i++) {
      this.trainFitness[i].push(clamp(avgCaptures[i], 0, 1));
    }
    this.tradeCount += this.populationSize;
    this.evolve();
  }

  currentValidationFitness(): number {
    return avgFitness(this.validationFitness[this.bestIdx]);
  }

  generationNumber(): number {
    return this.generation;
  }

  // Call once per closed position with its realized P&L.
  recordTrade(pnl: number): void {
    this.pushFitness(pnl);
  }

  // Swing-capture training: fitness = the share of the window's
  // theoretical maximum profit the account's real trades captured
  // (0..1, see backtest.ts's swingCapture). Feeding this alongside raw
  // P&L makes the GA evolve toward wide-swing captures -- lowball
  // entries that ride the whole swing -- instead of penny-to-penny
  // trades that only ever catch the first tick of a trend.
  recordSwingCapture(capture: number): void {
    this.pushFitness(Math.max(0, Math.min(1, capture)) * 10.0); // 0..10: a perfect capture outranks a $1 scalp
  }

  private pushFitness(sample: number): void {
    this.tradeCount++;
    if (this.tradeCount % this.validationEveryNth === 0) {
      this.validationFitness[this.bestIdx].push(sample);
    } else {
      this.trainFitness[this.bestIdx].push(sample);
    }
    this.tradesSinceEvolve++;
    if (this.tradesSinceEvolve >= this.evolveEvery) {
      this.evolve();
      this.tradesSinceEvolve = 0;
    }
  }

  private evolve(): void {
    this.generation++;
    const rankingFitness = (i: number): number =>
      this.validationFitness[i].length === 0
        ? avgFitness(this.trainFitness[i])
        : avgFitness(this.validationFitness[i]);

    const ranked = Array.from({ length: this.populationSize }, (_, i) => i);
    ranked.sort((a, b) => rankingFitness(b) - rankingFitness(a));

    const survivorCount = Math.max(2, Math.floor(this.populationSize / 2));
    const survivors = ranked.slice(0, survivorCount);

    const newPop: Genome[] = survivors.map((i) => this.population[i]);
    const newTrainFit: number[][] = survivors.map((i) => this.trainFitness[i]);
    const newValFit: number[][] = survivors.map((i) => this.validationFitness[i]);

    while (newPop.length < this.populationSize) {
      const ia = survivors[randIndex(survivors.length)];
      const ib = survivors[randIndex(survivors.length)];
      const child = mutate(crossover(this.population[ia], this.population[ib]));
      newPop.push(child);
      newTrainFit.push([]);
      newValFit.push([]);
    }

    this.population = newPop;
    this.trainFitness = newTrainFit;
    this.validationFitness = newValFit;
    this.bestIdx = 0; // ranked[0]'s genome is now population[0]
  }

  reset(): void {
    this.population = Array.from({ length: this.populationSize }, randomGenome);
    this.trainFitness = Array.from({ length: this.populationSize }, () => []);
    this.validationFitness = Array.from({ length: this.populationSize }, () => []);
    this.tradeCount = 0;
    this.bestIdx = 0;
    this.tradesSinceEvolve = 0;
    this.generation = 0;
  }

  // For persistence (ga_state table) -- plain data in/out, same
  // separation of concerns as the C++ version (GeneticTuner itself
  // knows nothing about JSON/DB format).
  exportState(): GeneticTunerState {
    return {
      population: this.population,
      trainFitness: this.trainFitness,
      validationFitness: this.validationFitness,
      tradeCount: this.tradeCount,
      bestIdx: this.bestIdx,
      tradesSinceEvolve: this.tradesSinceEvolve,
      generation: this.generation,
    };
  }

  restore(state: GeneticTunerState): void {
    if (state.population.length !== this.populationSize) {
      return; // size mismatch -- ignore, keep current fresh population
    }
    this.population = state.population;
    this.trainFitness = state.trainFitness;
    this.validationFitness = state.validationFitness;
    this.tradeCount = state.tradeCount;
    this.bestIdx = clamp(state.bestIdx, 0, this.populationSize - 1);
    this.tradesSinceEvolve = state.tradesSinceEvolve;
    this.generation = state.generation;
  }
}
