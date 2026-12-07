import { $, esc } from './util.js';
import { Convo } from './transcript.js';
import { showPage, go } from './main.js';

// load(): resolves to { assessment, turns? }; turns may also be passed directly.
export async function showResults({ title, callerName, load, retry, turns: localTurns }) {
  showPage('results');
  $('#res-title').textContent = title;
  $('#res-loading').hidden = false;
  $('#res-error').hidden = true;
  $('#res-body').hidden = true;
  $('#btn-res-again').onclick = retry;
  $('#btn-res-back').onclick = () => go('calls');
  const convo = new Convo($('#res-convo'), { callerName });
  convo.clear();
  const renderTurns = (turns) => {
    convo.clear();
    if (!turns?.length) return ($('#res-convo').innerHTML = '<p class="muted">No conversation was captured.</p>');
    // One bubble per speaker turn, even if the agent reported it in pieces.
    const merged = [];
    for (const t of turns) {
      const last = merged[merged.length - 1];
      if (last && last.role === t.role && t.role !== 'reference') last.content += ` ${t.content}`;
      else merged.push({ role: t.role, content: t.content });
    }
    merged.forEach((t) => convo.addLine(t.role, t.content));
    $('#res-convo').scrollTop = 0;
  };
  renderTurns(localTurns);

  try {
    const data = await load();
    if (data.turns) renderTurns(data.turns);
    if (data.error) throw new Error(data.error);
    renderAssessment(data.assessment);
  } catch (err) {
    $('#res-error').textContent = err.message;
    $('#res-error').hidden = false;
  } finally {
    $('#res-loading').hidden = true;
  }
}

function renderAssessment(a) {
  $('#res-body').hidden = false;
  const color = a.overall_score >= 75 ? 'var(--good)' : a.overall_score >= 50 ? 'var(--warn)' : 'var(--bad)';
  const ring = $('#ring-fg');
  ring.style.stroke = color;
  ring.style.strokeDashoffset = 327;
  requestAnimationFrame(() => requestAnimationFrame(() => (ring.style.strokeDashoffset = 327 * (1 - a.overall_score / 100))));
  $('#res-score').textContent = a.overall_score;
  $('#res-score').style.color = color;
  $('#res-headline').textContent = a.headline;
  $('#res-criteria').innerHTML = a.criteria
    .map((c) => {
      const pct = Math.max(0, Math.min(5, c.score)) * 20;
      const col = c.score >= 4 ? 'var(--good)' : c.score >= 2 ? 'var(--warn)' : 'var(--bad)';
      return `<div class="crit"><div class="crit-top"><span>${esc(c.name)}</span><span style="color:${col}">${c.score}/5</span></div>
        <div class="bar"><i style="width:${pct}%;background:${col}"></i></div><p>${esc(c.evidence)}</p></div>`;
    })
    .join('');
  const list = (id, items) => ($(id).innerHTML = items.map((i) => `<li>${esc(i)}</li>`).join(''));
  list('#res-strengths', a.strengths);
  list('#res-improve', a.improvements);
  list('#res-missed', a.missed_actions);
  $('#res-missed-wrap').hidden = !a.missed_actions.length;
}
