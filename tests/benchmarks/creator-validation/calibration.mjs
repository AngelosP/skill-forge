import { pathToFileURL } from 'node:url';
import { bootstrapDifference, randomGenerator } from './analysis.mjs';

const SCENARIOS = [
  { name: 'independent-executions', draftEffect: 0, setEffect: 0, caseEffect: 0, interaction: 0, paired: false, repeated: false },
  { name: 'round-draft-effects', draftEffect: 0.3, setEffect: 0, caseEffect: 0, interaction: 0, paired: true, repeated: false },
  { name: 'case-and-case-set-effects', draftEffect: 0, setEffect: 0.2, caseEffect: 0.1, interaction: 0, paired: true, repeated: false },
  { name: 'crossed-interaction', draftEffect: 0.1, setEffect: 0.1, caseEffect: 0.05, interaction: 0.05, paired: true, repeated: false },
  { name: 'crossed-interaction-locked-repeats', draftEffect: 0.1, setEffect: 0.1, caseEffect: 0.05, interaction: 0.05, paired: true, repeated: true },
];
const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

function syntheticDifferences(delta, scenario, random) {
  const sign = () => random() < 0.5 ? -1 : 1;
  const drafts = Array.from({ length: 6 }, () => scenario.draftEffect * sign());
  const sets = Array.from({ length: 3 }, () => scenario.setEffect * sign());
  const cases = Array.from({ length: 6 }, () => scenario.caseEffect * sign());
  const differences = new Float64Array(72);
  let index = 0;
  for (let d = 0; d < 6; d++) for (let s = 0; s < 3; s++) for (let c = 0; c < 2; c++) {
    const probability = 0.3 + delta + drafts[d] + sets[s] + cases[s * 2 + c] + scenario.interaction * sign();
    if (probability < -1e-12 || probability > 1 + 1e-12) throw new Error('Unbounded synthetic probability');
    let previous;
    for (let r = 0; r < 2; r++) {
      if (scenario.repeated && r === 1) differences[index++] = previous;
      else {
        const baseDraw = random();
        const candidateDraw = scenario.paired ? baseDraw : random();
        previous = Number(candidateDraw < probability) - Number(baseDraw < 0.3);
        differences[index++] = previous;
      }
    }
  }
  return differences;
}

export function calibrate() {
  const seed = 170021;
  const experiments = 200;
  const bootstrapReplicates = 1000;
  const random = randomGenerator(seed);
  const scenarios = [];
  for (const scenario of SCENARIOS) for (const trueDifference of [0, 0.1, 0.2]) {
    let covered = 0;
    let improved = 0;
    let noDemonstrated = 0;
    const widths = [];
    const estimates = [];
    for (let experiment = 0; experiment < experiments; experiment++) {
      const differences = syntheticDifferences(trueDifference, scenario, random);
      const point = average(differences);
      const interval = bootstrapDifference(differences, { bootstrapReplicates, seed: Math.floor(random() * 4294967296) });
      covered += Number(interval.lower <= trueDifference && interval.upper >= trueDifference);
      improved += Number(point >= 0.1 && interval.lower > 0);
      noDemonstrated += Number(!(point >= 0.1 && interval.lower > 0) && interval.upper < 0.1);
      widths.push(interval.upper - interval.lower);
      estimates.push(point);
    }
    const coverage = covered / experiments;
    scenarios.push({
      ...scenario, trueDifference, experiments, coverage,
      counts: { covered, improved, noDemonstrated, inconclusive: experiments - improved - noDemonstrated },
      coverageMonteCarloSE: Math.sqrt(coverage * (1 - coverage) / experiments),
      undercoverage: coverage < 0.95,
      improvedRate: improved / experiments,
      improvedMonteCarloSE: Math.sqrt(improved / experiments * (1 - improved / experiments) / experiments),
      falsePositiveRate: trueDifference === 0 ? improved / experiments : null,
      detectionRate: trueDifference > 0 ? improved / experiments : null,
      noDemonstratedRate: noDemonstrated / experiments,
      noDemonstratedMonteCarloSE: Math.sqrt(noDemonstrated / experiments * (1 - noDemonstrated / experiments) / experiments),
      inconclusiveRate: (experiments - improved - noDemonstrated) / experiments,
      inconclusiveMonteCarloSE: Math.sqrt((experiments - improved - noDemonstrated) / experiments * (improved + noDemonstrated) / experiments / experiments),
      meanEstimate: average(estimates), meanIntervalWidth: average(widths),
    });
  }
  const draftLocked = Float64Array.from({ length: 72 }, (_, index) => Math.floor(index / 12) < 3 ? 1 : 0);
  const setLocked = Float64Array.from({ length: 72 }, (_, index) => Math.floor(index % 12 / 4) === 0 ? 1 : 0);
  const controls = [
    { name: 'identical-arms', differences: new Float64Array(72) },
    { name: 'constant-unit-effect', differences: new Float64Array(72).fill(1) },
    { name: 'six-drafts-not-72-independent-drafts', differences: draftLocked },
    { name: 'three-case-sets-not-72-independent-cases', differences: setLocked },
  ].map(({ name, differences }) => ({
    name, point: average(differences),
    uncertainty: bootstrapDifference(differences, { bootstrapReplicates: 10000, seed }),
  }));
  return {
    syntheticOnly: true, seed, experimentsPerScenario: experiments, bootstrapReplicates,
    scenarioCount: scenarios.length, totalExperiments: experiments * scenarios.length,
    totalBootstrapReplicates: experiments * scenarios.length * bootstrapReplicates + 40000,
    screenRule: 'point >= 0.10 and lower > 0: improved in this screen; otherwise upper < 0.10: no demonstrated improvement; else inconclusive. Complete information only.',
    uncertaintyInterpretation: 'Exploratory percentile intervals, NOT assured 95% coverage.',
    anyUndercoverage: scenarios.some((scenario) => scenario.undercoverage),
    limitations: [
      'Only 200 experiments per scenario; coverage and detection have Monte Carlo uncertainty.',
      'Monte Carlo SEs are plug-in binomial estimates; zero SE at an observed boundary does not establish certainty.',
      'Bounded Bernoulli scenarios are not evidence of adequate coverage for real creator outcomes.',
      'Six draft rounds and three case sets cannot establish population-level improvement.',
      'True differences average over new synthetic draft/set effects; sampled finite-panel effects vary.',
      'No missingness, stopping, author failures, selection effects, or data-adaptive rule tuning simulated.',
      'Undercoverage flag is descriptive coverage < 0.95, not a significance test.',
    ],
    controls, scenarios,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(`${JSON.stringify(calibrate(), null, 2)}\n`);
}
