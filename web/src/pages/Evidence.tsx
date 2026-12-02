import { BlandAltman, CallBars, RateScatter, RiskCoverage, type CallRow, type ClipRow } from '../charts/charts';
import ev from '../data/evidence.json';
import './evidence.css';

const pct = (v: number, d = 0) => `${(v * 100).toFixed(d)}%`;
const f2 = (v: number) => v.toFixed(2);
const f1 = (v: number) => v.toFixed(1);
const ci = (c: number[], f = f2) => `${f(c[0])}–${f(c[1])}`;

type Imci = { pos: { n: number; fast: number; notfast: number; recount: number }; neg: { n: number; fast: number; notfast: number; recount: number } };
/** VEP tables store shares, AIR tables store counts: normalise to counts. */
const counts = (t: Imci, shares: boolean) => {
  const c = (g: Imci['pos']) => (shares
    ? { n: g.n, fast: Math.round(g.fast * g.n), notfast: Math.round(g.notfast * g.n), recount: Math.round(g.recount * g.n) }
    : g);
  return { pos: c(t.pos), neg: c(t.neg) };
};

const ppv = (t: ReturnType<typeof counts>) => {
  const n = t.pos.fast + t.neg.fast;
  return n ? `${pct(t.pos.fast / n)} (${t.pos.fast}/${n})` : 'n/a';
};

interface Baseline { mae: number; mae_ci: number[]; within2: number; mae_fold: number; paired_vs_tally?: { delta: number; delta_ci: number[]; p_boot: number; wilcoxon_p: number | null; subjects_a_better: number; n_subjects: number } }
interface StressMetric { version: string; cond: string; n: number; mae: number; within2: number; coverage90: number; gate_recount: number; accepted_n: number; accepted_mae: number | null }

export function Evidence() {
  const clips = ev.clips as ClipRow[];
  const v = ev.vep;
  const policy = v.review_policy;
  const displayed = policy.display_without_manual;
  const t1 = counts(v.test.s1.imci as Imci, true), t2 = counts(v.test.s2.imci as Imci, true);
  const s1all = counts(v.stage1.imci as Imci, true);
  const r6 = ev.rules.v6, r51 = ev.rules.v51;
  const air6 = (['40', '50', '60'] as const).map((T) => ({ T, ...r6.imci[T] }));
  const callRows = (name: string, note: string, g: { fast: number; notfast: number; recount: number }, positive: boolean): CallRow =>
    ({ name, note, fast: g.fast, notfast: g.notfast, recount: g.recount, positive });
  const base = (ev as unknown as { baselines?: { n_clips: number; methods: Record<string, Record<string, Baseline>> } }).baselines;
  const bRef = base?.methods.ref_win;
  const paired = v.test.paired;
  const vepAbove60 = v.stage1.by_ref_rate['[60, 200)'];
  const d7 = ev.v7_development;
  const stress = (ev as unknown as { robustness_ts?: { complete: boolean; n_subjects: number; metrics: StressMetric[] } }).robustness_ts;
  const acceptedStress = (r: StressMetric) => r.accepted_mae === null ? 'n/a (0)' : `${f2(r.accepted_mae)} (${r.accepted_n})`;
  return (
    <main className="shell evidence">
      <header className="e-head">
        <span className="eyebrow">Evidence</span>
        <h1>From sleeping infants to clinic video</h1>
        <p className="lede">
          Two tests. AIR-400 (WACV 2026): {ev.n_clips} one-minute videos of {ev.n_subjects} sleeping infants with every breath
          marked, scored with strictly nested cross-validation so no infant ever informs its own result. Then VEP: {v.n} children
          aged 0–59 months filmed in {v.facilities} Bangladeshi health facilities, counted by an expert panel. The first rule was
          committed before any VEP scoring. We then used 137 children for development and reserved 195 at the other sites for the v6 test.
          Stage 1 had already scored these children, and three of their clips were inspected in the failure review.
        </p>
      </header>

      <section className="stats" aria-label="Headline results">
        <div><span className="eyebrow">Error, sleeping infants</span><b className="num">{f2(ev.all.mae)}</b><small>breaths/min, all {ev.n_clips} clips<br />95% CI {ci(ev.all.mae_ci)}, by infant</small></div>
        <div><span className="eyebrow">Error, held-out clinics</span><b className="num">{f2(v.test.all.mae)}</b><small>breaths/min, {v.test.n} children<br />95% CI {ci(v.test.all.mae_ci)}, by child</small></div>
        <div><span className="eyebrow">Fast breathing missed</span><b className="num">{pct(v.test.s2.imci.miss, 1)}</b><small>{t2.pos.notfast} of {t2.pos.n} children, held-out clinics<br />was {pct(v.test.s1.imci.miss)} before the safety rule</small></div>
        <div><span className="eyebrow">Unresolved without a manual tally</span><b className="num">{pct(displayed.recount / policy.children, 1)}</b><small>{displayed.recount} of {policy.children} archived clips under the manual-confirmation rule</small></div>
      </section>

      <section className="fig">
        <div className="text">
          <h2>What manual counting can achieve</h2>
          <p>
            In a separate Bangladesh field study, trained community providers counted breaths for 110 of 123 children. Among
            103 children with both a provider count and expert consensus, 80 counts were within 2 breaths/min and providers identified
            all 12 fast-breathing children. That study used live counts in community clinics. Tally's evaluation uses archived video.
            {' '}<a href="https://doi.org/10.1186/s12982-026-01513-0">Bangladesh field study</a>
          </p>
        </div>
      </section>

      <section className="fig">
        <div className="text">
          <h2>Outside the lab: {v.n} children in three clinics</h2>
          <p>
            VEP (Khan et al., CC BY 4.0) holds one-minute videos of children under five, recorded on phones at a Dhaka teaching
            hospital, a sub-district health complex and community clinics in Zakiganj, with breaths counted on video by an expert
            panel. These children are awake, sometimes crying, held by a parent, and filmed by hand.
          </p>
          <p>
            <b>Stage 1</b>, the rule frozen before VEP was opened: error {f1(v.stage1.all.mae)} breaths/min on every clip, median {f1(v.stage1.all.medae)}.
            Below 40 breaths/min it works almost as well as on sleeping infants. Above 60 it fails: on {vepAbove60.n} children it reads
            {' '}{f1(Math.abs(vepAbove60.bias))} breaths/min low on average, locking onto slow body sway instead of fast, shallow breathing.
            {' '}{s1all.pos.notfast} of {s1all.pos.n} fast-breathing children were called &ldquo;not fast&rdquo;.
          </p>
          <p>
            <b>Stage 2</b>. We split VEP by site before changing anything: the Dhaka hospital for development, the two Zakiganj sites
            held out. A new rule refuses to rule out fast breathing while the consensus spectrum still shows a strong rhythm above
            the cut-off, and its ranges are calibrated on clinic video. It was chosen by a criterion written down in advance,
            committed, and then run once on the {v.test.n} held-out children.
          </p>
        </div>
        <div className="legend-row">
          <span><i className="sw fast" />Called fast</span>
          <span><i className="sw recount" />Asked for a recount</span>
          <span><i className="sw notfast" />Called not fast</span>
          <span><i className="sw miss" />Not fast, but the child was breathing fast (a miss)</span>
        </div>
        <div className="chart-scroll wide"><CallBars rows={[
          callRows('Fast breathing, stage 1', `${t1.pos.n} children at or above their IMCI cut-off`, t1.pos, true),
          callRows('Fast breathing, stage 2', 'same children, safety rule', t2.pos, true),
          callRows('Not fast, stage 1', `${t1.neg.n} children below the cut-off`, t1.neg, false),
          callRows('Not fast, stage 2', 'same children, safety rule', t2.neg, false),
        ]} /></div>
        <div className="table-wrap">
          <table className="vep-table">
            <thead><tr><th>Held-out clinics, {v.test.n} children, every clip counted</th><th>Stage 1</th><th>Stage 2</th></tr></thead>
            <tbody>
              <tr><td>Missed fast breathing (called not fast)</td><td className="num">{pct(v.test.s1.imci.miss, 1)}</td><td className="num better">{pct(v.test.s2.imci.miss, 1)}</td></tr>
              <tr><td>Fast breathing called fast</td><td className="num">{pct(v.test.s1.imci.strict, 1)}</td><td className="num better">{pct(v.test.s2.imci.strict, 1)}</td></tr>
              <tr><td>Fast breathing not missed (fast or recount)</td><td className="num">{pct(v.test.s1.imci.referral, 1)}</td><td className="num better">{pct(v.test.s2.imci.referral, 1)}</td></tr>
              <tr><td>&ldquo;Fast&rdquo; calls that were right</td><td className="num">{ppv(t1)}</td><td className="num">{ppv(t2)}</td></tr>
              <tr><td>90% range contained the expert count</td><td className="num">{pct(v.test.s1.cov90, 1)}</td><td className="num better">{pct(v.test.s2.cov90, 1)}</td></tr>
              <tr><td>Asked for a recount</td><td className="num">{pct(v.test.s1.imci.recount)}</td><td className="num">{pct(v.test.s2.imci.recount)}</td></tr>
            </tbody>
          </table>
        </div>
        <p className="caption">
          Paired on the same children (exact McNemar): misses {paired.miss.s1} → {paired.miss.s2} (p = {paired.miss.mcnemar_p.toFixed(2)});
          fast calls {paired.strict.s1} → {paired.strict.s2} (p = {paired.strict.mcnemar_p.toFixed(3)}). The pre-registered target was a miss
          rate of 5% or less; stage 2 reached {pct(v.test.s2.imci.miss, 1)}, so the target was not met. The price is more recounts: about two in three
          clinic clips. Rate error is unchanged ({f2(v.test.all.mae)} breaths/min, 95% CI {ci(v.test.all.mae_ci)}), because only the range and the decision changed.
        </p>
        <div className="legend-row">
          <span><i className="sw ok" />Committed call (fast or not fast)</span>
          <span><i className="sw no" />Recount requested</span>
          <span><i className="sw line" />IMCI cut-offs 40, 50, 60</span>
        </div>
        <div className="chart-scroll" style={{ maxWidth: 640 }}>
          <RateScatter points={v.points} refLabel="Expert" title={(p) => p.t ?? 'VEP'} />
        </div>
      </section>

      <section className="fig">
        <div className="text">
          <h2>What manual confirmation changed</h2>
          <p>
            We replayed all {policy.children} archived v6 predictions through the display rule before the motion check. The historical rule
            requested {policy.archived_v6.recount} recounts ({pct(policy.archived_v6.recount / policy.children, 1)}).
            With no manual input, the app leaves {displayed.recount} unresolved ({pct(displayed.recount / policy.children, 1)})
            and shows {displayed.fast} elevated estimates. Among the {policy.fast_reference} children breathing fast by expert count,
            {' '}{policy.display_by_reference.fast.recount} remain unresolved. The {policy.below_held_for_review} historical below-cut-off calls
            now need a manual check, including all {policy.archived_v6.missed_fast} historical misses.
          </p>
          <p>
            A tally inside the automated range can still agree with a wrong estimate because both use the same visible motion.
            For each historical miss, the table shows which manual tallies would still have let a below-cut-off result through.
          </p>
        </div>
        <div className="table-wrap">
          <table className="vep-table">
            <thead><tr><th>Age cut-off (breaths/min)</th><th>Expert rate</th><th>Manual tallies that would agree with the error</th></tr></thead>
            <tbody>{policy.shared_error_scenarios.map((row) => (
              <tr key={row.expert_count}><td className="num">{row.threshold}</td><td className="num">{row.expert_count}</td>
                <td className="num">{row.lowest_agreeing_mark}–{row.highest_agreeing_mark}</td></tr>
            ))}</tbody>
          </table>
        </div>
        <p className="caption">These are hypothetical tallies. A reader study is needed to measure completion time, accuracy and overlapping errors.</p>
        <p className="caption">
          In a scripted desktop run on one synthetic video, counting alongside Tally took
          {' '}{f1(ev.workflow_check.alongside_seconds)} s, compared with {f1(ev.workflow_check.sequential_seconds)} s sequentially.
          Both routes returned the same rate estimate and range. This measures software waiting time.
        </p>
      </section>

      {bRef && (
        <section className="fig">
          <div className="text">
            <h2>Against the benchmark&rsquo;s own networks</h2>
            <p>
              We re-ran the AIR-400 authors&rsquo; published code on the same six folds and scored every method on the same {base!.n_clips} clips
              against the same annotated breaths inside Tally&rsquo;s analysed minute.
            </p>
          </div>
          <div className="table-wrap">
            <table className="vep-table">
              <thead><tr><th>Method (AIR-400, same folds, same clips)</th><th>Mean error</th><th>95% CI</th><th>Within ±2</th><th>Tally − method</th><th>p</th></tr></thead>
              <tbody>
                {Object.entries(bRef).map(([name, m]) => (
                  <tr key={name}>
                    <td>{name === 'Tally' ? 'Tally (strictly nested)' : name}</td>
                    <td className="num">{f2(m.mae)}</td><td className="num">{ci(m.mae_ci)}</td><td className="num">{pct(m.within2)}</td>
                    <td className="num">{m.paired_vs_tally ? `${m.paired_vs_tally.delta > 0 ? '+' : ''}${f2(m.paired_vs_tally.delta)} (${ci(m.paired_vs_tally.delta_ci)})` : ''}</td>
                    <td className="num">{m.paired_vs_tally?.wilcoxon_p != null ? m.paired_vs_tally.wilcoxon_p.toFixed(3) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="caption">
            Negative differences favour Tally. CI: child-level cluster bootstrap; p: Wilcoxon signed-rank test over children.
            The networks were trained at batch size 1 for 5 epochs (the published recipe uses 4 and 15), because the published
            setting does not fit a 6 GB laptop GPU.
            Against the common official FFT reference, Tally has MAE {f2(base!.methods.gt_fft.Tally.mae)} and EfficientPhys
            {' '}{f2(base!.methods.gt_fft.EfficientPhys.mae)}; the paired CI spans zero. Reference definitions and loader-reference
            differences are documented in the repository. This is not a general claim of beating the state of the art.
          </p>
        </section>
      )}

      <section className="fig">
        <div className="text">
          <h2>Agreement, clip by clip</h2>
          <p>
            Each dot is one minute of a sleeping infant. Across all {ev.n_clips} clips Tally is {ev.all.bias >= 0 ? '+' : ''}{f2(ev.all.bias)} breaths/min off on
            average; the median error is {f2(ev.all.medae)}. Hollow dots are clips where the shipped rule asks for a recount.
          </p>
        </div>
        <div className="legend-row">
          <span><i className="sw ok" />Reading given ({ev.accepted.n})</span>
          <span><i className="sw no" />Recount requested ({ev.n_clips - ev.accepted.n})</span>
          <span><i className="sw tri" />Beyond ±20, drawn at the edge</span>
        </div>
        <div className="chart-scroll wide"><BlandAltman clips={clips} /></div>
      </section>

      <section className="fig rate">
        <div className="text">
          <h2>Fast breathing on the benchmark</h2>
          <p>
            AIR-400 infants breathe at 10 to 43 breaths per minute. To test the range that matters for pneumonia, every clip was also
            played at 0.6×, 1.5× and 2× speed (up to {Math.round(ev.rate_scales['2'].ref_max)} breaths/min), with the annotated
            breath times scaled the same way. The table counts every clip at every speed, recounts included.
          </p>
          <table className="imci">
            <thead><tr><th>Cut-off</th><th>Missed</th><th>Called fast</th><th>Recount</th><th>&ldquo;Not fast&rdquo; right</th></tr></thead>
            <tbody>
              {air6.map((r) => (
                <tr key={r.T}>
                  <td>≥ {r.T}/min <span className="muted">({r.pos.n} above)</span></td>
                  <td className="num">{pct(r.miss, 1)}</td><td className="num">{pct(r.strict)}</td>
                  <td className="num">{pct(r.recount)}</td><td className="num">{pct(r.spec_c, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="caption">
            Missed: share of above-cut-off clips called not fast. &ldquo;Not fast&rdquo; right: share of committed calls on below-cut-off clips that were
            correct. With the stage-1 rule the miss rates were {(['40', '50', '60'] as const).map((T) => pct(r51.imci[T].miss, 1)).join(', ')} and
            the recount share {pct(r51.imci['40'].recount)}; the safety rule trades recounts for misses.
          </p>
        </div>
        <div>
          <div className="legend-row" style={{ marginBottom: 10 }}>
            <span><i className="sw ok" />Reading given</span>
            <span><i className="sw no" />Recount requested</span>
            <span><i className="sw line" />IMCI cut-offs 40, 50, 60</span>
          </div>
          <div className="chart-scroll"><RateScatter points={ev.rate_points} /></div>
        </div>
      </section>

      <section className="fig two">
        <div className="text">
          <h2>It knows when it is unsure</h2>
          <p>
            A second model reads the quality of the signal (how clean the breathing peak is, how regular the breaths are, how many
            image regions agree) and predicts how wrong this count could be. Conformal calibration on held-out infants and on the
            development clinic turns that into a 90% range, separately for slow, middle and fast predicted rates. Tally asks for a
            recount when the range extends more than 35% of the rate on either side, and it will not say &ldquo;not fast&rdquo; while a strong rhythm
            above the cut-off remains.
          </p>
          <table className="calib">
            <thead><tr><th>Test set</th><th>90% range held</th></tr></thead>
            <tbody>
              <tr><td>Sleeping infants, normal speed</td><td className="num">{pct(ev.cov90, 1)}</td></tr>
              <tr><td>Sleeping infants, all four speeds</td><td className="num">{pct(Object.values(r6.scales).reduce((a, s) => a + s.cov90, 0) / 4, 1)}</td></tr>
              <tr><td>Held-out clinics</td><td className="num">{pct(v.test.s2.cov90, 1)}</td></tr>
            </tbody>
          </table>
          <p className="caption">
            The chart ranks the {ev.n_clips} sleeping-infant clips by the difficulty score alone: the counts it is most sure of are the
            most accurate. The shipped rule then widens ranges for slow-looking counts on purpose, because clinic video showed that
            they can hide fast breathing. On sleeping infants that costs readings: Tally gives one on {pct(ev.accept_rate)} of
            normal-speed clips (stage 1 rule: {pct(r51.scales['1'].accept)}).
          </p>
        </div>
        <div className="chart-scroll"><RiskCoverage clips={clips} /></div>
      </section>

      <section className="fig">
        <div className="text">
          <h2>Infant by infant</h2>
          <p>
            Results hold across infants, but not equally. Coverage of the 90% range drops to {pct(Math.min(...ev.subjects.map((s) => s.cov90)))} for
            one infant, which is why ranges come from held-out calibration and not a fixed margin.
          </p>
        </div>
        <div className="table-wrap">
          <table className="subj">
            <thead>
              <tr><th>Infant</th>{ev.subjects.map((s) => <th key={s.s}>{s.s}</th>)}</tr>
            </thead>
            <tbody>
              <tr><td>Clips</td>{ev.subjects.map((s) => <td key={s.s} className="num">{s.n}</td>)}</tr>
              <tr><td>Mean error</td>{ev.subjects.map((s) => <td key={s.s} className={`num ${s.mae > 3 ? 'hi' : ''}`}>{s.mae.toFixed(1)}</td>)}</tr>
              <tr><td>90% coverage</td>{ev.subjects.map((s) => <td key={s.s} className={`num ${s.cov90 < 0.8 ? 'hi' : ''}`}>{pct(s.cov90)}</td>)}</tr>
              <tr><td>Readings given</td>{ev.subjects.map((s) => <td key={s.s} className="num">{pct(s.accept)}</td>)}</tr>
            </tbody>
          </table>
        </div>
        <p className="caption">A = AIR-125 infants, B = AIR-400 infants. Errors in breaths/min against the annotated count.</p>
      </section>

      <section className="fig">
        <div className="text">
          <h2>How the numbers were made</h2>
          <ul className="limits">
            <li><b>One convention.</b> Mean absolute error pooled over clips, with a 95% confidence interval from resampling whole children
              (4,000 draws). The average over the six folds is reported alongside: {f2(ev.all.mae_fold)} on AIR-400.</li>
            <li><b>Strict nesting.</b> For each test fold, the block model, the octave check, the difficulty model and the calibration are all
              fitted without that fold, including inside the stacked steps.</li>
            <li><b>The shipped code.</b> Accuracy is measured with the deployed TypeScript engine. Spot checks against Python agree closely;
              front-end rounding and tracker settings can change candidate selection, so Python results never replace browser-engine results.</li>
            <li><b>Pre-registration.</b> Both decision rules were committed before the data they were tested on was scored, and every
              selection criterion was written down before its candidates were run. Stage 1 had already scored all VEP children and
              three eventual test clips were inspected during its failure analysis; the 195-child set was excluded from stage-2 fitting.
              Rejected attempts and this prior exposure are reported in the protocol.</li>
            <li><b>Which reference.</b> AIR-400&rsquo;s official reference takes the strongest frequency in the label waveform; on {ev.n_clips - ev.consensus.n} of {ev.n_clips} clips
              it disagrees with the annotators&rsquo; breath marks by more than 2/min. Tally is scored against the breath marks inside the analysed minute,
              the way a health worker counts. On the {ev.consensus.n} clips where both agree, its error is {f2(ev.consensus.mae)}.</li>
          </ul>
        </div>
      </section>

      <section className="fig">
        <div className="text">
          <h2>A better clinic result still failed our release test</h2>
          <p>
            The v7 candidate adds camera stabilisation, several possible breathing rhythms and a learned pairwise selector.
            In strictly nested development evaluation, clinic error fell from {f2(d7.vep_dev.v6.mae)} to {f2(d7.vep_dev.v7.mae)} breaths/min
            ({d7.vep_dev.n} children; paired difference {f2(d7.vep_dev.paired_v7_minus_v6.delta)},
            95% CI {f2(d7.vep_dev.paired_v7_minus_v6.delta_ci[0])} to {f2(d7.vep_dev.paired_v7_minus_v6.delta_ci[1])}),
            and recounts fell from {pct(d7.vep_triage.v6.recount, 1)} to {pct(d7.vep_triage.v7.recount, 1)}.
            But AIR-400 error rose from {d7.air_1x.v6.mae.toFixed(3)} to {d7.air_1x.v7.mae.toFixed(3)}:
            a {d7.air_1x.paired_v7_minus_v6.delta.toFixed(3)} increase, over the 0.3 limit written before evaluation.
            We kept v6. The clinic development set is not an independent test, and v7 was not run on the 195 test children.
          </p>
          <p className="caption">Both versions used the TypeScript engine on identical clips. The protocol, complete paired results and parity diagnosis are in the repository.</p>
          <p className="caption">The follow-up <a href="https://github.com/cs113062273-bot/tally/tree/main/results/v7/threshold_study">threshold and motion study</a> publishes candidate rankings, calibration rows and the remaining false alerts under motion.</p>
        </div>
      </section>

      {stress?.complete && (
        <section className="fig">
          <div className="text">
            <h2>Capture failures under controlled perturbations</h2>
            <p>
              One clip from each of {stress.n_subjects} AIR subjects, chosen by clip ID before scoring, was run clean and with
              simulated low light, sensor noise or camera translation. Both TypeScript versions saw the same frames and used
              their own frozen rules. These are synthetic perturbations of real video, not a prospective clinical test.
            </p>
          </div>
          <div className="table-wrap">
            <table className="vep-table">
              <thead><tr><th>Condition</th><th>MAE v6</th><th>MAE v7</th><th>Within ±2, v6 / v7</th><th>90% held, v6 / v7</th><th>Gate recount, v6 / v7</th><th>Accepted MAE (n), v6 / v7</th></tr></thead>
              <tbody>{stress.metrics.filter((r) => r.version === 'v6').map((a) => {
                const b = stress.metrics.find((r) => r.version === 'v7' && r.cond === a.cond)!;
                return <tr key={a.cond}><td>{a.cond}</td><td className="num">{f2(a.mae)}</td><td className="num">{f2(b.mae)}</td>
                  <td className="num">{pct(a.within2)} / {pct(b.within2)}</td><td className="num">{pct(a.coverage90)} / {pct(b.coverage90)}</td>
                  <td className="num">{pct(a.gate_recount)} / {pct(b.gate_recount)}</td><td className="num">{acceptedStress(a)} / {acceptedStress(b)}</td></tr>;
              })}</tbody>
            </table>
          </div>
          <p className="caption">
            MAE is in breaths/min. Gate recount uses interval width before the age threshold and hidden-fast check;
            it is different from the clinical triage recount above. Conditions and paired intervals are in the repository.
            Accepted error can remain large. The v7 candidate is experimental; the app retains v6.
          </p>
        </section>
      )}

      <section className="fig">
        <div className="text">
          <h2>Withholding counts when movement mimics breathing</h2>
          <p>The app checks whether the estimated rhythm matches displacement around the frame margins. A strong match
            withholds the automated rate, range and threshold result. People can still keep a manual tally or record a steadier minute.</p>
          <p className="caption">In the fixed 48-clip AIR motion screen, false elevations fell from 18 to 1 at 50 breaths/min.
            All eight clean clips passed. The 195-clinic archive predates this check.
            {' '}<a href="https://github.com/cs113062273-bot/tally/tree/main/results/motion_guard">Motion check evaluation</a></p>
        </div>
      </section>

      <section className="fig">
        <div className="text">
          <h2>What this does not show yet</h2>
          <ul className="limits">
            <li>Very fast breathing in clinic video: above 60 breaths/min Tally still reads far too low, and relies on asking for a recount.</li>
            <li>Periodic camera and body motion can still resemble breathing. Keep the camera on a steady support.</li>
            <li>Manual and automated counts can agree on the same wrong movement. The effect on staff time and final accuracy has yet to be measured with readers.</li>
            <li>Two datasets, one country for the clinic video. Other skin tones, clothing, lighting and phones are not established.</li>
            <li>No prospective study. Tally has not been used by health workers on real patients, and it is not a medical device.</li>
          </ul>
        </div>
      </section>
    </main>
  );
}
