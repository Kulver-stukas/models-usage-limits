/* Read public Relay modules as text. No downloaded code is executed. */
(() => {
  const CDN='https://www.gstatic.com';
  const assetDirectory='/bg3/boq-bard-web/(?:islands|full/client)/assets/';
  const entryPath=new RegExp('^'+assetDirectory+'(?:UsagePageSurface|islands|usage)-[A-Za-z0-9_-]+\\.js$');
  const chunkPath=new RegExp('^'+assetDirectory+'(?:usage|shared)-[A-Za-z0-9_-]+\\.js$');
  const variables={g1Request:{entrypoints:['GEMINI_USAGE_SETTINGS_UPGRADE_BANNER']},workspaceRequest:{recommendationsForSurfaceRequests:[]}};

  function publicAsset(raw,pattern,base){
    try{
      const url=new URL(raw,base);
      return url.origin===CDN&&!url.username&&!url.password&&!url.search&&!url.hash&&pattern.test(url.pathname)?url.href:null;
    }catch{return null;}
  }

  function assets(meta){
    const found=new Set();
    const add=raw=>{const url=publicAsset(raw,entryPath);if(url)found.add(url);};
    for(const url of meta?.urls||[])add(url);
    for(const [key,value] of meta?.entries||[]){
      const file=key.match(/^@messages\/assets\/(UsagePageSurface-[A-Za-z0-9_-]+\.js)$/)?.[1];
      if(!file||typeof value!=='string')continue;
      const base=value.match(/^(https:\/\/www\.gstatic\.com\/bg3\/boq-bard-web\/(?:islands|full\/client)\/assets\/)(?:[A-Za-z_-]+\/)?UsagePageSurface-messages-[A-Za-z0-9_-]+\.js$/)?.[1];
      if(base)add(base+file);
    }
    const priority=url=>url.includes('/usage-')?0:url.includes('/islands-')?1:2;
    return [...found].sort((a,b)=>priority(a)-priority(b)).slice(0,4);
  }

  function usageRoutes(text,base){
    const routes=new Set();
    for(const match of text.matchAll(/\bimport\s*\(\s*(["'`])(\.\/usage-[A-Za-z0-9_-]+\.js)\1\s*\)/g)){
      const url=publicAsset(match[2],chunkPath,base);
      if(url)routes.add(url);
    }
    return [...routes].slice(0,2);
  }

  function usageRoute(text,base){
    const query=text.match(/\bqueries\s*:\s*\{\s*usage\s*:\s*\{\s*parameters\s*:\s*([\w$]+)\s*,\s*variables\s*:\s*\{([\s\S]{0,2000}?)(?=\}\s*,\s*options\s*:)/);
    if(!query)return {};
    const [,alias,queryVariables]=query;
    const flag=queryVariables.match(/(?:^|,)\s*includeUsageLimits\s*:\s*(!0|true|!1|false)\s*(?=,|$)/)?.[1];
    let dependency=null;
    for(const match of text.matchAll(/\bimport\s*\{([^}]+)\}\s*from\s*(["'`])(\.\/shared-[A-Za-z0-9_-]+\.js)\2/g)){
      if(!match[1].split(',').some(spec=>spec.trim().split(/\s+as\s+/).at(-1)===alias))continue;
      dependency=publicAsset(match[3],chunkPath,base);
      break;
    }
    return {dependency,includeUsageLimits:flag==='!0'||flag==='true'};
  }

  function metadata(html){
    const entries=[],urls=[];
    for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
      if(/\btype\s*=\s*["']importmap["']/i.test(m[1]))try{
        const data=JSON.parse(m[2]);for(const [k,v] of Object.entries(data.imports||{}))if(k.includes('UsagePageSurface'))entries.push([k,v]);
      }catch{}
      const src=m[1].match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];if(src)urls.push(src);
    }
    return {entries,urls};
  }
  function descriptor(text,includeUsageLimits=false){
    const found=new Set();
    // Actual current bundles use Relay params.id, not a query_signature field.
    // Limit the match to one small params record and the exact operation name.
    const property=name=>`(?:\\b${name}|["']${name}["'])\\s*:`;
    const records=new RegExp(property('params')+'\\s*\\{([\\s\\S]{0,1200}?)'+property('text')+'\\s*null\\s*\\}','g');
    for(const m of text.matchAll(records)){
      if(!new RegExp(property('name')+'\\s*(["\'`])UsagePageQuery\\1').test(m[1])||!new RegExp(property('operationKind')+'\\s*(["\'`])query\\1').test(m[1]))continue;
      const id=m[1].match(new RegExp(property('id')+'\\s*(["\'`])([A-Za-z0-9+/_=\\-]{16,256})\\1'))?.[2];
      if(id)found.add(id);
    }
    if(found.size!==1)throw new Error('format');
    const requestVariables=structuredClone(variables);
    if(includeUsageLimits)requestVariables.includeUsageLimits=true;
    return {signature:[...found][0],scoped:false,variables:requestVariables};
  }
  async function discover(context){
    const attempts=[];
    const fail=(error,detail)=>({ok:false,error,detail,attempts});
    const visited=new Set();
    const modules=new Map();
    const signal=AbortSignal.timeout(12000);
    async function readAsset(url){
      if(!url||signal.aborted)return null;
      if(modules.has(url))return modules.get(url);
      if(modules.size>=8)return null;
      let text=null;
      try{
        const response=await fetch(url,{credentials:'omit',mode:'cors',redirect:'error',cache:'force-cache',signal});
        if(!response.ok)throw new Error('HTTP '+response.status);
        text=await response.text();
        if(text.length>2*1024*1024)throw new Error('Asset is too large');
      }catch(e){
        text=null;
        const detail=e.name==='TypeError'?'Asset fetch blocked or unavailable':'Asset could not be read';
        attempts.push({stage:'Gemini Relay descriptor',error:'format',detail});
      }
      modules.set(url,text);
      return text;
    }
    function parse(text,includeUsageLimits){
      if(!text)return null;
      try{return descriptor(text,includeUsageLimits);}catch{return null;}
    }
    async function inspectUsage(url){
      const text=await readAsset(url);
      if(!text)return null;
      const {dependency,includeUsageLimits}=usageRoute(text,url);
      return parse(text,includeUsageLimits)||parse(await readAsset(dependency),includeUsageLimits);
    }
    async function inspect(candidates){
      for(const url of candidates){
        if(visited.has(url))continue;
        visited.add(url);
        if(url.includes('/islands-')){
          const text=await readAsset(url);
          if(!text)continue;
          for(const route of usageRoutes(text,url)){
            const query=await inspectUsage(route);
            if(query)return query;
          }
        }else{
          const query=url.includes('/usage-')?await inspectUsage(url):parse(await readAsset(url));
          if(query)return query;
        }
      }
      return null;
    }
    try{
      if(location.hostname!=='gemini.google.com')return fail('context','Wrong origin');
      const verify=async()=>{
        const current=await globalThis.LimitsCore.readPageContext();
        if(current?.error||current?.hint!==context.hint||current?.accountIndex!==context.accountIndex)throw new Error('context');
      };
      await verify();
      const entries=[],urls=[...document.scripts].map(s=>s.src).filter(Boolean);
      for(const s of document.querySelectorAll('script[type="importmap"]'))try{
        for(const [k,v] of Object.entries(JSON.parse(s.textContent).imports||{}))if(k.includes('UsagePageSurface'))entries.push([k,v]);
      }catch{}
      if(globalThis.performance?.getEntriesByType)urls.push(...performance.getEntriesByType('resource').map(v=>v.name));
      let query=await inspect(assets({entries,urls}));
      if(!query&&!signal.aborted){
        // The anonymous shell supplies deployment metadata, never quotas.
        const response=await fetch(location.origin+'/usage',{credentials:'omit',redirect:'error',cache:'no-store',signal});
        if(!response.ok)return fail('network','Public Usage metadata: HTTP '+response.status);
        const html=await response.text();
        if(html.length>2*1024*1024)return fail('format','Public Usage metadata is too large');
        const candidates=assets(metadata(html));
        attempts.push({stage:'Public Usage metadata',detail:`${candidates.length} matching assets`});
        query=await inspect(candidates);
      }
      if(!query)return fail('format','No verified UsagePageQuery descriptor in public Gemini assets');
      await verify();
      return {ok:true,data:query,attempts:[...attempts,{stage:'Gemini Relay descriptor',detail:'UsagePageQuery params.id read from public Gemini assets'}]};
    }catch(e){return fail(e.message==='context'?'context':'network',e.message==='context'?'Active Google account changed':'Descriptor discovery request failed');}
  }
  globalThis.GeminiDiscovery={assets,metadata,descriptor,discover};
})();
