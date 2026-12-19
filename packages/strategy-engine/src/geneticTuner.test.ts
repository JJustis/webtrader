import { describe, it, expect } from "vitest";
import { GeneticTuner } from "./geneticTuner.js";
import { GENOME_BOUNDS } from "@cpptrader/shared";

describe("GeneticTuner", () => {
  it("starts with a population respecting gene bounds", () => {
    const tuner = new GeneticTuner(6, 5, 3);
    const g = tuner.current();
    expect(g.buffer_pct).toBeGreaterThanOrEqual(GENOME_BOUNDS.buffer_pct.min);
    expect(g.buffer_pct).toBeLessThanOrEqual(GENOME_BOUNDS.buffer_pct.max);
    expect(g.cooldown_sec).toBeGreaterThanOrEqual(GENOME_BOUNDS.cooldown_sec.min);
    expect(g.cooldown_sec).toBeLessThanOrEqual(GENOME_BOUNDS.cooldown_sec.max);
    expect(g.momentum_guard_pct).toBeGreaterThanOrEqual(GENOME_BOUNDS.momentum_guard_pct.min);
    expect(g.momentum_guard_pct).toBeLessThanOrEqual(GENOME_BOUNDS.momentum_guard_pct.max);
  });

  it("evolves exactly every `evolveEvery` recorded trades, incrementing generation", () => {
    const tuner = new GeneticTuner(6, 5, 3);
    expect(tuner.generationNumber()).toBe(0);
    for (let i = 0; i < 4; i++) tuner.recordTrade(1.0);
    expect(tuner.generationNumber()).toBe(0);
    tuner.recordTrade(1.0); // 5th trade triggers evolve()
    expect(tuner.generationNumber()).toBe(1);
  });

  it("every Nth trade (validationEveryNth) goes to validation, not training", () => {
    const tuner = new GeneticTuner(6, 100, 3); // evolveEvery huge so it never triggers mid-test
    // trade_count becomes 1,2,3,4,5... ; every 3rd (3, 6, 9) -> validation
    for (let i = 1; i <= 3; i++) tuner.recordTrade(10.0);
    // After 3 trades: 2 training (#1,#2), 1 validation (#3)
    expect(tuner.currentValidationFitness()).toBe(10.0);
  });

  it("post-evolution population stays within bounds after many generations", () => {
    const tuner = new GeneticTuner(6, 3, 3);
    for (let i = 0; i < 300; i++) {
      tuner.recordTrade(Math.random() * 20 - 10);
    }
    const g = tuner.current();
    expect(g.buffer_pct).toBeGreaterThanOrEqual(GENOME_BOUNDS.buffer_pct.min);
    expect(g.buffer_pct).toBeLessThanOrEqual(GENOME_BOUNDS.buffer_pct.max);
    expect(tuner.generationNumber()).toBeGreaterThan(50);
  });

  it("restore() round-trips exportState() exactly", () => {
    const tuner = new GeneticTuner(6, 5, 3);
    for (let i = 0; i < 12; i++) tuner.recordTrade(i % 2 === 0 ? 5 : -5);
    const state = tuner.exportState();

    const restored = new GeneticTuner(6, 5, 3);
    restored.restore(state);
    expect(restored.exportState()).toEqual(state);
    expect(restored.current()).toEqual(tuner.current());
  });

  it("restore() ignores a population-size mismatch", () => {
    const tuner = new GeneticTuner(6, 5, 3);
    const before = tuner.exportState();
    const wrongSize = new GeneticTuner(4, 5, 3);
    const wrongState = wrongSize.exportState();
    tuner.restore(wrongState);
    expect(tuner.exportState()).toEqual(before);
  });
});

describe("trainOnDay -- simulation-only batch training", () => {
  it("scores every genome and evolves one generation per pass", () => {
    const tuner = new GeneticTuner(6);
    const before = tuner.populationView().map((g) => ({ ...g }));
    expect(before.length).toBe(6);
    // Genome 0 is perfect, the rest capture nothing.
    const scores = [1, 0, 0, 0, 0, 0];
    tuner.trainOnDay(scores);
    expect(tuner.generationNumber()).toBe(1);
    expect(tuner.populationView().length).toBe(6);
    // The perfect genome survives as a top-ranked genome.
    const survivors = tuner.populationView();
    expect(survivors.some((g) => g.buffer_pct === before[0].buffer_pct && g.cooldown_sec === before[0].cooldown_sec)).toBe(true);
  });

  it("ignores a score list of the wrong size", () => {
    const tuner = new GeneticTuner(6);
    tuner.trainOnDay([1, 0, 0]);
    expect(tuner.generationNumber()).toBe(0);
  });

  it("clamps out-of-range captures", () => {
    const tuner = new GeneticTuner(6);
    expect(() => tuner.trainOnDay([5, -3, 1, 1, 1, 1])).not.toThrow();
    expect(tuner.generationNumber()).toBe(1);
  });
});
