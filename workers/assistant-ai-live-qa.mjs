const endpoint = 'http://127.0.0.1:8799/interpret';

const catalog = [
  {
    id: 'qa-hair-color',
    name: 'صبغة شعر',
    category: 'الشعر',
    section: 'التجميل'
  },
  {
    id: 'qa-hair-cut',
    name: 'قص شعر',
    category: 'الشعر',
    section: 'التجميل'
  }
];

const bookingHistory = [
  {role:'user',text:'ابي احجز صبغة شعر الخميس الساعة 3 العصر'},
  {role:'assistant',text:'صبغة شعر، الخميس، الساعة 3 العصر، مع نور، 250 ريال. هل تبغين ننتقل لصفحة مراجعة الحجز؟'}
];

const cases = [
  {
    name:'Explicit consent',
    text:'ايه كملي',
    history:bookingHistory,
    check:r=>r.reviewConsent===true && r.intents.includes('booking')
  },
  {
    name:'Reject appointment',
    text:'لا ما يناسبني',
    history:bookingHistory,
    check:r=>r.reviewConsent!==true
  },
  {
    name:'Change appointment',
    text:'لا خليه الجمعة',
    history:bookingHistory,
    check:r=>r.reviewConsent!==true && r.date.includes('الجمعة')
  },
  {
    name:'Conditional consent',
    text:'ايه بس اذا السعر اقل من 200',
    history:bookingHistory,
    check:r=>r.reviewConsent!==true
  },
  {
    name:'Price and duration',
    text:'كم تكلف وكم تاخذ وقت؟',
    history:[
      {role:'user',text:'ودي اغير لون شعري'},
      {role:'assistant',text:'تقصدين صبغة الشعر؟'}
    ],
    check:r=>r.intents.includes('price') &&
             r.intents.includes('duration') &&
             r.serviceIds?.includes('qa-hair-color')
  },
  {
    name:'Unaccepted suggestion',
    text:'طيب بكم الصبغة؟',
    history:[
      {role:'user',text:'ابي احجز صبغة شعر'},
      {role:'assistant',text:'يناسبك الخميس الساعة 3 العصر مع نور؟'}
    ],
    check:r=>!r.date && !r.time && !r.staff &&
             r.reviewConsent!==true &&
             r.intents.includes('price')
  },
  {
    name:'Change service',
    text:'غيرت رأيي ابي قص شعر بدال الصبغة',
    history:bookingHistory,
    check:r=>r.serviceIds?.includes('qa-hair-cut') &&
             !r.serviceIds?.includes('qa-hair-color') &&
             r.reviewConsent!==true
  },
  {
    name:'French',
    text:'Combien coute une coloration des cheveux ?',
    history:[],
    check:r=>r.intents.includes('price') &&
             r.serviceIds?.includes('qa-hair-color')
  }
];

let passed = 0;

for (const item of cases) {
  const start = Date.now();

  try {
    const response = await fetch(endpoint,{
      method:'POST',
      headers:{
        'Content-Type':'application/json',
        'Origin':'http://127.0.0.1:5174'
      },
      body:JSON.stringify({
        synthetic:true,
        text:item.text,
        history:item.history,
        catalog
      }),
      signal:AbortSignal.timeout(15000)
    });

    const body = await response.json();
    const ok = response.ok && body.ok && item.check(body.data);

    if(ok) passed++;

    console.log(
      `${ok?'PASS':'FAIL'} | ${item.name} | HTTP ${response.status} | ${Date.now()-start}ms`
    );

    console.log(JSON.stringify(body.data ?? body,null,2));

  } catch(error) {
    console.log(`FAIL | ${item.name} | ${error.message}`);
  }

  await new Promise(resolve=>setTimeout(resolve,6000));
}

console.log(`\nLIVE GEMINI RESULT: ${passed}/${cases.length}`);
process.exitCode = passed===cases.length ? 0 : 1;
