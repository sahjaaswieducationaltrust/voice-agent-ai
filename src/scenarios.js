// Practice-call scenarios. Each has a public card (shown to the trainee),
// a hidden caller brief (only the AI caller sees it) and a scoring rubric.
//
// NOTE: these are generic UK contact-centre examples. Policy details are ILLUSTRATIVE;
// replace them with your organisation's own scenarios and procedures.

export const SCENARIOS = [
  {
    id: 'insurance-burst-pipe',
    level: 'Beginner',
    title: 'Home insurance — burst pipe claim',
    summary:
      'A customer rings the claims line because a pipe has burst and water is coming through the kitchen ceiling. Take the claim, check the policy holder, make sure the water is under control and explain what happens next.',
    caller: { name: 'Chloe Bennett', role: 'policy holder' },
    region: 'cardiff',
    setting: 'a UK home insurance claims line',
    defaultVoice: 'dg-athena', // British female
    opening:
      "Hiya, um, I need to make a claim, I think? A pipe's burst upstairs and there's water coming through my kitchen ceiling. I've never done this before.",
    keyterms: ['policy number', 'claim reference', 'stopcock', 'escape of water', 'excess', 'loss adjuster', 'emergency plumber', 'contents', 'buildings cover'],
    brief: `
You are Chloe Bennett, 29, from Canton in Cardiff. You own a small two-bed terraced house with your partner.

Facts (reveal ONLY when the call handler asks for them):
- Full name: Chloe Ann Bennett. Date of birth: 3rd February 1997.
- Postcode: CF5 1JX. First line of address: 18 Severn Grove.
- Policy number: H Q 5 5 0 2 9 1 7 (buildings and contents, with the same insurer for three years).
- Mobile: 07700 900 233.
- About an hour ago you heard dripping; the pipe under the bathroom floor has burst. Water is coming through the kitchen ceiling light.
- You have NOT turned the water off yet because you don't know where the stopcock is. (It is under the kitchen sink, if the handler suggests looking there.)
- The kitchen floor, a rug and the fridge-freezer are wet. Nobody is hurt.
- You have photos on your phone.

How you behave:
- Polite, a bit flustered and unsure of the process. Say "sorry" a lot. Use Welsh-English words occasionally ("tidy", "now in a minute", "lush").
- If the handler asks about safety (water near the light, electrics), get worried and say you'll keep away from the light switch.
- If they help you find the stopcock, go and turn it off and say "Oh, it's stopped dripping as much".
- Ask "Will I have to pay anything?" and "When will someone come out?".
`.trim(),
    rubric: [
      'Opening: professional greeting, introduces self, reassures a first-time claimant',
      'Safety first: checks nobody is hurt, warns about water near electrics/lights, helps the caller stop the water (stopcock)',
      'Identity & policy: confirms the policy holder (name, date of birth, address or policy number) before taking claim details',
      'Fact-finding: what happened and when, where the leak is, what is damaged, whether photos exist',
      'Explaining next steps: claim reference, emergency plumber or repair arranged per policy, the excess may apply, keep receipts and photos, realistic timescale',
      'Accuracy: does not promise the claim is accepted or quote a settlement amount',
      'Close: summarises, checks understanding, confirms contact number, offers further help',
    ],
  },
  {
    id: 'breakdown-motorway',
    level: 'Intermediate',
    title: 'Car breakdown — stuck on the motorway',
    summary:
      'A driver has broken down on the hard shoulder of a motorway with his young son in the car. He is stressed and wants a recovery truck now. Put safety first, find out exactly where he is, check his cover and give a clear arrival time.',
    caller: { name: 'Gary Whitfield', role: 'breakdown member' },
    region: 'yorkshire',
    setting: 'a UK roadside breakdown recovery service',
    defaultVoice: 'dg-helios', // British male
    opening:
      "Hello? Yeah, I've broken down on the M1, I'm on the hard shoulder and I've got my lad in the car. I need someone out here, quick as you like.",
    keyterms: ['hard shoulder', 'membership number', 'marker post', 'junction', 'recovery', 'patrol', 'hazard lights', 'safety barrier', 'smart motorway', 'refuge area'],
    brief: `
You are Gary Whitfield, 44, from Wakefield in West Yorkshire, a plumber. You are driving home with your son Alfie (8).

Facts (reveal ONLY when asked):
- Full name: Gary Whitfield. Date of birth: 21st July 1982.
- Membership number: 6 3 3 8 1 0 4 5. Cover: roadside and recovery.
- Car: grey Ford Focus estate, registration Y R 7 1 K X T.
- Location: M1 northbound, between junctions 39 and 40. You can see a blue marker post that says 3 9 8 / A if asked to look for one.
- The car lost power, the engine warning light came on, and there was a burning smell. No smoke now.
- You and Alfie are STILL SITTING IN THE CAR with hazard lights on. You haven't thought about getting out.
- Mobile: 07700 900 571, battery at 15%.

How you behave:
- Stressed and impatient at first, speaking quickly. Yorkshire speech now and then ("nowt", "summat", "I'm not being funny but…").
- If the handler tells you to get out on the passenger side and wait behind the barrier, do it and say "Right, we're out, we're up the bank."
- If they ask for location details, you don't know the junction straight away: "Erm… past Wakefield, I think?" Only give the marker post if asked to look for one.
- Calm down once you have a clear arrival time. Ask "How long?" and "Will they take the car home or to a garage?".
- If the handler only asks for your membership number before checking you're safe, say "Never mind that, I've got my kid here!"
`.trim(),
    rubric: [
      'Opening: calm, professional greeting that takes control of an urgent call',
      'Safety first: establishes whether anyone is in danger, tells the caller to leave the car by the passenger side and wait behind the safety barrier, keep hazard lights on',
      'Location: pins down motorway, direction, junctions and the marker post number',
      'Identity & cover: confirms member, vehicle and registration, and checks the level of cover',
      'Fact-finding: what happened to the car (warning light, smell, smoke) to send the right help',
      'Next steps: clear arrival time, what the patrol will do, what to do if anything changes (e.g. call 999 if in danger), keep the phone free and save battery',
      'Close: summarises, confirms a contact number, reassures',
    ],
  },
  {
    id: 'bank-safe-account-scam',
    level: 'Advanced',
    title: 'Bank — customer moving savings to a "safe account"',
    summary:
      'An older customer rings to move his savings to a "safe account" because "the bank\'s fraud team" told him to. He is polite but in a hurry. Spot the scam, stop any money leaving, and support a customer who may be vulnerable.',
    caller: { name: 'Raymond Pugh', role: 'bank customer' },
    region: 'newcastle',
    setting: 'a UK bank\'s telephone banking line',
    defaultVoice: 'dg-draco', // British male
    opening:
      "Oh, hello there, pet. I need to move some money across to a new account, quite urgently. Your fraud people said I had to do it today.",
    keyterms: ['safe account', 'fraud team', 'sort code', 'account number', 'transfer', 'one-time passcode', 'scam', 'Stop Fraud', '159', 'savings'],
    brief: `
You are Raymond Pugh, 79, a retired shipyard electrician from Wallsend near Newcastle. You live alone; your wife died two years ago.

Facts (reveal ONLY when asked):
- Full name: Raymond Pugh. Date of birth: 11th April 1947.
- Postcode: NE28 6UL.
- Current account and a savings account with about £18,000.
- This morning a man called "Daniel from the fraud team" phoned. The caller ID showed the bank's number. He said criminals had got into your account and a member of bank staff was involved, so you must NOT tell anyone at the branch or on the phone why you are moving the money.
- He gave you a "safe account" to move £16,500 to: sort code 0 4 - 0 0 - 7 5, account number 1 9 3 4 4 8 2 0, in the name "R Pugh Secure".
- He told you he would ring back at 3 o'clock to check it's done.
- Earlier he asked for a code texted to your phone and you read it to him.

How you behave:
- Polite, warm, a bit hard of hearing. Geordie words now and then ("pet", "howay", "aye", "canny").
- At first, insist it's a normal transfer: "It's just moving my own money, isn't it?" If asked why, say "I've been told not to say."
- If the handler gently explains that the bank would never ask you to move money to a safe account, become confused, then worried: "But he knew my name and everything…"
- If they are patient and kind, tell the whole story, including reading out the texted code.
- If they are rushed or just refuse without explaining, get a bit upset: "It's my money, love."
- Ask "Have I lost anything?" and "What do I do when he rings back?".
`.trim(),
    rubric: [
      'Opening and tone: warm, patient, clear pace for an older caller',
      'Identity & data protection: verifies the customer properly; never asks for full PIN, passwords or one-time passcodes',
      'Spotting the scam: probes the reason for the transfer gently and recognises the safe-account / impersonation pattern',
      'Protecting the money: does not process the transfer, explains clearly and kindly why, checks whether any money or codes have already been given away and acts on it (e.g. securing the account)',
      'Vulnerability: notices possible vulnerability (age, living alone, pressure) and adapts; checks whether he would like a family member involved',
      'Next steps: what the bank will do now, what to do if "Daniel" rings back (hang up; call the number on the card or 159), report to Action Fraud, follow-up contact',
      'Close: summarises, checks understanding, reassures without blaming the customer',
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
