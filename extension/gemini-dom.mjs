// Only the Usage surface is inspected. Missing/ambiguous percentages never
// become zero. The native page also performs its own session-authenticated RPCs.
export async function scrapeGeminiPage(context){
  let waiting='Waiting for native metric cards',network='Bridge not observed';
  const startedAt=Date.now();
  const fail=(code,detail)=>({ok:false,error:code,detail});
  try{
    function onAccountUsage(){
      const route=location.pathname.match(/^\/(?:u\/(\d+)\/)?usage\/?$/);
      const indices=[route?.[1],new URLSearchParams(location.search).get('authuser')].filter(v=>v!=null);
      return location.hostname==='gemini.google.com'&&route&&
        (indices.length?indices.every(v=>/^\d{1,3}$/.test(v)&&Number(v)===context.accountIndex):context.accountIndex===0);
    }
    if(!onAccountUsage())return fail('context','Wrong Usage page or Google account');
    async function identity(doc){
      let email='';
      for(const script of doc.scripts){
        const raw=script.textContent;if(!raw.includes('oPEP7c'))continue;
        const found=raw.match(/"oPEP7c"\s*:\s*("(?:[^"\\]|\\.)*")/);
        if(found){try{email=JSON.parse(found[1]).trim().toLowerCase();}catch{}break;}
      }
      if(!email.includes('@'))return null;
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('gemini/'+context.accountIndex+'/'+email));
      return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('').slice(0,24);
    }
    if(await identity(document)!==context.hint)return fail('context','Active account changed');
    function percent(card){
      const matches=[...card.textContent.matchAll(/(\d{1,3}(?:[.,]\d+)?)\s*[%٪]/g)].map(m=>Number(m[1].replace(',','.'))).filter(n=>n>=0&&n<=100);
      if(matches.length===1)return matches[0];
      const aria=card.querySelector('[aria-valuenow]');
      if(aria){
        const raw=aria.getAttribute('aria-valuenow'),max=Number(aria.getAttribute('aria-valuemax')||100),min=Number(aria.getAttribute('aria-valuemin')||0);
        const value=raw?.trim()?Number(raw):NaN;
        if(Number.isFinite(value)&&Number.isFinite(max)&&max>min&&value>=min&&value<=max)return (value-min)/(max-min)*100;
      }
      for(const node of card.querySelectorAll('.progress-indicator,[role="progressbar"] [style],[style*="width"]')){
        const raw=node.getAttribute('style')||'',match=raw.match(/(?:^|[;\s])(?:width|--[\w-]*width)\s*:\s*(\d+(?:\.\d+)?)\s*%/i);
        // CSS-only zero is commonly an animation's initial width. Require an
        // explicit numeric label/ARIA value for zero; both paths above keep it.
        if(match&&Number(match[1])>0&&Number(match[1])<=100)return Number(match[1]);
      }
      return null;
    }
    function extract(doc){
      let current=doc.querySelector('[data-testid="current-usage"],[data-test-id="gxu-currently"],[data-test-id*="currently"],.gxu-currently,.currently-container');
      let weekly=doc.querySelector('[data-testid="weekly-usage"],[data-test-id="gxu-weekly"],[data-test-id*="weekly"],.gxu-weekly,.weekly-container');
      const cards=[...doc.querySelectorAll('.usage-metrics-container .gxu-items-container > *,.usage-metric,.usage-card')];
      current||=cards.find(n=>/current usage|current session|5.hour|текущ|5\s*час/i.test(n.textContent));
      weekly||=cards.find(n=>/weekly|week limit|недел/i.test(n.textContent));
      const native=[...doc.querySelectorAll('.usage-metrics-container .gxu-items-container > *')];
      if(native.length===2){current||=native[0];weekly||=native[1];}
      // Explicit metric names avoid confusing upsell bars or unrelated gauges.
      if(!current||!weekly){waiting='Waiting for native metric cards';return null;}
      const windows=[];
      for(const [card,id,label,seconds] of [[current,'GXU_FIVE_HOURLY','5-hour limit',18000],[weekly,'GXU_WEEKLY','Weekly limit',604800]]){
        const used=percent(card);if(used===null){waiting='Waiting for explicit numeric percentages';return null;}
        const at=Date.parse(card.querySelector('time[datetime]')?.getAttribute('datetime'));
        const reset=card.querySelector('[data-testid*="reset"],.reset-time,.reset-text')||[...card.querySelectorAll('span,p')].find(n=>!n.children.length&&/resets?|сброс/i.test(n.textContent));
        windows.push({id,label,seconds,main:true,used,resetAt:Number.isFinite(at)?at:null,resetText:reset?.textContent?.trim().slice(0,120)||null});
      }
      const raw=doc.querySelector('.usage-metrics-container .tier-pill,.usage-metrics-container .tier-pill-luminous')?.textContent?.trim()||'';
      const plan=/^(?:Google\s+)?(?:AI\s+)?Pro$/i.test(raw)?'pro':/^(?:Google\s+)?(?:AI\s+)?Ultra$/i.test(raw)?'ultra':/^Free$/i.test(raw)?'free':null;
      return {windows,plan,observedAt:Date.now()};
    }
    let lastSample='',stableSince=0;
    while(Date.now()-startedAt<6000){
      if(!onAccountUsage()||await identity(document)!==context.hint)return fail('context','Usage page account changed');
      const bridge=globalThis.__usageMeterGeminiBridge,info=bridge?.status();
      network=info?`bridge ${info.active?'active':'expired'}, RPCs ${info.matched}, HTTP ${info.http??'none'}, ${info.result}`:'Bridge not observed';
      const captured=await bridge?.read(context.hint);
      if(captured&&captured.observedAt>=startedAt-60000)return {ok:true,data:captured};
      const data=extract(document);
      const sample=data?JSON.stringify(data.windows.map(w=>w.used)):'';
      if(data)waiting='Waiting for stable numeric percentages';
      if(sample!==lastSample){lastSample=sample;stableSince=Date.now();}
      else if(data&&Date.now()-stableSince>=1000)return {ok:true,data};
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    return fail('format',`Usage page: ${waiting}; ${network}`);
  }catch{return fail('network','Usage page inspection failed');}
}

export async function scrapeGemini(tabId,context){
  const tabs=await chrome.tabs.query({url:['https://gemini.google.com/usage*','https://gemini.google.com/u/*/usage*']});
  tabs.sort((a,b)=>Number(b.id===tabId)-Number(a.id===tabId));
  for(const tab of tabs){
    if(!Number.isInteger(tab.id)||Boolean(tab.incognito)!==Boolean(chrome.extension?.inIncognitoContext))continue;
    if(!tab.url)continue;
    const url=new URL(tab.url);
    if(!/^\/(?:u\/\d+\/)?usage\/?$/.test(url.pathname))continue;
    let data;
    try{
      const target={tabId:tab.id};
      const probe=await chrome.scripting.executeScript({target,func:globalThis.LimitsCore.readPageContext});
      const current=probe.find(v=>v.frameId===0)?.result;
      if(current?.hint!==context.hint||current?.accountIndex!==context.accountIndex)continue;
      // Existing documents can predate the update. Install the current bridge
      // without navigating or replacing the user's tab.
      await chrome.scripting.executeScript({target,world:'MAIN',files:['gemini-bridge.js']});
      const result=await chrome.scripting.executeScript({target,world:'MAIN',func:scrapeGeminiPage,args:[{hint:context.hint,accountIndex:context.accountIndex}]});
      data=result.find(v=>v.frameId===0)?.result;
    }catch{continue;}
    if(data?.ok)return data.data;
    if(!data||data.error==='context')continue;
    const error=new Error(data.error);error.detail=data.detail;throw error;
  }
  const error=new Error('format');error.detail='Open Gemini Usage limits in a tab for this account and refresh';throw error;
}
