import {useState} from 'react';

export type Theme = 'dark' | 'light';
export type Filters = {warehouseId:string; search:string; appliedSearch:string; page:number; pickFilter:'active'|'mine'|'all'|'completed'};
const defaults:Filters = {warehouseId:'',search:'',appliedSearch:'',page:1,pickFilter:'active'};
const prefix='stockpilot_workspace:';
function read<T>(storage:Storage,key:string,fallback:T):T {
  try {const raw=storage.getItem(key);return raw===null?fallback:JSON.parse(raw) as T;}catch{return fallback;}
}
function write<T>(storage:Storage,key:string,value:T) {try{storage.setItem(key,JSON.stringify(value));}catch{/* optional browser preferences */}}
export function useTheme(){
  const [theme,set]=useState<Theme>(()=>read<Theme>(localStorage,prefix+'theme','dark')==='light'?'light':'dark');
  function change(t:Theme){set(t);write(localStorage,prefix+'theme',t);}
  return [theme,change] as const;
}
export function useFilters(userId:string|undefined,screen:string,warehouses:{id:string}[]){
  const key=prefix+(userId||'anonymous')+':filters:'+screen;
  const [cache,setCache]=useState<Record<string,Filters>>({});
  const current={...defaults,...(cache[key]??read(sessionStorage,key,defaults))};
  if(!warehouses.some(w=>w.id===current.warehouseId)) current.warehouseId='';
  if(!Number.isInteger(current.page)||current.page<1)current.page=1;
  function set(patch:Partial<Filters>,target=screen){
    const targetKey=prefix+(userId||"anonymous")+":filters:"+target;
    setCache(old=>{
      const previous=targetKey===key?(old[targetKey]??current):{...defaults,...(old[targetKey]??read(sessionStorage,targetKey,defaults))};
      const next={...previous,...patch};
      write(sessionStorage,targetKey,next);
      return {...old,[targetKey]:next};
    });
  }
  return [current,set,()=>setCache({})] as const;
}
export function useWorkspaceList<T>(userId:string|undefined,name:string){
  const key=prefix+(userId||'anonymous')+':'+name;
  const [cache,setCache]=useState<Record<string,T[]>>({});
  const initial=read<unknown>(sessionStorage,key,[]);
  const items=cache[key]??(Array.isArray(initial)?initial as T[]:[]);
  function update(fn:(old:T[])=>T[]){
    setCache(old=>{const data=fn(old[key]??items);write(sessionStorage,key,data);return {...old,[key]:data};});
  }
  return [items,update,()=>setCache({})] as const;
}
export function clearSessionWorkspace(){
  try{for(let i=sessionStorage.length-1;i>=0;i--){const k=sessionStorage.key(i);if(k?.startsWith(prefix))sessionStorage.removeItem(k);}}catch{}
}
export type TablePreferences={hidden:number[];density:'compact'|'comfortable';sort:string;direction:'asc'|'desc'};
export const tableDefaults:TablePreferences={hidden:[],density:'comfortable',sort:'',direction:'asc'};
export function useTablePreferences(userId:string,screen:string){
  const key=prefix+userId+':table:'+screen;
  const [cache,setCache]=useState<Record<string,TablePreferences>>({});
  const current={...tableDefaults,...(cache[key]??read(localStorage,key,tableDefaults))};
  if(!Array.isArray(current.hidden))current.hidden=[];
  function set(patch:Partial<TablePreferences>){
    setCache(old=>{const value={...current,...(old[key]??{}),...patch};write(localStorage,key,value);return {...old,[key]:value};});
  }
  return [current,set] as const;
}
