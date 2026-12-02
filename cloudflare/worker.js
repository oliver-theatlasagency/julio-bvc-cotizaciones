const SOURCE = 'https://www.bolsadecaracas.com/';
const FALLBACK = 'https://raw.githubusercontent.com/oliver-theatlasagency/julio-bvc-cotizaciones/main/cotizaciones.json';
const headers = {'Access-Control-Allow-Origin':'*','Cache-Control':'no-store','Content-Type':'application/json; charset=utf-8'};
const read = async url => {
  const response = await fetch(url, {headers:{'Cache-Control':'no-cache'}, cf:{cacheTtl:0, cacheEverything:false}});
  if (!response.ok) throw new Error('Fuente HTTP ' + response.status);
  return response.text();
};
async function sourceUrls() {
  const html = await read(SOURCE);
  const match = html.match(/https:\/\/www\.bolsadecaracas\.com\/ticker-create\/\?code=[a-z0-9]+/i);
  if (!match) throw new Error('No se encontró la cinta pública');
  const wrapper = await read(match[0]);
  const token = wrapper.match(/[?&]token=([a-z0-9]+)/i)?.[1];
  if (!token) throw new Error('No se encontró la referencia pública de la cinta');
  return {url:match[0] + '&token=' + token + '&domain=www.bolsadecaracas.com', html};
}
function parseTicker(text, html) {
  const fields = ['simbolo','volumen','precio','variacion'].map(name =>
    [...text.matchAll(new RegExp('data-' + name + '-style="[^"]*"[^>]*>\\s*([^<]+)', 'gi'))].map(m => m[1].trim()));
  const [symbols,volumes,prices,variations]=fields;
  if (symbols.length < 10 || fields.some(f => f.length !== symbols.length)) throw new Error('Cinta incompleta');
  const items=symbols.map((symbol,i)=>({symbol, price:prices[i], volume:volumes[i], variation:variations[i]}));
  if (!items.some(x=>x.symbol==='IBC') || items.some(x=> !/^[A-Z0-9.]+$/.test(x.symbol) || !/^[\d.,]+$/.test(x.price) || !/^[\d.,]+$/.test(x.volume) || !/^-?[\d.,]+%$/.test(x.variation))) throw new Error('Datos de cinta no válidos');
  const plain=html.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
  const status=plain.match(/SITUACIÓN DEL MERCADO:\s*(ABIERTO|CERRADO)\s*(\d{2}-\d{2}-\d{4})/i);
  if (!status) throw new Error('Estado del mercado no disponible');
  return {items,marketStatus:status[1].toUpperCase(),marketDate:status[2],capturedAt:new Date().toISOString(),source:SOURCE};
}
async function sample() {
  const {url,html}=await sourceUrls();
  return parseTicker(await read(url + '&_=' + Date.now()),html);
}
async function capture(env) {
  const end=Date.now()+300000;
  let last=null, valid=0;
  while(Date.now()<end) {
    try { last=await sample(); valid++; console.log(JSON.stringify({event:'sample_valid',count:last.items.length})); }
    catch(e) { console.log(JSON.stringify({event:'sample_failed',error:String(e)})); }
    const delay=Math.min(30000,end-Date.now());
    if(delay>0) await new Promise(resolve=>setTimeout(resolve,delay));
  }
  if (!last || valid<2 || Date.now()-Date.parse(last.capturedAt)>90000) throw new Error('No hubo muestras completas recientes; se conserva la copia anterior');
  await env.QUOTES.put('latest',JSON.stringify(last));
  console.log(JSON.stringify({event:'capture_saved',capturedAt:last.capturedAt,count:last.items.length,marketDate:last.marketDate,valid}));
}
export default {
  async scheduled(controller,env,ctx) {
    if (controller.cron !== '0 13 * * MON-FRI' && controller.cron !== '30 14 * * MON-FRI') {
      const scheduled = new Date(controller.scheduledTime);
      const cutoff = new Date(controller.scheduledTime);
      cutoff.setUTCHours(scheduled.getUTCHours() >= 14 && scheduled.getUTCMinutes() >= 30 ? 14 : 13,
        scheduled.getUTCHours() >= 14 && scheduled.getUTCMinutes() >= 30 ? 30 : 0, 0, 0);
      const previous = await env.QUOTES.get('latest', 'json');
      if (previous && Date.parse(previous.capturedAt) >= cutoff.getTime() && previous.items?.length >= 10) {
        console.log(JSON.stringify({event:'retry_not_needed',capturedAt:previous.capturedAt}));
        return;
      }
    }
    await capture(env);
  },
  async fetch(request,env) {
    if(request.method!=='GET') return new Response('Method not allowed',{status:405});
    if(new URL(request.url).pathname==='/diagnostico') {
      try { const data=await sample(); return new Response(JSON.stringify(data),{headers}); }
      catch(e) { return new Response(JSON.stringify({error:String(e)}),{status:502,headers}); }
    }
    const data=await env.QUOTES.get('latest');
    if(data) return new Response(data,{headers});
    const fallback=await fetch(FALLBACK);
    if(!fallback.ok) return new Response(JSON.stringify({error:'No disponible'}),{status:503,headers});
    return new Response(fallback.body,{headers});
  }
};

