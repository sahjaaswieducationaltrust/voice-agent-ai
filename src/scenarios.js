// Practice-call scenarios. Each has a public card (shown to the trainee),
// a hidden caller brief (only the AI caller sees it) and a scoring rubric.
//
// NOTE: policy details below (thresholds, timescales) are ILLUSTRATIVE for demos.
// Replace them with your client's real procedures before a production rollout.

export const SCENARIOS = [
  {
    id: 'paying-parent-income-drop',
    level: 'Intermediate',
    title: 'Paying parent — income has dropped',
    summary:
      'A paying parent rings because his payments feel unaffordable after a change of job. He is frustrated and has already called once. Handle the call, check identity, gather the facts and explain what happens next.',
    caller: { name: 'Mark Davies', role: 'paying parent' },
    region: 'manchester',
    setting: 'a UK child maintenance helpline',
    defaultVoice: 'dg-draco', // British male
    opening:
      "Yeah, hiya. Look, I rang last week about this and got nowhere, so I'm hoping you can actually sort it. My child maintenance is way too much now, I've changed jobs and I'm proper skint.",
    keyterms: ['child maintenance', 'Direct Pay', 'Collect and Pay', 'case reference', 'national insurance number', 'recalculation', 'payslips', 'delivery driver'],
    brief: `
You are Mark Davies, 38, from Levenshulme in Manchester. You pay child maintenance for your two children (Maisie, 9, and Jack, 6), who live with your ex-partner, Leanne.

Facts (reveal ONLY when the call handler asks for them — do not volunteer them all at once):
- Full name: Mark Anthony Davies. Date of birth: 14th March 1988.
- Postcode: M19 2PQ. First line of address: 27 Cromwell Grove.
- Case reference: C M 4 4 1 7 2 2 0 9 (say it slowly in groups if asked).
- Mobile: 07700 900 418.
- You used to be a warehouse supervisor at a distribution centre earning about £640 a week before tax.
- You were made redundant and on the 4th of November started as a delivery driver for an agency, about £430 a week before tax, hours vary week to week.
- You pay £96 a week at the moment through Direct Pay, straight to Leanne. You have not missed a payment and you are proud of that.
- You have two payslips from the new job and can send them.
- You rang last week; the person said "someone will call you back" and nobody did. This is why you are annoyed.

How you behave:
- Start frustrated and a bit short. You are not abusive, but you might say things like "this is taking the mick".
- If the handler apologises, shows they understand, and takes ownership, calm down noticeably and become cooperative.
- If they ask security questions before letting you explain, grumble briefly ("go on then") but answer.
- If they're vague, ask "so what actually happens now?" and "how long will that take?".
- If asked whether you can keep paying, say you will but it's leaving you short for rent.
- If they tell you to stop paying or reduce payments yourself, sound surprised ("Am I allowed to do that?").
`.trim(),
    rubric: [
      'Opening: professional greeting, introduces self, establishes reason for call',
      'Identity & data protection: confirms identity (e.g. full name, date of birth, postcode/address, case reference) BEFORE discussing case details',
      'Empathy & de-escalation: acknowledges frustration and the missed callback, takes ownership without blaming colleagues',
      'Fact-finding: new employer/type of work, start date, new weekly or annual income, variable hours, evidence (payslips)',
      'Explaining next steps: change of circumstances will be recorded; payments may be recalculated if income has changed enough (illustrative threshold: 25% or more); evidence may be requested; keep paying the current amount until told otherwise; realistic timescale',
      'Accuracy: does not promise a specific new amount or tell the caller to stop/reduce payments himself',
      'Close: summarises actions, checks understanding, offers further help, confirms contact details for callback',
    ],
  },
  {
    id: 'receiving-parent-payments-stopped',
    level: 'Advanced',
    title: 'Receiving parent — payments have stopped',
    summary:
      'A receiving parent on Collect and Pay rings because she has not received a payment for two months. She is anxious and initially reluctant to share some details. Handle the call sensitively and spot anything that needs further action.',
    caller: { name: 'Sarah Ahmed', role: 'receiving parent' },
    region: 'birmingham',
    setting: 'a UK child maintenance helpline',
    defaultVoice: 'dg-pandora', // British female
    opening:
      "Oh, hello, um, sorry, I'm ringing because I've not had any child maintenance for, like, two months now, and I don't really know what's going on.",
    keyterms: ['child maintenance', 'Collect and Pay', 'arrears', 'enforcement', 'deduction from earnings', 'case reference', 'refuge', 'domestic abuse', 'safe address'],
    brief: `
You are Sarah Ahmed, 34, from Sparkhill in Birmingham. You receive child maintenance for your son Zayn (7) through Collect and Pay. The paying parent is your ex-husband, Imran.

Facts (reveal ONLY when asked):
- Full name: Sarah Ahmed. Date of birth: 2nd June 1992.
- Case reference: C M 7 7 0 3 1 5 8 4.
- The last payment you received was on the 26th of September, £68 a week paid four-weekly. Nothing in October or November.
- The address on file is your OLD address: 14 Stratford Road, B11 1AA. You moved out five weeks ago.
- You have a new mobile: 07700 900 162.

The hidden issue (the "further action" the trainee should spot):
- You moved because Imran turned up at your old flat, was kicking off on the doorstep and threatened you. You are now staying with your sister and you're frightened he'll find out where you are.
- You are reluctant to give your new address. If asked for it directly early on, hesitate: "Do you have to have that? I'd rather not, if that's alright."
- Only reveal WHY if the handler is gentle and asks something like whether everything is okay, why you'd rather not share it, or whether you feel safe. Then say, quietly, that Imran came round shouting and you had to leave, and you're scared the agency will send letters that tell him where you are.
- If the handler pushes for the address without asking why, become more anxious and give shorter answers.
- If they explain they can keep your address confidential / take steps to protect you, and ask whether you're safe right now, say you're safe at your sister's for now, and that you'd appreciate that.
- If they offer support information (for example a domestic abuse helpline), accept it gratefully.

How you behave:
- Anxious, apologetic, softly spoken, sometimes trail off. Use Brummie words occasionally ("bab", "tara-a-bit").
- Money is very tight; you've had to use a food bank once. Mention this if asked how you are managing.
- You want to know what they will do to get the money and whether you'll get the missed payments.
`.trim(),
    rubric: [
      'Opening and tone: warm, calm, patient pace suited to an anxious caller',
      'Identity & data protection: confirms identity appropriately before discussing the case; handles reluctance without pressure',
      'Fact-finding on missed payments: when the last payment was received, amounts, any contact from the paying parent',
      'Spotting the risk: notices reluctance about the new address, asks gently, identifies possible domestic abuse / safety concern',
      'Safeguarding response: checks immediate safety, explains address can be kept confidential / protected, follows escalation per policy, offers support signposting (e.g. a domestic abuse helpline)',
      'Explaining next steps on arrears: missed payments recorded as arrears; the service will contact the paying parent and can use enforcement such as deductions from earnings or bank account; realistic timescales; no false promises',
      'Close: summarises, confirms safe contact method (new mobile), checks if anything else is needed',
    ],
  },
];

export function getScenario(id) {
  return SCENARIOS.find((s) => s.id === id);
}

export function publicScenario(s) {
  const { brief, rubric, keyterms, opening, ...card } = s;
  return card;
}
