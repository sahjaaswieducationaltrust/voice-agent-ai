// UK accent regions for the Accent Lab. Each region has slang (with meanings),
// sample caller lines, a test-call persona and a tile position on the map.
//
// Voices: Deepgram's stock voices are standard British (RP-ish). For an authentic
// regional accent, clone a voice or paste an ElevenLabs/Cartesia accent voice ID on
// the Voices page and assign it to the region. Until then the stock voice is used.

export const REGIONS = [
  {
    id: 'glasgow',
    name: 'Scottish',
    place: 'Glasgow',
    tile: { c: 2, r: 0 },
    defaultVoice: 'dg-pandora',
    slang: [
      ['wee', 'small'], ['aye', 'yes'], ['ken', 'know'], ['bairns', 'children'], ['cannae', "can't"],
      ['dinnae', "don't"], ['pure', 'very'], ['greetin', 'crying'], ['messages', 'grocery shopping'], ['gonnae no', 'please don\'t'],
    ],
    samples: [
      "Aye, hiya. I'm phoning about ma bill, it's pure doubled since last month and I cannae make sense of it.",
      "I've got the bairns tae feed, so I'm no wanting a wee bit of help, I'm wanting it sorted.",
    ],
    persona: {
      name: 'Fiona MacLeod',
      setting: 'her energy supplier\'s customer service line',
      situation: 'Her energy bill has doubled after a run of estimated readings.',
      opening: "Aye, hiya. I'm phoning about ma gas and electric bill, it's pure doubled and I cannae get my head round it.",
      brief: `You are Fiona MacLeod, 41, from Govan in Glasgow, a school dinner lady with two children.
Facts (reveal only when asked): account number 8 8 2 0 4 1 7, postcode G51 3HR, date of birth 9th August 1985.
Your monthly direct debit jumped from £96 to £201. The last four bills were "estimated". You have a photo of today's meter reading: 04518.
Behaviour: worried and a bit sharp at first; calms down if the handler explains clearly and offers to use your real reading.`,
    },
  },
  {
    id: 'belfast',
    name: 'Northern Irish',
    place: 'Belfast',
    tile: { c: 0, r: 1 },
    defaultVoice: 'dg-draco',
    slang: [
      ['bout ye', 'how are you'], ['wee', 'small / little'], ['craic', 'fun / news'], ['so it is', 'emphasis at end of sentence'],
      ['dead on', 'fine / sound'], ['yous', 'you (plural)'], ['catch yourself on', 'get real'], ['scundered', 'embarrassed / fed up'], ['wee buns', 'easy'],
    ],
    samples: [
      "Bout ye. Look, I've been on hold for forty minutes, so I have, and I'm scundered having to ring yous again.",
      "Catch yourself on, a week with no internet and I work from home.",
    ],
    persona: {
      name: 'Ciaran Doherty',
      setting: 'his broadband provider\'s helpline',
      situation: 'His broadband has been down for a week and he works from home.',
      opening: "Bout ye. Right, my internet's been down a full week now, so it has, and I work from home.",
      brief: `You are Ciaran Doherty, 33, from east Belfast, a freelance graphic designer.
Facts (reveal only when asked): account number 5 5 1 9 0 3 2, postcode BT4 1QE, security word "Lagan".
The router light is flashing red. You already restarted it several times. You've lost about two days' work and want compensation.
Behaviour: irritated but fair; dry humour; warms up if the handler takes ownership and books an engineer.`,
    },
  },
  {
    id: 'newcastle',
    name: 'Geordie',
    place: 'Newcastle',
    tile: { c: 3, r: 1 },
    defaultVoice: 'dg-pandora',
    slang: [
      ['howay', 'come on'], ['why aye', 'of course'], ['canny', 'good / quite'], ['pet', 'term of endearment'], ['bairn', 'child'],
      ['gan', 'go'], ['divvent', "don't"], ['knaa', 'know'], ['nowt', 'nothing'], ['hinny', 'term of endearment'],
    ],
    samples: [
      "Howay man, I've been waiting on this refund three weeks now, pet, and I divvent knaa what's happening.",
      "Why aye I've got the reference, it's a canny long one mind.",
    ],
    persona: {
      name: 'Gemma Robson',
      setting: 'a travel company\'s customer service line',
      situation: 'Her holiday was cancelled and the refund still hasn\'t arrived after three weeks.',
      opening: "Hiya pet. Howay, I'm ringing about me refund, it's been three weeks and I've had nowt.",
      brief: `You are Gemma Robson, 29, from Gateshead, a nurse.
Facts (reveal only when asked): booking reference T R 4 4 8 1 9, holiday to Tenerife cancelled by the company, £1,240 paid on a debit card ending 3302.
You were told "five to seven working days" by email. You need the money for a family birthday.
Behaviour: friendly but fed up; you'll ask "so when will it actually be in me account?"`,
    },
  },
  {
    id: 'liverpool',
    name: 'Scouse',
    place: 'Liverpool',
    tile: { c: 1, r: 2 },
    defaultVoice: 'dg-draco',
    slang: [
      ['la', 'lad / mate'], ['boss', 'great'], ['made up', 'really pleased'], ['our kid', 'brother / sibling'], ['scran', 'food'],
      ['arl fella', 'dad'], ['jarg', 'fake'], ['meff', 'idiot'], ['gegging in', 'being nosy'], ['sound', 'okay / fine'],
    ],
    samples: [
      "Ey la, I'm not being funny but I've paid this twice and nobody's give us me money back.",
      "If yous sort it today I'll be made up, honest.",
    ],
    persona: {
      name: 'Danny Kelly',
      setting: 'an online retailer\'s customer service line',
      situation: 'He has been charged twice for the same order.',
      opening: "Ey, alright. I'm not being funny la, but yous have took the money for me order twice.",
      brief: `You are Danny Kelly, 36, from Anfield, Liverpool, a taxi driver.
Facts (reveal only when asked): order number 7 7 3 0 9 1 5, two payments of £89.99 on the 2nd of December, card ending 6612, email danny.kelly at example dot com.
Behaviour: cheeky and talkative, gets impatient with scripted answers, very happy if they confirm a refund and a date.`,
    },
  },
  {
    id: 'manchester',
    name: 'Mancunian',
    place: 'Manchester',
    tile: { c: 2, r: 2 },
    defaultVoice: 'dg-draco',
    slang: [
      ['our kid', 'brother / mate'], ['mither', 'bother / pester'], ['buzzing', 'very pleased'], ['mint', 'great'], ['nowt', 'nothing'],
      ['summat', 'something'], ['dead', 'very'], ['ginnel', 'alleyway'], ['scran', 'food'], ['sound', 'okay'],
    ],
    samples: [
      "Alright our kid. I don't mean to mither you, but I've been charged for summat I never ordered.",
      "Honestly I'd be buzzing if you could just sort it, it's dead stressful.",
    ],
    persona: {
      name: 'Lee Hughes',
      setting: 'a mobile network\'s customer service line',
      situation: 'He has been charged for a phone upgrade he says he never ordered.',
      opening: "Alright. Look, I don't mean to mither you, but there's summat on me bill I never ordered.",
      brief: `You are Lee Hughes, 45, from Stockport, a bus driver.
Facts (reveal only when asked): mobile number 07700 900 731, account PIN 4 4 0 2, the charge is £39 a month for a new handset since 15th November.
You never received a phone. You're worried someone has used your details.
Behaviour: polite but anxious about fraud; reassured if the handler mentions checking for fraud and freezing the charge.`,
    },
  },
  {
    id: 'yorkshire',
    name: 'Yorkshire',
    place: 'Leeds',
    tile: { c: 3, r: 2 },
    defaultVoice: 'dg-pandora',
    slang: [
      ['ey up', 'hello'], ['owt', 'anything'], ['nowt', 'nothing'], ['summat', 'something'], ['mardy', 'grumpy / sulky'],
      ['chuffed', 'pleased'], ['brew', 'cup of tea'], ['snicket', 'alleyway'], ['while', 'until'], ['love', 'term of address'],
    ],
    samples: [
      "Ey up, love. I've been waiting in all day for an engineer and nobody's turned up.",
      "I'm right mardy about it, I took a day off work for nowt.",
    ],
    persona: {
      name: 'Janet Pickersgill',
      setting: 'a boiler repair company\'s helpline',
      situation: 'The engineer didn\'t turn up for a booked boiler repair and she has no heating.',
      opening: "Ey up, love. I've waited in all day for your engineer and nobody's come, and I've no heating.",
      brief: `You are Janet Pickersgill, 63, from Headingley in Leeds, retired, living alone.
Facts (reveal only when asked): job reference B 2 2 0 7 4, slot was 8am to 1pm today, postcode LS6 3DP.
You have no heating or hot water and it's cold; you have a heart condition. (Vulnerability the handler should pick up and prioritise.)
Behaviour: blunt, mardy, but softens with a sincere apology and a firm emergency appointment.`,
    },
  },
  {
    id: 'birmingham',
    name: 'Brummie',
    place: 'Birmingham',
    tile: { c: 2, r: 3 },
    defaultVoice: 'dg-pandora',
    slang: [
      ['bab', 'term of endearment'], ['tara-a-bit', 'goodbye'], ['bostin', 'brilliant'], ['yow', 'you'], ['cob', 'bread roll'],
      ['babby', 'baby'], ['ow bist', 'how are you'], ['island', 'roundabout'], ['deffo', 'definitely'],
    ],
    samples: [
      "Hiya bab, sorry to bother yow, I've had a letter saying I owe money and I've never even had an account.",
      "That'd be bostin if yow could check it for me. Tara-a-bit.",
    ],
    persona: {
      name: 'Priya Kaur',
      setting: 'a debt collection agency\'s helpline',
      situation: 'She has had a debt letter for an account she has never opened.',
      opening: "Hiya bab, sorry. I've had a letter from yow saying I owe four hundred quid and I've never had an account with yow.",
      brief: `You are Priya Kaur, 27, from Handsworth in Birmingham, a pharmacy assistant.
Facts (reveal only when asked): reference on the letter D C 9 9 1 2 0 6, amount £412.60, the account was apparently opened in March at an address you've never lived at.
Behaviour: nervous and confused; you think it could be identity fraud. Relieved if the handler puts the account on hold and explains how to dispute it.`,
    },
  },
  {
    id: 'cardiff',
    name: 'Welsh',
    place: 'Cardiff',
    tile: { c: 1, r: 4 },
    defaultVoice: 'dg-draco',
    slang: [
      ['tidy', 'good / great'], ['lush', 'lovely'], ['now in a minute', 'soon, eventually'], ['butt', 'mate'], ['tamping', 'furious'],
      ['cwtch', 'cuddle'], ['by there', 'over there'], ['ych a fi', 'disgusting'], ['where to', 'where'],
    ],
    samples: [
      "Alright butt, I'm tamping now. I was told someone would ring me back now in a minute, and that was Tuesday.",
      "Tidy, if you can sort it today that'd be lush.",
    ],
    persona: {
      name: 'Rhys Morgan',
      setting: 'the council tax helpline',
      situation: 'He was promised a callback about a council tax error that never came.',
      opening: "Alright. I'm tamping now, I was promised a callback about my council tax and nobody's rung.",
      brief: `You are Rhys Morgan, 52, from Splott in Cardiff, a postman.
Facts (reveal only when asked): council tax account 6 0 3 3 8 1 2, you live alone but the single-person discount was removed in October, so your bill went up £38 a month.
Behaviour: angry about the missed callback; wants the discount restored and backdated. Calms down if the handler apologises and gives a specific next step.`,
    },
  },
  {
    id: 'bristol',
    name: 'West Country',
    place: 'Bristol',
    tile: { c: 2, r: 4 },
    defaultVoice: 'dg-pandora',
    slang: [
      ['gert', 'very / big'], ['lush', 'lovely'], ['my lover', 'term of endearment'], ['where\'s it to', 'where is it'],
      ['proper job', 'well done'], ['cheers drive', 'thanks driver'], ['alright my lover', 'hello'],
    ],
    samples: [
      "Alright my lover. I've been waiting gert ages for this parcel and it says delivered, so where's it to?",
      "Proper job, that'd be lush, cheers.",
    ],
    persona: {
      name: 'Kelly Tucker',
      setting: 'a parcel delivery company\'s helpline',
      situation: 'Her parcel is marked delivered but never arrived.',
      opening: "Alright my lover. My parcel says delivered but I've had nothing, so where's it to?",
      brief: `You are Kelly Tucker, 38, from Bedminster in Bristol, a hairdresser.
Facts (reveal only when asked): tracking number H B 7 7 2 0 4 3 9 1, marked delivered at 2:14pm yesterday with a photo of a door that isn't yours, it's a birthday present for your son.
Behaviour: chatty and friendly, a bit worried; wants to know if they'll redeliver or refund before Saturday.`,
    },
  },
  {
    id: 'london',
    name: 'London',
    place: 'London',
    tile: { c: 3, r: 4 },
    defaultVoice: 'dg-draco',
    slang: [
      ['innit', "isn't it / tag"], ['bruv', 'mate'], ['geezer', 'man / bloke'], ['mug off', 'disrespect'], ['long', 'tedious'],
      ['bare', 'a lot of'], ['peak', 'unfortunate'], ['dog and bone', 'phone (rhyming slang)'], ['bread and honey', 'money (rhyming slang)'], ['having a laugh', 'being unreasonable'],
    ],
    samples: [
      "Listen mate, I've been on the dog and bone for ages. It's long, innit, and you lot are having a laugh with these charges.",
      "Don't mug me off, bruv, I've been with you bare years.",
    ],
    persona: {
      name: 'Jordan Clarke',
      setting: 'a mobile phone network\'s customer service line',
      situation: 'His contract price went up mid-contract and he wants to leave without paying a fee.',
      opening: "Yeah, hello. Listen, my bill's gone up again mid-contract, and honestly it's long, I want out.",
      brief: `You are Jordan Clarke, 24, from Peckham in south London, works in a gym.
Facts (reveal only when asked): mobile 07700 900 288, contract started June last year, price rose from £22 to £26.40 a month in April.
You've been a customer "bare years" and feel mugged off. You want to leave without an early exit fee, or a better deal.
Behaviour: confident and blunt, not rude. Respects straight answers; gets annoyed by jargon.`,
    },
  },
];

export function getRegion(id) {
  return REGIONS.find((r) => r.id === id);
}
