// Run node tests/test_learning.mjs [number-of-players]. No persisted profile or network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as c from '../web/js/core.js';
const b=JSON.parse(fs.readFileSync(new URL('../web/data/episodes.js', import.meta.url),'utf8')
  .replace(/^window\.STRATEGY_ARENA_BUNDLE\s*=\s*/, '').replace(/;\s*$/, ''));
const E=b.episodes;
let wins=0, comparisons=0, lamps=0;
const sources = {growth:['macro_lagged','indpro_yoy'], inflation:['macro_lagged','cpi_yoy'],
  credit:['rates_plumbing','baa_spread'], curve:['rates_plumbing','curve_10y_3m'],
  funding:['rates_plumbing','nfci'],eq_bond_corr:['style_vol','eq_bond_corr']};
for (const e of E) {
  const f=e.future_engine, r=f.strategy_monthly_returns, cash=r.cash_tbill;
  for(const [id,ret] of Object.entries(r)){
    const m=c.computeSeriesMetrics(ret.slice(0,12),cash);
    const p=f.strategy_summary_12m[id];
    for(const k of ['sharpe','max_dd','cum_ret','ann_vol','composite_score'])
      assert.ok(Math.abs(m[k]-p[k])<1e-7, [e.id,id,k,m[k],p[k]].join(' '));
    comparisons++;
  }
  for(const step of [0,6,12]){
    const lights=step ? f.step_snapshots[step].pulse_6_lights : e.prompt.pulse_6_lights;
    for(const [k,[group,col]] of Object.entries(sources)){
      const data=e.prompt.charts[group][col].concat(f.charts_future[group][col].slice(0,step));
      const v=lights[k], delta=data.at(-1)-data.at(-7);
      assert.equal(v.value,data.at(-1));
      assert.equal(v.previous,data.at(-7));
      assert.ok(Math.abs(v.delta_6m-delta)<1e-8);
      assert.equal(v.dir,delta>0?'up':delta<0?'down':'flat');
      lamps++;
    }
  }
  for (const level of [1,2]) {
    const blind = {id:e.id,prompt:e.prompt};
    const ids = c.buildQuestionSpec(blind,level).candidate_ids;
    assert.deepEqual(ids,c.buildQuestionSpec(e,level).candidate_ids);
    const q = c.buildChecks(blind,level,ids);
    assert.deepEqual(q,c.buildChecks(e,level,ids));
    for(const part of Object.values(q)){
      assert.equal(new Set(part.options.map(o=>o.id)).size,4);
      assert.ok(part.options.some(o=>o.id===part.answer));
    }
    const sub = {signal:q.signal.answer,risk:q.risk.answer,pick:ids[0],veto:level===2?ids[1]:undefined};
    const ev = c.evaluateSubmission(e,level,sub,b.strategies);
    assert.equal(ev.breakdown.process_score,70);
    assert.ok(ev.score>=70);
    const wrong=c.evaluateSubmission(e,level,{...sub,risk:null,signal:null},b.strategies);
    assert.equal(ev.score-wrong.score,70);
    assert.equal(wrong.process_review.verdict,ev.breakdown.outcome_raw>=65?'mistake_good':'mistake_poor');
  }
  const ev=c.evaluateSubmission(e,4,{regime_guess:'goldilocks',confidence:0.5,
    step_weights:{0:{cash_tbill:1},6:{cash_tbill:1},12:{cash_tbill:1}}},b.strategies);
  assert.equal(c.computeSeriesMetrics(cash,cash).sharpe,0);
  if(ev.survived) assert.equal(ev.breakdown.portfolio_metrics.sharpe,0);
  else {
    assert.equal(ev.failure_reason,'lp_redemption');
    assert.ok(ev.survival.monthly_returns.slice(ev.survival.failure_month).every(v=>v===0));
  }
  if(ev.beat_benchmark)wins++;
}
assert.ok(wins<E.length*0.8);
assert.throws(()=>c.computeSeriesMetrics([0.01],[]));
const credit=E.find(e=>e.reveal.true_period?.includes('2009-10)')).prompt.pulse_6_lights.credit;
assert.deepEqual([credit.label,credit.change,credit.delta_text],['高位','收窄','-256bp']);
console.log({comparisons,lamps,cash_vs_60_40:wins,episodes:E.length});
assert.equal(c.CAMP_LESSONS.length,5);
let exercises=0;
for(const lesson of c.CAMP_LESSONS) for(const q of lesson.questions){
  const e=c.resolveCampEpisode(b,q);
  assert.equal(e.id,q.episode_id);
  assert.equal(c.evaluateCampQuestion(lesson,q,{}).score,0);
  const ans={step1_idx:q.step1_correct,regime_guess:q.correct_regime,
    pick:q.acceptable_picks?.[0],veto:q.acceptable_vetos?.[0]};
  if (ans.pick) assert.ok(q.candidates.includes(ans.pick)&&q.candidates.includes(ans.veto));
  assert.equal(c.evaluateCampQuestion(lesson,q,ans).score,100);
  exercises++;
}
assert.equal(exercises,13);
const n=Number(process.argv[2] || 200);
const cache=new Map();
for(const strategy of ['random','fixed','correct']){
  let seed=20261217, passed=0;
  function rng(){ seed=(Math.imul(1664525,seed)+1013904223)>>>0; return seed/4294967296; }
  for(let player=0;player<n;player++){
    let p=c.createDefaultProfile();
    for(let i=0;i<20;i++){
      const e=c.selectNextEpisode(b,p,{level:1,rng});
      if(!cache.has(e)){
        const ids=c.buildQuestionSpec(e,1).candidate_ids;
        const q=c.buildChecks(e,1,ids);
        cache.set(e,{ids,q,ev:new Map()});
      }
      const {ids,q,ev}=cache.get(e);
      const sub={ pick:strategy==='fixed'?'tsmom':ids[Math.floor(rng()*4)],
        risk:strategy==='random'?q.risk.options[Math.floor(rng()*4)].id:q.risk.answer,
        signal:strategy==='random'?q.signal.options[Math.floor(rng()*4)].id:q.signal.answer };
      const key=JSON.stringify(sub);
      if(!ev.has(key))ev.set(key,c.evaluateSubmission(e,1,sub,b.strategies));
      p=c.updateProfileAfterRound(p,{episode:e,level:1,submission:sub,evalResult:ev.get(key)});
      if(p.unlocked_level>1){passed++;break;}
    }
  }
  console.log(strategy,passed,'/',n,'within 20 rounds');
  if(strategy==='fixed')assert.equal(passed,0);
  if(strategy==='random')assert.ok(passed/n<.01);
  if(strategy==='correct')assert.ok(passed/n>.95);
}
const old={history:Array.from({length:12},()=>({level:1,score:100}))};
assert.equal(c.checkLevelProgression(old),1);
assert.equal(c.checkLevelProgression({...old,unlocked_level:4}),4);
console.log('Learning checks passed');
