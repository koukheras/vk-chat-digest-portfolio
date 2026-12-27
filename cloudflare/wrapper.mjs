import { manualRoute, dispatchCallback } from './manual.mjs';
export function wrapOriginal(original) {
  return {
    ...original,
    async fetch(request,env,ctx) {
      const manual=await manualRoute(request,env);
      if(manual) return manual;
      const copy=request.method==='POST'?request.clone():null;
      const response=await original.fetch(request,env,ctx);
      if(copy&&response.status===200&&(await response.clone().text())==='ok') {
        let data;try{data=await copy.json();}catch{return response;}
        try {await dispatchCallback(data,env,ctx);} catch {return new Response('Storage unavailable',{status:500});}
      }
      return response;
    }
  };
}
