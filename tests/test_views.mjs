// Controller smoke tests with an in-memory DOM. No browser, disk profile or network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as core from '../web/js/core.js';
import * as charts from '../web/js/charts.js';
import * as storage from '../web/js/storage.js';
const read=path=>fs.readFileSync(new URL('../web/'+path,import.meta.url),'utf8');
const nodes = new Map();
const noop=()=>{};
function element(id) {
  if(!nodes.has(id))nodes.set(id,{id,innerHTML:'',classList:{add:noop,remove:noop,toggle:noop},
    addEventListener:noop, setAttribute:noop, querySelectorAll:()=>[],style:{}});
  return nodes.get(id);
}
const env={...core,...charts,...storage,document:{getElementById:element,querySelectorAll:()=>[],documentElement:element('html')},
  window:{scrollTo:noop},console,setTimeout:noop,clearTimeout:noop};
vm.createContext(env);
vm.runInContext(read('data/episodes.js'),env);
const run=code=>vm.runInContext(code,env);
const app=read('js/app.js').replace(/^import \{[^}]+\} from '.*?';/gm,'');
await run(app);
const main=()=>element('main-view').innerHTML;
assert.match(main(),/市场语言交互训练营/);
for(const lesson of core.CAMP_LESSONS){
  env.lessonId=lesson.id;
  run('startCampLesson(lessonId)');
  assert.match(main(),/课前算例/);
  for(const q of lesson.questions){
    assert.ok(!main().includes(env.window.STRATEGY_ARENA_BUNDLE.episodes.find(e=>e.id===q.episode_id).reveal.event_title));
    env.answer={step1Idx:q.step1_correct,regimeGuess:q.correct_regime,pick:q.acceptable_picks?.[0],veto:q.acceptable_vetos?.[0]};
    run('Object.assign(state.camp,answer);handleCampSubmit()');
    assert.ok(main().includes(q.takeaway));
    await run('handleCampAdvance()');
  }
}
for(let level=1;level<=5;level++){
  env.level=level;
  run("state.activeTab='play'; state.profile.current_level=level; startNewRound()");
  assert.equal(run('canSubmitCurrentStep()'),false);
  if(level<=2){
    assert.equal((main().match(/data-check=/g)||[]).length,8);
    run('state.pick=state.spec.candidate_ids[0];if(level===2)state.veto=state.spec.candidate_ids[1]');
    assert.equal(run('canSubmitCurrentStep()'),false);
    run('state.answers={risk:state.checks.risk.answer,signal:state.checks.signal.answer}');
  }else{
    run("state.regimeGuess='goldilocks';state.weightsPct=Object.fromEntries(state.spec.candidate_ids.map((s,i)=>[s,i===0?100:0]))");
  }
  for(let step=0;step<(level>=4?3:1);step++){
    assert.equal(run('canSubmitCurrentStep()'),true);
    await run('handleSubmitOrAdvance()');
    if(run("state.phase==='reveal'"))break;
  }
  assert.match(main(),/本局总分/);
  if(level<=2)assert.match(main(),/事前作答 70 \/ 70/);
  assert.doesNotMatch(main(),/NaN|undefined/);
}
console.log('Controller smoke pass: camp, 13 exercises, L1–L5, review');
