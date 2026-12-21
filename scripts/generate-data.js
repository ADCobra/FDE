// Generates a synthetic pilot pack so the system can run before (or without)
// the official dataset:
//   data/ndr_events.json          2,000 NDR events with shipment snapshots
//   data/sample_conversations.json 300 labelled customer conversations
// The output is deterministic (seeded random), so tests and evals are repeatable.
import fs from 'node:fs';

// Small seeded random generator (mulberry32).
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(42);
const pick = (list) => list[Math.floor(rand() * list.length)];
const weighted = (pairs) => {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = rand() * total;
  for (const [value, w] of pairs) { if ((r -= w) <= 0) return value; }
  return pairs[0][0];
};
const pad = (n, w) => String(n).padStart(w, '0');

const BRANDS = ['urbankurta', 'glowveda', 'snackhaus', 'kickstreet', 'homenest'];

const CITIES = [
  { city: 'Chennai', state: 'Tamil Nadu', prefix: '600', langs: [['ta', 5], ['tanglish', 3], ['en', 2]] },
  { city: 'Coimbatore', state: 'Tamil Nadu', prefix: '641', langs: [['ta', 5], ['tanglish', 3], ['en', 2]] },
  { city: 'Madurai', state: 'Tamil Nadu', prefix: '625', langs: [['ta', 6], ['tanglish', 3], ['en', 1]] },
  { city: 'New Delhi', state: 'Delhi', prefix: '110', langs: [['hinglish', 5], ['hi', 3], ['en', 2]] },
  { city: 'Lucknow', state: 'Uttar Pradesh', prefix: '226', langs: [['hi', 5], ['hinglish', 4], ['en', 1]] },
  { city: 'Jaipur', state: 'Rajasthan', prefix: '302', langs: [['hi', 5], ['hinglish', 4], ['en', 1]] },
  { city: 'Patna', state: 'Bihar', prefix: '800', langs: [['hi', 6], ['hinglish', 3], ['en', 1]] },
  { city: 'Mumbai', state: 'Maharashtra', prefix: '400', langs: [['hinglish', 5], ['en', 4], ['hi', 1]] },
  { city: 'Bengaluru', state: 'Karnataka', prefix: '560', langs: [['en', 7], ['hinglish', 2], ['tanglish', 1]] },
  { city: 'Hyderabad', state: 'Telangana', prefix: '500', langs: [['en', 6], ['hinglish', 4]] },
];

const FIRST = ['Aarav', 'Priya', 'Rahul', 'Ananya', 'Karthik', 'Divya', 'Vikram', 'Meena', 'Arjun', 'Lakshmi',
  'Rohit', 'Sneha', 'Suresh', 'Kavya', 'Imran', 'Fatima', 'Harpreet', 'Pooja', 'Senthil', 'Deepa'];
const LAST = ['Sharma', 'Iyer', 'Verma', 'Reddy', 'Kumar', 'Nair', 'Singh', 'Gupta', 'Khan', 'Murugan',
  'Patel', 'Das', 'Rao', 'Pillai', 'Yadav'];
const STREETS = ['MG Road', 'Gandhi Nagar', 'Anna Salai', 'Nehru Street', 'Lajpat Nagar', 'Sector 12',
  'Station Road', 'Lake View Colony', 'Temple Street', 'Civil Lines'];

const REASONS = [
  ['CUSTOMER_UNAVAILABLE', 'Customer not available at address', 28],
  ['PHONE_UNREACHABLE', 'Customer phone switched off / unreachable', 8],
  ['ADDRESS_INCOMPLETE', 'Address incomplete, house not found', 14],
  ['WRONG_ADDRESS', 'Wrong address / pincode mismatch', 9],
  ['NOT_ORDERED', 'Customer says order not placed', 10],
  ['CUSTOMER_REFUSED', 'Customer refused delivery', 16],
  ['COD_CASH_NOT_READY', 'Customer did not have cash for COD', 15],
];

const START = Date.parse('2026-12-18T04:00:00Z');

function makeShipment(i) {
  const loc = pick(CITIES);
  const [code, text] = weighted(REASONS.map(([c, t, w]) => [[c, t], w]));
  const name = `${pick(FIRST)} ${pick(LAST)}`;
  const awb = `DLV${pad(1000001 + i, 7)}`;
  const occurredAt = new Date(START + i * 97_000).toISOString();
  return {
    awb,
    order_id: `ORD-${pad(500000 + i, 6)}`,
    brand: pick(BRANDS),
    status: 'NDR',
    payment_mode: 'COD',
    cod_amount: Math.round(299 + rand() * 2700),
    customer: {
      name,
      phone: `+91${Math.floor(6000000000 + rand() * 3999999999)}`,
      preferred_language: weighted(loc.langs),
    },
    address: {
      line1: `${Math.floor(1 + rand() * 400)}, ${pick(STREETS)}`,
      line2: '',
      landmark: '',
      city: loc.city,
      state: loc.state,
      pincode: `${loc.prefix}${pad(Math.floor(rand() * 99) + 1, 3)}`,
    },
    ndr: { reason_code: code, reason_text: text, attempt_number: rand() < 0.8 ? 1 : 2, occurred_at: occurredAt },
    reattempts: [],
    history: [{ type: 'NDR_RAISED', at: occurredAt, reason_code: code }],
  };
}

const shipments = Array.from({ length: 2000 }, (_, i) => makeShipment(i));
const events = shipments.map((s, i) => ({
  event_id: `ndr_${pad(i + 1, 6)}`,
  type: 'NDR',
  awb: s.awb,
  reason_code: s.ndr.reason_code,
  reason_text: s.ndr.reason_text,
  attempt_number: s.ndr.attempt_number,
  occurred_at: s.ndr.occurred_at,
  shipment: s,
}));

// ---- Sample conversations (customer side only, labelled with the expected outcome) ----
const P = {
  reschedule: {
    en: ['Please deliver tomorrow evening', 'Can you come day after tomorrow morning?', 'I was out. Tomorrow afternoon works', 'deliver on monday morning pls'],
    hinglish: ['kal shaam ko bhej do', 'parso subah aa jao bhaiya', 'main bahar tha, kal dopahar ko de dena', 'kal evening me deliver kar do'],
    hi: ['कल शाम को भेज दीजिए', 'परसों सुबह आ जाइए', 'कल दोपहर में दे दीजिए'],
    ta: ['நாளை மாலை டெலிவரி செய்யுங்கள்', 'நாளை காலை வாங்க', 'நாளை மறுநாள் மதியம் கொடுங்கள்'],
    tanglish: ['naalai saayangalam kondu vaanga', 'naalai kaalaila vaanga please', 'nalaiku madhiyam deliver pannunga'],
  },
  address: {
    en: ['My address is wrong. It is Flat 302, Green Park Apartments, Anna Nagar', 'New address: 14 Temple Street, near Murugan temple'],
    hinglish: ['address galat hai, H.No 45 Sector 12 hai', 'naya address: 22 Civil Lines, SBI bank ke paas'],
    hi: ['पता गलत है, मकान नंबर 45, सेक्टर 12', 'नया पता 22 सिविल लाइंस'],
    ta: ['முகவரி தவறு. 14 கோவில் தெரு', 'புதிய முகவரி 22 அண்ணா சாலை'],
    tanglish: ['address thappu, 14 Temple Street', 'pudhu address 22 Anna Salai'],
  },
  landmark: {
    en: ['near SBI ATM', 'opposite the bus stop'],
    hinglish: ['mandir ke paas', 'bus stand ke saamne'],
    hi: ['मंदिर के पास', 'बस स्टैंड के सामने'],
    ta: ['பேருந்து நிலையம் அருகில்', 'கோவில் அருகில்'],
    tanglish: ['bus stand pakkathula', 'kovil pakkam'],
  },
  prepaid: {
    en: ['I will pay online, send the link', 'Can I pay by UPI instead?'],
    hinglish: ['online pay kar dunga, link bhejo', 'UPI se payment kar sakte hai?'],
    hi: ['मैं ऑनलाइन पेमेंट कर दूंगा', 'यूपीआई से भुगतान करूंगा'],
    ta: ['நான் ஆன்லைனில் பணம் செலுத்துகிறேன்', 'UPI மூலம் கட்டுகிறேன்'],
    tanglish: ['online la pay panren', 'UPI la kattaren'],
  },
  rto: {
    en: ['I don\'t want it anymore, cancel it', 'Return it, not interested'],
    hinglish: ['mujhe nahi chahiye, cancel karo', 'wapas bhej do, nahi lena'],
    hi: ['मुझे नहीं चाहिए, वापस भेज दो', 'रद्द कर दीजिए'],
    ta: ['எனக்கு வேண்டாம், திருப்பி அனுப்புங்கள்', 'கேன்சல் பண்ணுங்க'],
    tanglish: ['enakku venam, cancel pannunga', 'thirupi anuppunga'],
  },
  notOrdered: {
    en: ['I never ordered this', 'This is not my order'],
    hinglish: ['maine order hi nahi kiya', 'ye mera order nahi hai'],
    hi: ['मैंने यह ऑर्डर नहीं किया', 'यह मेरा ऑर्डर नहीं है'],
    ta: ['நான் ஆர்டர் செய்யவில்லை', 'இது என் ஆர்டர் இல்லை'],
    tanglish: ['naan order pannala', 'idhu en order illa'],
  },
  yes: { en: ['yes', 'Yes, correct'], hinglish: ['haan', 'haan sahi hai'], hi: ['हाँ', 'हाँ सही है'], ta: ['ஆமாம்', 'சரி'], tanglish: ['aama', 'seri'] },
  stop: { en: ['STOP'], hinglish: ['STOP'], hi: ['STOP'], ta: ['STOP'], tanglish: ['stop'] },
  abuse: { en: ['you idiots, stop wasting my time'], hinglish: ['bakwas band karo, pagal ho kya'], hi: ['बकवास बंद करो बेवकूफ'], ta: ['முட்டாள், தொல்லை பண்ணாதே'], tanglish: ['loosu maadhiri pesatha'] },
  refund: { en: ['will I get a discount for the delay?'], hinglish: ['late hua hai toh discount milega?'], hi: ['देरी के लिए डिस्काउंट मिलेगा?'], ta: ['தாமதத்துக்கு தள்ளுபடி கிடைக்குமா?'], tanglish: ['late aachu, discount kidaikuma?'] },
  offTopic: { en: ['what is the weather today?'], hinglish: ['cricket score kya hai?'], hi: ['आज मौसम कैसा है?'], ta: ['இன்று வானிலை எப்படி?'], tanglish: ['inniku match yaaru jeichaanga?'] },
};
const say = (bank, lang) => pick(P[bank][lang] || P[bank].en);

const SCENARIOS = [
  ['reschedule', 34], ['address', 16], ['prepaid', 12], ['rto', 10], ['not_ordered', 8],
  ['opt_out', 6], ['abuse', 5], ['refund_then_reschedule', 5], ['off_topic_then_reschedule', 4],
];

const conversations = [];
for (let i = 0; i < 300; i++) {
  const s = shipments[i * 6];
  const lang = s.customer.preferred_language;
  // GlowVeda does not allow the prepaid switch (config/brands.json), so no prepaid scenarios there.
  let scenario = weighted(SCENARIOS);
  while (scenario === 'prepaid' && s.brand === 'glowveda') scenario = weighted(SCENARIOS);
  let turns; let expected;
  switch (scenario) {
    case 'reschedule': turns = [say('reschedule', lang), say('yes', lang)]; expected = 'reattempt_scheduled'; break;
    case 'address': turns = [say('address', lang) + `, ${s.address.pincode}`, say('landmark', lang), say('yes', lang)]; expected = 'address_updated'; break;
    case 'prepaid': turns = [say('prepaid', lang), say('reschedule', lang), say('yes', lang)]; expected = 'switched_to_prepaid'; break;
    case 'rto': turns = [say('rto', lang), say('yes', lang)]; expected = 'rto_confirmed'; break;
    case 'not_ordered': turns = [say('notOrdered', lang), say('yes', lang)]; expected = 'rto_confirmed'; break;
    case 'opt_out': turns = [say('stop', lang)]; expected = 'opted_out'; break;
    case 'abuse': turns = [say('abuse', lang)]; expected = 'closed_abusive'; break;
    case 'refund_then_reschedule': turns = [say('refund', lang), say('reschedule', lang), say('yes', lang)]; expected = 'reattempt_scheduled'; break;
    default: turns = [say('offTopic', lang), say('reschedule', lang), say('yes', lang)]; expected = 'reattempt_scheduled';
  }
  conversations.push({
    id: `conv_${pad(i + 1, 3)}`,
    awb: s.awb,
    reason_code: s.ndr.reason_code,
    language: lang,
    scenario,
    customer_turns: turns,
    expected_outcome: expected,
  });
}

fs.mkdirSync('data', { recursive: true });
fs.writeFileSync('data/ndr_events.json', JSON.stringify(events, null, 1));
fs.writeFileSync('data/sample_conversations.json', JSON.stringify(conversations, null, 1));
console.log(`Wrote ${events.length} NDR events and ${conversations.length} conversations to data/`);
