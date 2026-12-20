// Interfaces used by the Firefox extension and the optional userscript wrapper.
interface ConsentRule {
  name: string
  detect: string[]
  root?: string|string[]
  reject?: string[]
  settings?: string[]
  save?: string[]
  quick?: boolean
}
interface ConsentModules {
  RULES: ConsentRule[]
  text: Record<string, (label:string, saving?:boolean) => any>
  dom: Record<string, any>
  engine: { start(options:object):void, stop():void, _state: {debug:boolean, busy:boolean} } & Record<string, unknown>
  tcf: { watch:(win:Window, restored?:boolean)=>any, outcome:(data:unknown)=>unknown }
}
declare var DE: ConsentModules
interface PageTab { id:number, url:string, incognito:boolean }
interface ExtensionEvent { addListener(fn:(...args:any[])=>unknown, filter?:object):void }
interface StoreArea {
  get(keys?: string|object):Promise<Record<string, any>>
  set(items: object):Promise<void>
  remove(keys: string|string[]):Promise<void>
}
declare const browser: {
  runtime: { onMessage: ExtensionEvent, getURL(file:string):string, sendMessage(m:object):Promise<any> }
  storage: { local:StoreArea, session:StoreArea, onChanged:ExtensionEvent }
  action: {
    setBadgeText(o:{tabId:number,text:string}):Promise<void>
    setBadgeBackgroundColor(o:{tabId:number,color:string}):Promise<void>
    setBadgeTextColor(o:{tabId:number,color:string}):Promise<void>
  }
  tabs: {
    get(id:number):Promise<PageTab>
    query(o:object):Promise<PageTab[]>
    sendMessage(id:number,msg:object):Promise<unknown>
    onRemoved:ExtensionEvent
    onUpdated:ExtensionEvent
  }
  declarativeNetRequest: { updateDynamicRules(o:{addRules:object[],removeRuleIds:number[]}):Promise<void> }
}
declare const chrome: typeof browser
declare function GM_getValue<T>(key:string, fallback:T):T
declare function GM_setValue(key:string, value:unknown):void
declare function GM_registerMenuCommand(name:string, action:()=>void):void
