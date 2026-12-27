// Every message the agent can send, in 5 language variants. Replies are
// templates (not free LLM text) so they are reviewed once, never promise
// refunds or discounts, and read the same in every conversation.
// Hindi and Tamil use their own scripts (bonus requirement).
//
// Placeholders: {greet} {brand} {awb} {amount} {date} {slot} {address}
// {pincode} {landmarkLine} {minDate} {maxDate} {payLink} {menu} {name}
import { INDIC_TEMPLATES, INDIC_SLOT_NAMES } from './templates-indic.js';
import { formatDate } from '../util/time.js';

const T = {
  greet_friendly: {
    en: 'Hi {name} 👋', hinglish: 'Hi {name} 👋', hi: 'नमस्ते {name} जी 🙏', ta: 'வணக்கம் {name} 🙏', tanglish: 'Vanakkam {name} 🙏',
  },
  greet_formal: {
    en: 'Dear {name},', hinglish: 'Namaste {name} ji,', hi: 'नमस्ते {name} जी,', ta: 'வணக்கம் {name},', tanglish: 'Vanakkam {name},',
  },

  // ---------- openings, one per failure reason ----------
  opening_unreachable: {
    en: "{greet} This is {brand}'s delivery assistant. We tried to deliver your order (AWB {awb}, ₹{amount} cash on delivery) but couldn't reach you. When should we come again? Reply with a day and time, e.g. \"tomorrow evening\".",
    hinglish: '{greet} Main {brand} ka delivery assistant hoon. Humne aapka order (AWB {awb}, ₹{amount} COD) deliver karne ki koshish ki, par aapse baat nahi ho payi. Dobara kab aayein? Din aur time batayein, jaise "kal shaam".',
    hi: '{greet} मैं {brand} का डिलीवरी सहायक हूँ। हमने आपका ऑर्डर (AWB {awb}, ₹{amount} कैश ऑन डिलीवरी) पहुँचाने की कोशिश की, पर आपसे संपर्क नहीं हो पाया। हम दोबारा कब आएँ? दिन और समय बताइए, जैसे "कल शाम"।',
    ta: '{greet} நான் {brand} டெலிவரி உதவியாளர். உங்கள் ஆர்டரை (AWB {awb}, ₹{amount} கேஷ் ஆன் டெலிவரி) டெலிவரி செய்ய முயன்றோம், ஆனால் உங்களைத் தொடர்பு கொள்ள முடியவில்லை. மீண்டும் எப்போது வரலாம்? நாள் மற்றும் நேரத்தைச் சொல்லுங்கள், உதா: "நாளை மாலை".',
    tanglish: '{greet} Naan {brand} delivery assistant. Ungal order (AWB {awb}, ₹{amount} COD) deliver panna try panninom, aana ungala contact panna mudiyala. Thirumba eppo varalaam? Naal and neram sollunga, eg: "naalai saayangalam".',
  },
  opening_later: {
    en: "{greet} This is {brand}'s delivery assistant. Our courier came with your order (AWB {awb}, ₹{amount} cash on delivery) and you asked us to come later. When should we deliver? Reply with a day and time, e.g. \"tomorrow evening\".",
    hinglish: '{greet} Main {brand} ka delivery assistant hoon. Courier aapka order (AWB {awb}, ₹{amount} COD) lekar aaya tha aur aapne baad mein aane ko kaha. Kab deliver karein? Din aur time batayein, jaise "kal shaam".',
    hi: '{greet} मैं {brand} का डिलीवरी सहायक हूँ। कूरियर आपका ऑर्डर (AWB {awb}, ₹{amount} कैश ऑन डिलीवरी) लेकर आया था और आपने बाद में आने को कहा। हम कब डिलीवर करें? दिन और समय बताइए, जैसे "कल शाम"।',
    ta: '{greet} நான் {brand} டெலிவரி உதவியாளர். கூரியர் உங்கள் ஆர்டருடன் (AWB {awb}, ₹{amount} கேஷ் ஆன் டெலிவரி) வந்தார், பிறகு வரச் சொன்னீர்கள். எப்போது டெலிவரி செய்யலாம்? நாள் மற்றும் நேரத்தைச் சொல்லுங்கள், உதா: "நாளை மாலை".',
    tanglish: '{greet} Naan {brand} delivery assistant. Courier ungal order (AWB {awb}, ₹{amount} COD) kondu vandhaanga, neenga apram vara sonneenga. Eppo deliver pannalaam? Naal and neram sollunga, eg: "naalai saayangalam".',
  },
  opening_address: {
    en: "{greet} This is {brand}'s delivery assistant. Our courier couldn't find your address for order AWB {awb}. Please send your full address with house number and the 6-digit pincode.",
    hinglish: '{greet} Main {brand} ka delivery assistant hoon. Humara courier aapka address dhoondh nahi paya (AWB {awb}). Kripya apna poora address, ghar number aur 6-digit pincode ke saath bhejein.',
    hi: '{greet} मैं {brand} का डिलीवरी सहायक हूँ। हमारा कूरियर आपका पता नहीं ढूँढ पाया (AWB {awb})। कृपया मकान नंबर और 6 अंकों के पिनकोड के साथ अपना पूरा पता भेजें।',
    ta: '{greet} நான் {brand} டெலிவரி உதவியாளர். எங்கள் கூரியரால் உங்கள் முகவரியைக் கண்டுபிடிக்க முடியவில்லை (AWB {awb}). வீட்டு எண் மற்றும் 6 இலக்க பின்கோடுடன் உங்கள் முழு முகவரியை அனுப்புங்கள்.',
    tanglish: '{greet} Naan {brand} delivery assistant. Engal courier-ala ungal address kandupidikka mudiyala (AWB {awb}). Veetu number and 6-digit pincode oda full address anuppunga.',
  },
  opening_not_ordered: {
    en: "{greet} This is {brand}'s delivery assistant. Our courier was told this order wasn't placed (AWB {awb}, ₹{amount} COD). Did you place this order? Reply YES or NO.",
    hinglish: '{greet} Main {brand} ka delivery assistant hoon. Courier ko bataya gaya ki yeh order aapne nahi kiya (AWB {awb}, ₹{amount} COD). Kya yeh order aapne kiya tha? HAAN ya NAHI likhein.',
    hi: '{greet} मैं {brand} का डिलीवरी सहायक हूँ। कूरियर को बताया गया कि यह ऑर्डर आपने नहीं किया (AWB {awb}, ₹{amount} COD)। क्या यह ऑर्डर आपने किया था? "हाँ" या "नहीं" लिखें।',
    ta: '{greet} நான் {brand} டெலிவரி உதவியாளர். இந்த ஆர்டரை நீங்கள் செய்யவில்லை என்று கூரியரிடம் கூறப்பட்டது (AWB {awb}, ₹{amount} COD). இந்த ஆர்டரை நீங்கள் செய்தீர்களா? "ஆமாம்" அல்லது "இல்லை" என்று பதில் அனுப்புங்கள்.',
    tanglish: '{greet} Naan {brand} delivery assistant. Indha order neenga pannala-nu courier kitta sonnanga (AWB {awb}, ₹{amount} COD). Indha order neenga panneengala? AAMA illa ILLA-nu reply pannunga.',
  },
  opening_refused: {
    en: "{greet} This is {brand}'s delivery assistant. Your order (AWB {awb}, ₹{amount} COD) couldn't be handed over today. If you'd still like it, we can deliver again or you can pay online. Would you like the delivery?",
    hinglish: '{greet} Main {brand} ka delivery assistant hoon. Aapka order (AWB {awb}, ₹{amount} COD) aaj deliver nahi ho paya. Agar abhi bhi chahiye, toh hum dobara bhej sakte hain ya aap online pay kar sakte hain. Kya aapko delivery chahiye?',
    hi: '{greet} मैं {brand} का डिलीवरी सहायक हूँ। आपका ऑर्डर (AWB {awb}, ₹{amount} COD) आज डिलीवर नहीं हो पाया। अगर आपको अब भी चाहिए, तो हम दोबारा भेज सकते हैं या आप ऑनलाइन भुगतान कर सकते हैं। क्या आपको डिलीवरी चाहिए?',
    ta: '{greet} நான் {brand} டெலிவரி உதவியாளர். உங்கள் ஆர்டர் (AWB {awb}, ₹{amount} COD) இன்று டெலிவரி ஆகவில்லை. இன்னும் வேண்டுமென்றால், மீண்டும் டெலிவரி செய்யலாம் அல்லது ஆன்லைனில் பணம் செலுத்தலாம். டெலிவரி வேண்டுமா?',
    tanglish: '{greet} Naan {brand} delivery assistant. Ungal order (AWB {awb}, ₹{amount} COD) inniku deliver aagala. Innum venumna, thirumba deliver panrom illa online-la pay pannalaam. Delivery venuma?',
  },
  opening_cod: {
    en: "{greet} This is {brand}'s delivery assistant. We came with your order (AWB {awb}) but the ₹{amount} cash wasn't ready. No problem: we can come on a day that suits you, or you can pay online instead. What would you prefer?\n{menu}",
    hinglish: '{greet} Main {brand} ka delivery assistant hoon. Hum aapka order (AWB {awb}) lekar aaye the par ₹{amount} cash ready nahi tha. Koi baat nahi: hum aapke suvidha ke din aa sakte hain, ya aap online pay kar sakte hain. Aap kya chahenge?\n{menu}',
    hi: '{greet} मैं {brand} का डिलीवरी सहायक हूँ। हम आपका ऑर्डर (AWB {awb}) लेकर आए थे, पर ₹{amount} नकद तैयार नहीं था। कोई बात नहीं: हम आपकी सुविधा के दिन आ सकते हैं, या आप ऑनलाइन भुगतान कर सकते हैं। आप क्या चाहेंगे?\n{menu}',
    ta: '{greet} நான் {brand} டெலிவரி உதவியாளர். உங்கள் ஆர்டருடன் (AWB {awb}) வந்தோம், ஆனால் ₹{amount} பணம் தயாராக இல்லை. பரவாயில்லை: உங்களுக்கு வசதியான நாளில் வரலாம், அல்லது ஆன்லைனில் பணம் செலுத்தலாம். என்ன செய்யலாம்?\n{menu}',
    tanglish: '{greet} Naan {brand} delivery assistant. Ungal order (AWB {awb}) kondu vandhom, aana ₹{amount} cash ready-a illa. Paravaayilla: ungalukku vasathiyana naal-la varalaam, illa online-la pay pannalaam. Enna pannalaam?\n{menu}',
  },
  opening_generic: {
    en: "{greet} This is {brand}'s delivery assistant. We couldn't deliver your order (AWB {awb}) today. How can we help?\n{menu}",
    hinglish: '{greet} Main {brand} ka delivery assistant hoon. Aaj aapka order (AWB {awb}) deliver nahi ho paya. Hum kaise madad karein?\n{menu}',
    hi: '{greet} मैं {brand} का डिलीवरी सहायक हूँ। आज आपका ऑर्डर (AWB {awb}) डिलीवर नहीं हो पाया। हम कैसे मदद करें?\n{menu}',
    ta: '{greet} நான் {brand} டெலிவரி உதவியாளர். இன்று உங்கள் ஆர்டரை (AWB {awb}) டெலிவரி செய்ய முடியவில்லை. எப்படி உதவலாம்?\n{menu}',
    tanglish: '{greet} Naan {brand} delivery assistant. Inniku ungal order (AWB {awb}) deliver panna mudiyala. Eppadi help pannalaam?\n{menu}',
  },

  // ---------- menu lines (only the brand's allowed actions are shown) ----------
  menu_reschedule: { en: '1️⃣ Choose a new delivery day', hinglish: '1️⃣ Naya delivery din chunein', hi: '1️⃣ डिलीवरी का नया दिन चुनें', ta: '1️⃣ புதிய டெலிவரி நாள்', tanglish: '1️⃣ Pudhu delivery naal' },
  menu_address: { en: '2️⃣ Correct my address', hinglish: '2️⃣ Address theek karein', hi: '2️⃣ पता ठीक करें', ta: '2️⃣ முகவரியைத் திருத்த', tanglish: '2️⃣ Address correct panna' },
  menu_prepaid: { en: '3️⃣ Pay online (no cash needed)', hinglish: '3️⃣ Online pay karein (cash ki zarurat nahi)', hi: '3️⃣ ऑनलाइन भुगतान करें (नकद की ज़रूरत नहीं)', ta: '3️⃣ ஆன்லைனில் பணம் செலுத்த (பணம் தேவையில்லை)', tanglish: '3️⃣ Online-la pay panna (cash venam)' },
  menu_rto: { en: "4️⃣ I don't want this order", hinglish: '4️⃣ Mujhe yeh order nahi chahiye', hi: '4️⃣ मुझे यह ऑर्डर नहीं चाहिए', ta: '4️⃣ இந்த ஆர்டர் வேண்டாம்', tanglish: '4️⃣ Indha order venam' },
  menu_hint: { en: 'Reply with a number.', hinglish: 'Number likh kar reply karein.', hi: 'नंबर लिखकर जवाब दें।', ta: 'எண்ணை அனுப்புங்கள்.', tanglish: 'Number anuppunga.' },

  // ---------- questions ----------
  ask_date: {
    en: 'When should we deliver? Reply with a day and time, e.g. "tomorrow evening". We can come any day from {minDate} to {maxDate}, except Sunday.',
    hinglish: 'Kab deliver karein? Din aur time batayein, jaise "kal shaam". Hum {minDate} se {maxDate} tak kisi bhi din aa sakte hain (Sunday chhod kar).',
    hi: 'हम कब डिलीवर करें? दिन और समय बताइए, जैसे "कल शाम"। हम {minDate} से {maxDate} तक किसी भी दिन आ सकते हैं (रविवार छोड़कर)।',
    ta: 'எப்போது டெலிவரி செய்யலாம்? நாள் மற்றும் நேரத்தைச் சொல்லுங்கள், உதா: "நாளை மாலை". {minDate} முதல் {maxDate} வரை ஞாயிறு தவிர எந்த நாளும் வரலாம்.',
    tanglish: 'Eppo deliver pannalaam? Naal and neram sollunga, eg: "naalai saayangalam". {minDate} mudhal {maxDate} varai Sunday thavira endha naalum varalaam.',
  },
  ask_slot: {
    en: 'What time on {date} suits you: morning (9 AM–12 PM), afternoon (12–4 PM) or evening (4–8 PM)?',
    hinglish: '{date} ko kaunsa time theek rahega: subah (9–12), dopahar (12–4) ya shaam (4–8)?',
    hi: '{date} को कौन-सा समय ठीक रहेगा: सुबह (9–12), दोपहर (12–4) या शाम (4–8)?',
    ta: '{date} அன்று எந்த நேரம் வசதி: காலை (9–12), மதியம் (12–4) அல்லது மாலை (4–8)?',
    tanglish: '{date} andru endha neram okay: kaalai (9–12), madhiyam (12–4) illa saayangalam (4–8)?',
  },
  invalid_date: {
    en: 'Sorry, we can deliver between {minDate} and {maxDate}, except Sunday. Which day in that range works for you?',
    hinglish: 'Maaf kijiye, hum {minDate} se {maxDate} ke beech deliver kar sakte hain (Sunday nahi). Inme se kaunsa din theek rahega?',
    hi: 'माफ़ कीजिए, हम {minDate} से {maxDate} के बीच डिलीवर कर सकते हैं (रविवार नहीं)। इनमें से कौन-सा दिन ठीक रहेगा?',
    ta: 'மன்னிக்கவும், {minDate} முதல் {maxDate} வரை (ஞாயிறு தவிர) மட்டுமே டெலிவரி செய்ய முடியும். இதில் எந்த நாள் வசதி?',
    tanglish: 'Sorry, {minDate} mudhal {maxDate} varai (Sunday thavira) dhaan deliver panna mudiyum. Idhula endha naal okay?',
  },
  ask_address: {
    en: 'Please send your full address with house number, street and area.',
    hinglish: 'Kripya apna poora address bhejein: ghar number, gali aur area.',
    hi: 'कृपया अपना पूरा पता भेजें: मकान नंबर, गली और इलाका।',
    ta: 'வீட்டு எண், தெரு மற்றும் பகுதியுடன் உங்கள் முழு முகவரியை அனுப்புங்கள்.',
    tanglish: 'Veetu number, theru and area oda full address anuppunga.',
  },
  ask_pincode: {
    en: 'Thanks! Please also send the 6-digit pincode.',
    hinglish: 'Dhanyavaad! Ab 6-digit pincode bhi bhejein.',
    hi: 'धन्यवाद! अब 6 अंकों का पिनकोड भी भेजें।',
    ta: 'நன்றி! 6 இலக்க பின்கோடையும் அனுப்புங்கள்.',
    tanglish: 'Nandri! 6-digit pincode-um anuppunga.',
  },
  invalid_pincode: {
    en: "That pincode doesn't look right. Please send the 6-digit pincode of the delivery address.",
    hinglish: 'Yeh pincode sahi nahi lag raha. Kripya delivery address ka 6-digit pincode bhejein.',
    hi: 'यह पिनकोड सही नहीं लग रहा। कृपया डिलीवरी पते का 6 अंकों का पिनकोड भेजें।',
    ta: 'இந்த பின்கோடு சரியாகத் தெரியவில்லை. டெலிவரி முகவரியின் 6 இலக்க பின்கோடை அனுப்புங்கள்.',
    tanglish: 'Indha pincode correct-a illa. Delivery address-oda 6-digit pincode anuppunga.',
  },
  unserviceable_pincode: {
    en: "Sorry, we don't deliver to pincode {pincode} yet. Is there another address, with a different pincode, where you can receive it?",
    hinglish: 'Maaf kijiye, pincode {pincode} par abhi delivery nahi hoti. Kya koi aur address hai (alag pincode wala) jahan aap order le sakein?',
    hi: 'माफ़ कीजिए, पिनकोड {pincode} पर अभी डिलीवरी नहीं होती। क्या कोई और पता है (दूसरे पिनकोड वाला) जहाँ आप ऑर्डर ले सकें?',
    ta: 'மன்னிக்கவும், பின்கோடு {pincode}-க்கு இன்னும் டெலிவரி இல்லை. வேறு பின்கோடு உள்ள வேறு முகவரி ஏதாவது உள்ளதா?',
    tanglish: 'Sorry, pincode {pincode}-ku innum delivery illa. Vera pincode oda vera address edhavadhu irukka?',
  },
  ask_landmark: {
    en: 'Got it. Is there a landmark near your place (a shop, temple, school)? It helps the courier. Reply NO if there is none.',
    hinglish: 'Samajh gaya. Aapke ghar ke paas koi landmark hai (dukaan, mandir, school)? Courier ko aasani hogi. Na ho toh NAHI likhein.',
    hi: 'समझ गया। आपके घर के पास कोई निशानी है (दुकान, मंदिर, स्कूल)? इससे कूरियर को आसानी होगी। न हो तो "नहीं" लिखें।',
    ta: 'புரிந்தது. உங்கள் வீட்டருகே ஏதாவது அடையாளம் உள்ளதா (கடை, கோவில், பள்ளி)? கூரியருக்கு உதவும். இல்லையென்றால் "இல்லை" என்று அனுப்புங்கள்.',
    tanglish: 'Purinjudhu. Ungal veetu pakkathula edhavadhu landmark irukka (kadai, kovil, school)? Courier-ku help aagum. Illana ILLA-nu anuppunga.',
  },

  // ---------- confirmations (we always read the outcome back before writing) ----------
  confirm_reschedule: {
    en: 'Please confirm: we\'ll deliver on {date}, {slot}. Reply YES to confirm, or tell me what to change.',
    hinglish: 'Confirm karein: hum {date}, {slot} deliver karenge. Confirm karne ke liye HAAN likhein, ya batayein kya badalna hai.',
    hi: 'कृपया पुष्टि करें: हम {date}, {slot} डिलीवर करेंगे। पुष्टि के लिए "हाँ" लिखें, या बताइए क्या बदलना है।',
    ta: 'உறுதிப்படுத்துங்கள்: {date}, {slot} டெலிவரி செய்வோம். உறுதிப்படுத்த "ஆமாம்" என்று அனுப்புங்கள், அல்லது என்ன மாற்ற வேண்டும் என்று சொல்லுங்கள்.',
    tanglish: 'Confirm pannunga: {date}, {slot} deliver panrom. Confirm panna AAMA-nu anuppunga, illa enna maathanum-nu sollunga.',
  },
  confirm_address: {
    en: 'Please confirm the new address:\n📍 {address}, {pincode}{landmarkLine}\nThe courier will get it on the next delivery run. Reply YES to confirm, or tell me what to change.',
    hinglish: 'Naya address confirm karein:\n📍 {address}, {pincode}{landmarkLine}\nCourier ko yeh agle delivery run mein mil jayega. Confirm ke liye HAAN likhein, ya batayein kya badalna hai.',
    hi: 'कृपया नए पते की पुष्टि करें:\n📍 {address}, {pincode}{landmarkLine}\nकूरियर को यह अगले डिलीवरी राउंड में मिल जाएगा। पुष्टि के लिए "हाँ" लिखें, या बताइए क्या बदलना है।',
    ta: 'புதிய முகவரியை உறுதிப்படுத்துங்கள்:\n📍 {address}, {pincode}{landmarkLine}\nஅடுத்த டெலிவரி சுற்றில் கூரியருக்கு இது கிடைக்கும். உறுதிப்படுத்த "ஆமாம்" என்று அனுப்புங்கள், அல்லது என்ன மாற்ற வேண்டும் என்று சொல்லுங்கள்.',
    tanglish: 'Pudhu address confirm pannunga:\n📍 {address}, {pincode}{landmarkLine}\nAdutha delivery run-la courier-ku idhu kidaikkum. Confirm panna AAMA-nu anuppunga, illa enna maathanum-nu sollunga.',
  },
  landmark_line: { en: '\n🏁 Landmark: {landmark}', hinglish: '\n🏁 Landmark: {landmark}', hi: '\n🏁 निशानी: {landmark}', ta: '\n🏁 அடையாளம்: {landmark}', tanglish: '\n🏁 Landmark: {landmark}' },
  confirm_prepaid: {
    en: 'Please confirm: you\'d like to pay ₹{amount} online instead of cash. We\'ll send you a payment link. Reply YES to confirm.',
    hinglish: 'Confirm karein: aap cash ki jagah ₹{amount} online pay karenge. Hum aapko payment link bhejenge. HAAN likhein.',
    hi: 'कृपया पुष्टि करें: आप नकद की जगह ₹{amount} ऑनलाइन भुगतान करेंगे। हम आपको भुगतान लिंक भेजेंगे। "हाँ" लिखें।',
    ta: 'உறுதிப்படுத்துங்கள்: பணமாக இல்லாமல் ₹{amount} ஆன்லைனில் செலுத்துவீர்கள். பணம் செலுத்தும் இணைப்பை அனுப்புவோம். "ஆமாம்" என்று அனுப்புங்கள்.',
    tanglish: 'Confirm pannunga: cash-ku badhil ₹{amount} online-la pay pannuveenga. Payment link anuppurom. AAMA-nu anuppunga.',
  },
  confirm_rto: {
    en: 'Just to confirm: you don\'t want this order and we should send it back to the seller. Reply YES to confirm, or NO if you\'d like it delivered.',
    hinglish: 'Confirm karein: aapko yeh order nahi chahiye aur hum ise seller ko wapas bhej dein? Confirm ke liye HAAN, ya delivery chahiye toh NAHI likhein.',
    hi: 'पुष्टि करें: आपको यह ऑर्डर नहीं चाहिए और हम इसे विक्रेता को वापस भेज दें? पुष्टि के लिए "हाँ", या डिलीवरी चाहिए तो "नहीं" लिखें।',
    ta: 'உறுதிப்படுத்துங்கள்: இந்த ஆர்டர் உங்களுக்கு வேண்டாம், விற்பனையாளருக்குத் திருப்பி அனுப்பலாமா? உறுதிப்படுத்த "ஆமாம்", டெலிவரி வேண்டுமென்றால் "இல்லை" என்று அனுப்புங்கள்.',
    tanglish: 'Confirm pannunga: indha order ungalukku venam, seller-ku thirupi anuppalaama? Confirm panna AAMA, delivery venumna ILLA-nu anuppunga.',
  },

  // ---------- results ----------
  done_reschedule: {
    en: 'Done ✅ Your delivery is booked for {date}, {slot}. Please keep ₹{amount} ready. The courier will call before arriving.',
    hinglish: 'Ho gaya ✅ Aapki delivery {date}, {slot} ke liye book hai. Kripya ₹{amount} ready rakhein. Courier aane se pehle call karega.',
    hi: 'हो गया ✅ आपकी डिलीवरी {date}, {slot} के लिए बुक है। कृपया ₹{amount} तैयार रखें। कूरियर आने से पहले कॉल करेगा।',
    ta: 'முடிந்தது ✅ உங்கள் டெலிவரி {date}, {slot} பதிவு செய்யப்பட்டது. ₹{amount} தயாராக வைத்திருங்கள். கூரியர் வருவதற்கு முன் அழைப்பார்.',
    tanglish: 'Mudinjudhu ✅ Ungal delivery {date}, {slot}-ku book aagiduchu. ₹{amount} ready-a vechukonga. Courier varradhukku munnadi call pannuvaanga.',
  },
  done_address: {
    en: 'Done ✅ Your address is updated. The courier will use it on the next delivery run and call before arriving.',
    hinglish: 'Ho gaya ✅ Aapka address update ho gaya hai. Courier agle delivery run mein isi address par aayega aur aane se pehle call karega.',
    hi: 'हो गया ✅ आपका पता अपडेट हो गया है। कूरियर अगले डिलीवरी राउंड में इसी पते पर आएगा और आने से पहले कॉल करेगा।',
    ta: 'முடிந்தது ✅ உங்கள் முகவரி புதுப்பிக்கப்பட்டது. அடுத்த டெலிவரி சுற்றில் கூரியர் இந்த முகவரிக்கு வருவார், வருவதற்கு முன் அழைப்பார்.',
    tanglish: 'Mudinjudhu ✅ Ungal address update aagiduchu. Adutha delivery run-la courier indha address-ku varuvaanga, munnadi call pannuvaanga.',
  },
  done_prepaid: {
    en: 'Done ✅ Here is your payment link for ₹{amount}: {payLink}\nOnce you pay, the courier will deliver on the next run. No cash needed.',
    hinglish: 'Ho gaya ✅ ₹{amount} ka payment link yeh hai: {payLink}\nPay karne ke baad courier agle run mein deliver karega. Cash ki zarurat nahi.',
    hi: 'हो गया ✅ ₹{amount} का भुगतान लिंक यह है: {payLink}\nभुगतान के बाद कूरियर अगले राउंड में डिलीवर करेगा। नकद की ज़रूरत नहीं।',
    ta: 'முடிந்தது ✅ ₹{amount} செலுத்துவதற்கான இணைப்பு: {payLink}\nபணம் செலுத்திய பின் அடுத்த சுற்றில் கூரியர் டெலிவரி செய்வார். பணம் தேவையில்லை.',
    tanglish: 'Mudinjudhu ✅ ₹{amount} pay panna link: {payLink}\nPay pannadhukku apram adutha run-la courier deliver pannuvaanga. Cash venam.',
  },
  done_rto: {
    en: "Okay, we've stopped the delivery and the order will go back to the seller. Thank you for letting us know 🙏",
    hinglish: 'Theek hai, humne delivery rok di hai aur order seller ko wapas jayega. Batane ke liye dhanyavaad 🙏',
    hi: 'ठीक है, हमने डिलीवरी रोक दी है और ऑर्डर विक्रेता को वापस जाएगा। बताने के लिए धन्यवाद 🙏',
    ta: 'சரி, டெலிவரியை நிறுத்திவிட்டோம், ஆர்டர் விற்பனையாளருக்குத் திரும்பிச் செல்லும். தெரிவித்ததற்கு நன்றி 🙏',
    tanglish: 'Seri, delivery-a niruthittom, order seller-ku thirumbi pogum. Sonnadhukku nandri 🙏',
  },
  write_failed: {
    en: "Thank you! I couldn't update our system just now, so I've passed this to our team. They'll confirm here shortly.",
    hinglish: 'Dhanyavaad! Abhi system update nahi ho paya, isliye maine yeh humari team ko de diya hai. Woh jaldi yahin confirm karenge.',
    hi: 'धन्यवाद! अभी सिस्टम अपडेट नहीं हो पाया, इसलिए मैंने यह हमारी टीम को दे दिया है। वे जल्द ही यहीं पुष्टि करेंगे।',
    ta: 'நன்றி! இப்போது எங்கள் அமைப்பைப் புதுப்பிக்க முடியவில்லை, எனவே எங்கள் குழுவிடம் ஒப்படைத்துள்ளேன். அவர்கள் விரைவில் இங்கே உறுதிப்படுத்துவார்கள்.',
    tanglish: 'Nandri! Ippo system update panna mudiyala, adhanaala engal team kitta kuduthutten. Avanga seekiram inga confirm pannuvaanga.',
  },

  // ---------- conversation management ----------
  what_change: {
    en: 'No problem. What would you like to do?\n{menu}',
    hinglish: 'Koi baat nahi. Aap kya karna chahenge?\n{menu}',
    hi: 'कोई बात नहीं। आप क्या करना चाहेंगे?\n{menu}',
    ta: 'பரவாயில்லை. என்ன செய்ய விரும்புகிறீர்கள்?\n{menu}',
    tanglish: 'Paravaayilla. Enna pannanum?\n{menu}',
  },
  clarify: {
    en: "Sorry, I didn't get that.\n{menu}",
    hinglish: 'Maaf kijiye, samajh nahi aaya.\n{menu}',
    hi: 'माफ़ कीजिए, समझ नहीं आया।\n{menu}',
    ta: 'மன்னிக்கவும், புரியவில்லை.\n{menu}',
    tanglish: 'Sorry, puriyala.\n{menu}',
  },
  sorry_unclear: {
    en: "Sorry, I didn't catch that.", hinglish: 'Maaf kijiye, samajh nahi aaya.', hi: 'माफ़ कीजिए, समझ नहीं आया।', ta: 'மன்னிக்கவும், புரியவில்லை.', tanglish: 'Sorry, puriyala.',
  },
  off_topic: {
    en: 'I can only help with your delivery (AWB {awb}).',
    hinglish: 'Main sirf aapki delivery (AWB {awb}) mein madad kar sakta hoon.',
    hi: 'मैं केवल आपकी डिलीवरी (AWB {awb}) में मदद कर सकता हूँ।',
    ta: 'உங்கள் டெலிவரிக்கு (AWB {awb}) மட்டுமே என்னால் உதவ முடியும்.',
    tanglish: 'Ungal delivery (AWB {awb}) vishayathula mattum dhaan help panna mudiyum.',
  },
  no_promise: {
    en: "I'm sorry for the trouble. I'm not able to offer refunds or discounts, but I can book a new delivery for you, or arrange a return if you don't want the order.",
    hinglish: 'Asuvidha ke liye maafi. Main refund ya discount nahi de sakta, lekin aapke liye nayi delivery book kar sakta hoon, ya order nahi chahiye toh return karwa sakta hoon.',
    hi: 'असुविधा के लिए खेद है। मैं रिफंड या छूट नहीं दे सकता, लेकिन आपके लिए नई डिलीवरी बुक कर सकता हूँ, या ऑर्डर नहीं चाहिए तो वापसी करवा सकता हूँ।',
    ta: 'சிரமத்திற்கு மன்னிக்கவும். ரீஃபண்ட் அல்லது தள்ளுபடி வழங்க முடியாது, ஆனால் புதிய டெலிவரியை பதிவு செய்யலாம், அல்லது ஆர்டர் வேண்டாமென்றால் திருப்பி அனுப்பலாம்.',
    tanglish: 'Sirammathukku sorry. Refund illa discount kudukka mudiyadhu, aana pudhu delivery book pannalaam, illa order venamna return pannalaam.',
  },
  not_available: {
    en: "Sorry, that option isn't available for this order.",
    hinglish: 'Maaf kijiye, yeh option is order ke liye uplabdh nahi hai.',
    hi: 'माफ़ कीजिए, यह विकल्प इस ऑर्डर के लिए उपलब्ध नहीं है।',
    ta: 'மன்னிக்கவும், இந்த ஆர்டருக்கு அந்த வசதி இல்லை.',
    tanglish: 'Sorry, indha order-ku andha option illa.',
  },
  human_handoff: {
    en: "Sure, I'm connecting you to someone from our team. They'll reply here shortly.",
    hinglish: 'Zaroor, main aapko humari team ke kisi vyakti se jod raha hoon. Woh jaldi yahin reply karenge.',
    hi: 'ज़रूर, मैं आपको हमारी टीम के किसी सदस्य से जोड़ रहा हूँ। वे जल्द ही यहीं जवाब देंगे।',
    ta: 'சரி, எங்கள் குழுவில் ஒருவரிடம் இணைக்கிறேன். அவர்கள் விரைவில் இங்கே பதில் அளிப்பார்கள்.',
    tanglish: 'Seri, engal team-la oruthar kitta connect panren. Avanga seekiram inga reply pannuvaanga.',
  },
  held_for_review: {
    en: "Thanks, noted. Our team will check it and confirm here shortly.",
    hinglish: 'Dhanyavaad, note kar liya. Humari team check karke yahin jaldi confirm karegi.',
    hi: 'धन्यवाद, नोट कर लिया। हमारी टीम जाँच करके जल्द ही यहीं पुष्टि करेगी।',
    ta: 'நன்றி, குறித்துக்கொண்டோம். எங்கள் குழு சரிபார்த்து விரைவில் இங்கே உறுதிப்படுத்தும்.',
    tanglish: 'Nandri, note pannitom. Engal team check panni seekiram inga confirm pannuvaanga.',
  },
  ops_joined: {
    en: 'A Dellivery team member has joined this chat.',
    hinglish: 'Dellivery team ke ek member is chat mein jud gaye hain.',
    hi: 'Dellivery टीम के एक सदस्य इस चैट में जुड़ गए हैं।',
    ta: 'Dellivery குழு உறுப்பினர் ஒருவர் இந்த உரையாடலில் இணைந்துள்ளார்.',
    tanglish: 'Dellivery team member oruthar indha chat-la join panni irukkaanga.',
  },
  agent_back: {
    en: "You're chatting with the Dellivery assistant again.",
    hinglish: 'Ab aap phir se Dellivery assistant se baat kar rahe hain.',
    hi: 'अब आप फिर से Dellivery सहायक से बात कर रहे हैं।',
    ta: 'நீங்கள் மீண்டும் Dellivery உதவியாளருடன் பேசுகிறீர்கள்.',
    tanglish: 'Neenga meendum Dellivery assistant kooda pesureenga.',
  },
  abuse_close: {
    en: "I understand you're upset, and I'm sorry for the trouble. I'll close this chat now. If you'd like help with this delivery later, reply HELP and someone from our team will contact you.",
    hinglish: 'Main samajhta hoon aap pareshan hain, asuvidha ke liye maafi. Main yeh chat ab band kar raha hoon. Baad mein delivery mein madad chahiye toh HELP likhein, humari team aapse sampark karegi.',
    hi: 'मैं समझता हूँ कि आप परेशान हैं, असुविधा के लिए खेद है। मैं यह चैट अब बंद कर रहा हूँ। बाद में डिलीवरी में मदद चाहिए तो HELP लिखें, हमारी टीम आपसे संपर्क करेगी।',
    ta: 'நீங்கள் வருத்தத்தில் இருப்பது புரிகிறது, சிரமத்திற்கு மன்னிக்கவும். இந்த உரையாடலை இப்போது முடிக்கிறேன். பின்னர் உதவி வேண்டுமென்றால் HELP என்று அனுப்புங்கள், எங்கள் குழு உங்களைத் தொடர்பு கொள்ளும்.',
    tanglish: 'Neenga kovama irukkeenga-nu puriyudhu, sirammathukku sorry. Indha chat-a ippo close panren. Apram help venumna HELP-nu anuppunga, engal team ungala contact pannuvaanga.',
  },
  optout_ack: {
    en: "You've been unsubscribed. We won't message you about this order again.",
    hinglish: 'Aapko unsubscribe kar diya gaya hai. Is order ke baare mein ab message nahi aayega.',
    hi: 'आपको अनसब्सक्राइब कर दिया गया है। इस ऑर्डर के बारे में अब संदेश नहीं आएगा।',
    ta: 'நீங்கள் விலக்கப்பட்டீர்கள். இந்த ஆர்டர் பற்றி இனி செய்தி அனுப்ப மாட்டோம்.',
    tanglish: 'Ungala unsubscribe pannittom. Indha order pathi inimel message anuppa maattom.',
  },
  reminder: {
    en: 'Hi {name}, just checking in about your order (AWB {awb}). If we don\'t hear back, it may be returned to the seller. Reply with a day for delivery, or 4 if you don\'t want it. Reply STOP to opt out.',
    hinglish: 'Hi {name}, aapke order (AWB {awb}) ke baare mein yaad dila rahe hain. Jawab na milne par yeh seller ko wapas ja sakta hai. Delivery ka din batayein, ya nahi chahiye toh 4 likhein. Message band karne ke liye STOP likhein.',
    hi: 'नमस्ते {name} जी, आपके ऑर्डर (AWB {awb}) के बारे में याद दिला रहे हैं। जवाब न मिलने पर यह विक्रेता को वापस जा सकता है। डिलीवरी का दिन बताइए, या नहीं चाहिए तो 4 लिखें। संदेश बंद करने के लिए STOP लिखें।',
    ta: 'வணக்கம் {name}, உங்கள் ஆர்டர் (AWB {awb}) பற்றி நினைவூட்டுகிறோம். பதில் வராவிட்டால் அது விற்பனையாளருக்குத் திரும்பலாம். டெலிவரி நாளைச் சொல்லுங்கள், வேண்டாமென்றால் 4 அனுப்புங்கள். செய்திகளை நிறுத்த STOP அனுப்புங்கள்.',
    tanglish: 'Vanakkam {name}, ungal order (AWB {awb}) pathi remind panrom. Reply varalana adhu seller-ku thirumbalaam. Delivery naal sollunga, venamna 4 anuppunga. Message niruththa STOP anuppunga.',
  },
  closed: {
    en: 'This request is already completed. For anything else, please contact {brand} support. Thank you!',
    hinglish: 'Yeh request poori ho chuki hai. Kisi aur madad ke liye {brand} support se sampark karein. Dhanyavaad!',
    hi: 'यह अनुरोध पूरा हो चुका है। किसी और मदद के लिए {brand} सपोर्ट से संपर्क करें। धन्यवाद!',
    ta: 'இந்தக் கோரிக்கை ஏற்கனவே முடிந்தது. வேறு உதவிக்கு {brand} ஆதரவைத் தொடர்பு கொள்ளுங்கள். நன்றி!',
    tanglish: 'Indha request already mudinjudhu. Vera help-ku {brand} support-a contact pannunga. Nandri!',
  },
  voice_script: {
    en: 'Hello {name}, this is {brand} delivery. We could not deliver your order. Press 1 to get it delivered tomorrow. Press 2 to talk to our team. Press 3 if you do not want the order.',
    hinglish: 'Namaste {name}, main {brand} delivery se bol raha hoon. Aapka order deliver nahi ho paya. Kal delivery ke liye 1 dabayein. Team se baat karne ke liye 2 dabayein. Order nahi chahiye toh 3 dabayein.',
    hi: 'नमस्ते {name}, मैं {brand} डिलीवरी से बोल रहा हूँ। आपका ऑर्डर डिलीवर नहीं हो पाया। कल डिलीवरी के लिए 1 दबाएँ। टीम से बात करने के लिए 2 दबाएँ। ऑर्डर नहीं चाहिए तो 3 दबाएँ।',
    ta: 'வணக்கம் {name}, {brand} டெலிவரியிலிருந்து பேசுகிறோம். உங்கள் ஆர்டரை டெலிவரி செய்ய முடியவில்லை. நாளை டெலிவரிக்கு 1 அழுத்தவும். எங்கள் குழுவுடன் பேச 2 அழுத்தவும். ஆர்டர் வேண்டாமென்றால் 3 அழுத்தவும்.',
    tanglish: 'Vanakkam {name}, {brand} delivery-la irundhu pesurom. Ungal order deliver panna mudiyala. Naalai delivery-ku 1 press pannunga. Team kitta pesa 2 press pannunga. Order venamna 3 press pannunga.',
  },
};

// ---------- added for the 17 improvements ----------
Object.assign(T, {
  // Brand voice (idea 8): a seller can give the assistant a name.
  greet_named_friendly: {
    en: "Hi {name} 👋 I'm {botName}.", hinglish: 'Hi {name} 👋 Main {botName} hoon.', hi: 'नमस्ते {name} जी 🙏 मैं {botName} हूँ।', ta: 'வணக்கம் {name} 🙏 நான் {botName}.', tanglish: 'Vanakkam {name} 🙏 Naan {botName}.',
  },
  greet_named_formal: {
    en: "Dear {name}, I'm {botName}.", hinglish: 'Namaste {name} ji, main {botName} hoon.', hi: 'नमस्ते {name} जी, मैं {botName} हूँ।', ta: 'வணக்கம் {name}, நான் {botName}.', tanglish: 'Vanakkam {name}, naan {botName}.',
  },
  // A/B test version B (idea 7): a gentle nudge to reply soon.
  urgency_line: {
    en: "Please reply soon, so we can deliver it before it's sent back to the seller.",
    hinglish: 'Kripya jaldi reply karein, taaki seller ko wapas jaane se pehle hum ise deliver kar sakein.',
    hi: 'कृपया जल्दी जवाब दें, ताकि विक्रेता को वापस जाने से पहले हम इसे डिलीवर कर सकें।',
    ta: 'விற்பனையாளருக்குத் திரும்பிச் செல்லும் முன் டெலிவரி செய்ய, தயவுசெய்து விரைவில் பதில் அனுப்புங்கள்.',
    tanglish: 'Seller-ku thirumbi pogaradhukku munnadi deliver panna, seekiram reply pannunga.',
  },
  // Real delivery days (idea 11): the two nearest days the courier can come.
  offer_days: {
    en: 'Reply 1 for {day1} or 2 for {day2}, or tell us another day.',
    hinglish: '{day1} ke liye 1 likhein, {day2} ke liye 2, ya koi aur din batayein.',
    hi: '{day1} के लिए 1 लिखें, {day2} के लिए 2, या कोई और दिन बताइए।',
    ta: '{day1} என்றால் 1, {day2} என்றால் 2 அனுப்புங்கள், அல்லது வேறு நாளைச் சொல்லுங்கள்.',
    tanglish: '{day1}-ku 1, {day2}-ku 2 anuppunga, illa vera naal sollunga.',
  },
  // Courier notes (idea 4).
  courier_note_line: {
    en: '\n📝 Note for the courier: {note}', hinglish: '\n📝 Courier ke liye note: {note}', hi: '\n📝 कूरियर के लिए नोट: {note}', ta: '\n📝 கூரியருக்கான குறிப்பு: {note}', tanglish: '\n📝 Courier-ku note: {note}',
  },
  note_saved: {
    en: 'Noted 📝 We\'ll pass this to the courier: "{note}"',
    hinglish: 'Note kar liya 📝 Courier ko bata denge: "{note}"',
    hi: 'नोट कर लिया 📝 हम कूरियर को बता देंगे: "{note}"',
    ta: 'குறித்துக்கொண்டோம் 📝 கூரியரிடம் சொல்கிறோம்: "{note}"',
    tanglish: 'Note pannitom 📝 Courier kitta solrom: "{note}"',
  },
  // Pay-now link (idea 5). Test payments only.
  payment_received: {
    en: 'Payment of ₹{amount} received ✅ (test payment). No cash needed: the courier will deliver on the next run.',
    hinglish: '₹{amount} ka payment mil gaya ✅ (test payment). Cash ki zarurat nahi: courier agle round mein deliver karega.',
    hi: '₹{amount} का भुगतान मिल गया ✅ (टेस्ट भुगतान)। नकद की ज़रूरत नहीं: कूरियर अगले राउंड में डिलीवर करेगा।',
    ta: '₹{amount} பணம் கிடைத்தது ✅ (சோதனை கட்டணம்). பணம் தேவையில்லை: அடுத்த சுற்றில் கூரியர் டெலிவரி செய்வார்.',
    tanglish: '₹{amount} payment kidaichadhu ✅ (test payment). Cash venam: adutha round-la courier deliver pannuvaanga.',
  },
  // Voice notes (idea 1).
  voice_failed: {
    en: "Sorry, I couldn't make out that voice note. Could you type your reply?",
    hinglish: 'Maaf kijiye, voice note samajh nahi aaya. Kya aap likh kar bata sakte hain?',
    hi: 'माफ़ कीजिए, वॉइस नोट समझ नहीं आया। क्या आप लिखकर बता सकते हैं?',
    ta: 'மன்னிக்கவும், அந்த குரல் செய்தி புரியவில்லை. தட்டச்சு செய்து அனுப்ப முடியுமா?',
    tanglish: 'Sorry, andha voice note puriyala. Type panni anuppa mudiyuma?',
  },
  // Location pin (idea 2).
  location_ok: {
    en: "Thanks, got your location 📍 It matches pincode {pincode}. We'll share the pin with the courier.",
    hinglish: 'Shukriya, location mil gayi 📍 Yeh pincode {pincode} se match karti hai. Hum pin courier ko bhej denge.',
    hi: 'धन्यवाद, लोकेशन मिल गई 📍 यह पिनकोड {pincode} से मेल खाती है। हम पिन कूरियर को भेज देंगे।',
    ta: 'நன்றி, உங்கள் இருப்பிடம் கிடைத்தது 📍 இது பின்கோடு {pincode} உடன் பொருந்துகிறது. பின்னை கூரியருக்கு அனுப்புகிறோம்.',
    tanglish: 'Nandri, location kidaichadhu 📍 Idhu pincode {pincode} oda match aagudhu. Pin-a courier-ku anuppurom.',
  },
  location_far: {
    en: 'Thanks for the location 📍 It looks about {km} km from pincode {pincode}. If the parcel should go to this new place, please send its full address with the pincode.',
    hinglish: 'Location ke liye shukriya 📍 Yeh pincode {pincode} se lagbhag {km} km door lagti hai. Agar parcel is nayi jagah bhejna hai, toh poora address pincode ke saath bhejein.',
    hi: 'लोकेशन के लिए धन्यवाद 📍 यह पिनकोड {pincode} से लगभग {km} किमी दूर लगती है। अगर पार्सल इस नई जगह भेजना है, तो पिनकोड के साथ पूरा पता भेजें।',
    ta: 'இருப்பிடத்திற்கு நன்றி 📍 இது பின்கோடு {pincode} இலிருந்து சுமார் {km} கி.மீ தொலைவில் உள்ளது. பார்சல் இந்த புதிய இடத்திற்குச் செல்ல வேண்டுமென்றால், பின்கோடுடன் முழு முகவரியை அனுப்புங்கள்.',
    tanglish: 'Location-ku nandri 📍 Idhu pincode {pincode}-la irundhu sumaar {km} km dhooram. Parcel indha pudhu idathukku poganum-na, pincode oda full address anuppunga.',
  },
  location_unknown: {
    en: "Thanks, got your location 📍 We'll share the pin with the courier.",
    hinglish: 'Shukriya, location mil gayi 📍 Hum pin courier ko bhej denge.',
    hi: 'धन्यवाद, लोकेशन मिल गई 📍 हम पिन कूरियर को भेज देंगे।',
    ta: 'நன்றி, உங்கள் இருப்பிடம் கிடைத்தது 📍 பின்னை கூரியருக்கு அனுப்புகிறோம்.',
    tanglish: 'Nandri, location kidaichadhu 📍 Pin-a courier-ku anuppurom.',
  },
  // Doorstep photo (idea 3).
  photo_received: {
    en: "Thanks for the photo 📷 We'll share it with the courier so they can find your place.",
    hinglish: 'Photo ke liye shukriya 📷 Hum ise courier ko bhej denge taaki woh aapki jagah dhoondh sake.',
    hi: 'फ़ोटो के लिए धन्यवाद 📷 हम इसे कूरियर को भेज देंगे ताकि वह आपकी जगह ढूँढ सके।',
    ta: 'புகைப்படத்திற்கு நன்றி 📷 உங்கள் இடத்தைக் கண்டுபிடிக்க கூரியருக்கு அனுப்புகிறோம்.',
    tanglish: 'Photo-ku nandri 📷 Ungal idatha kandupidikka courier-ku anuppurom.',
  },
  // End-of-chat feedback (idea 10).
  feedback_ask: {
    en: 'Was this chat helpful? Reply 👍 or 👎', hinglish: 'Kya yeh chat madadgar thi? 👍 ya 👎 bhejein', hi: 'क्या यह चैट मददगार रही? 👍 या 👎 भेजें', ta: 'இந்த உரையாடல் உதவியாக இருந்ததா? 👍 அல்லது 👎 அனுப்புங்கள்', tanglish: 'Indha chat help-a irundhudha? 👍 illa 👎 anuppunga',
  },
  feedback_thanks: {
    en: 'Thank you for the feedback 🙏', hinglish: 'Feedback ke liye shukriya 🙏', hi: 'आपकी राय के लिए धन्यवाद 🙏', ta: 'உங்கள் கருத்துக்கு நன்றி 🙏', tanglish: 'Feedback-ku nandri 🙏',
  },
  // Delivery-day reminder (idea 12).
  day_reminder_cod: {
    en: 'Good morning {name} ☀️ Your {brand} order (AWB {awb}) is coming today, {slot}. Please keep ₹{amount} ready.',
    hinglish: 'Good morning {name} ☀️ Aapka {brand} order (AWB {awb}) aaj {slot} aayega. Kripya ₹{amount} ready rakhein.',
    hi: 'सुप्रभात {name} जी ☀️ आपका {brand} ऑर्डर (AWB {awb}) आज {slot} आएगा। कृपया ₹{amount} तैयार रखें।',
    ta: 'காலை வணக்கம் {name} ☀️ உங்கள் {brand} ஆர்டர் (AWB {awb}) இன்று {slot} வரும். ₹{amount} தயாராக வைத்திருங்கள்.',
    tanglish: 'Good morning {name} ☀️ Ungal {brand} order (AWB {awb}) inniku {slot} varum. ₹{amount} ready-a vechirunga.',
  },
  day_reminder_prepaid: {
    en: 'Good morning {name} ☀️ Your {brand} order (AWB {awb}) is coming today, {slot}.',
    hinglish: 'Good morning {name} ☀️ Aapka {brand} order (AWB {awb}) aaj {slot} aayega.',
    hi: 'सुप्रभात {name} जी ☀️ आपका {brand} ऑर्डर (AWB {awb}) आज {slot} आएगा।',
    ta: 'காலை வணக்கம் {name} ☀️ உங்கள் {brand} ஆர்டர் (AWB {awb}) இன்று {slot} வரும்.',
    tanglish: 'Good morning {name} ☀️ Ungal {brand} order (AWB {awb}) inniku {slot} varum.',
  },
  // A new chat after the second delivery try also failed (idea 12).
  opening_retry: {
    en: "{greet} We tried again to deliver your {brand} order (AWB {awb}, ₹{amount}) but it didn't work out, sorry about that. When should we try once more? Reply with a day and time.",
    hinglish: '{greet} Humne aapka {brand} order (AWB {awb}, ₹{amount}) dobara deliver karne ki koshish ki, par nahi ho paya, maaf kijiye. Ek baar aur kab aayein? Din aur time batayein.',
    hi: '{greet} हमने आपका {brand} ऑर्डर (AWB {awb}, ₹{amount}) दोबारा पहुँचाने की कोशिश की, पर नहीं हो पाया, माफ़ कीजिए। हम एक बार और कब आएँ? दिन और समय बताइए।',
    ta: '{greet} உங்கள் {brand} ஆர்டரை (AWB {awb}, ₹{amount}) மீண்டும் டெலிவரி செய்ய முயன்றோம், ஆனால் முடியவில்லை, மன்னிக்கவும். இன்னொரு முறை எப்போது வரலாம்? நாள் மற்றும் நேரத்தைச் சொல்லுங்கள்.',
    tanglish: '{greet} Ungal {brand} order (AWB {awb}, ₹{amount}) thirumba deliver panna try panninom, aana mudiyala, sorry. Innoru murai eppo varalaam? Naal and neram sollunga.',
  },
});

export const SLOT_NAMES = {
  MORNING: { en: 'morning (9 AM–12 PM)', hinglish: 'subah (9–12 baje)', hi: 'सुबह (9–12 बजे)', ta: 'காலை (9–12 மணி)', tanglish: 'kaalai (9–12 mani)' },
  AFTERNOON: { en: 'afternoon (12–4 PM)', hinglish: 'dopahar (12–4 baje)', hi: 'दोपहर (12–4 बजे)', ta: 'மதியம் (12–4 மணி)', tanglish: 'madhiyam (12–4 mani)' },
  EVENING: { en: 'evening (4–8 PM)', hinglish: 'shaam (4–8 baje)', hi: 'शाम (4–8 बजे)', ta: 'மாலை (4–8 மணி)', tanglish: 'saayangalam (4–8 mani)' },
  ANY: { en: 'any time (9 AM–8 PM)', hinglish: 'kabhi bhi (9–8 baje)', hi: 'किसी भी समय (9–8 बजे)', ta: 'எந்த நேரமும் (9–8 மணி)', tanglish: 'endha neramum (9–8 mani)' },
};

// Bengali, Telugu, Marathi and Kannada wording lives in its own file (templates-indic.js).
for (const [key, byLang] of Object.entries(INDIC_TEMPLATES)) if (T[key]) Object.assign(T[key], byLang);
for (const [key, byLang] of Object.entries(INDIC_SLOT_NAMES)) if (SLOT_NAMES[key]) Object.assign(SLOT_NAMES[key], byLang);

export const MENU_ORDER = ['reschedule', 'address', 'prepaid', 'rto'];

/** All templates (used by scripts/translate-templates.js). */
export const TEMPLATES = T;

export function hasTemplate(key) {
  return Boolean(T[key]);
}

/** Renders template `key` in `lang` with `vars`. Unknown placeholders are left out. */
export function render(key, lang, vars = {}) {
  const entry = T[key];
  if (!entry) throw new Error(`unknown template ${key}`);
  const text = entry[lang] || entry.en;
  const v = { ...vars };
  if (v.date && /^\d{4}-\d{2}-\d{2}$/.test(v.date)) v.date = formatDate(v.date, lang);
  for (const k of ['minDate', 'maxDate']) if (v[k]) v[k] = formatDate(v[k], lang);
  if (v.slot) v.slot = SLOT_NAMES[v.slot]?.[lang] || SLOT_NAMES[v.slot]?.en || v.slot;
  v.landmarkLine = v.landmark ? fill(T.landmark_line[lang] || T.landmark_line.en, v) : '';
  return fill(text, v).replace(/\n{3,}/g, '\n\n').trim();
}

/** Numbered menu limited to the brand's allowed actions. */
export function renderMenu(lang, allowed = MENU_ORDER) {
  const lines = MENU_ORDER.filter((a) => allowed.includes(a)).map((a) => T[`menu_${a}`][lang] || T[`menu_${a}`].en);
  return `${lines.join('\n')}\n${T.menu_hint[lang] || T.menu_hint.en}`;
}

const fill = (text, vars) => text.replace(/\{(\w+)\}/g, (_, k) => (vars[k] === undefined || vars[k] === null ? '' : String(vars[k])));
