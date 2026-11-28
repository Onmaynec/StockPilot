import React,{useEffect,useRef,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Search,Clock3,X,ArrowRight,Bell,Check,LoaderCircle,Command} from 'lucide-react';
import {api} from '../shared/api';
import {NAV,canOpen,creationActions,LABELS} from '../entities/navigation';
import {Btn,Pill} from '../shared/ui';
import {date} from '../shared/format';

const types={orders:'Заказ',receipts:'Приёмка',shipments:'Отгрузка',transfers:'Перемещение',inventory:'Инвентаризация',picks:'Задание отбора',products:'Товар'};
const translations={created_at:'Создан',posted_at:'Проведён',approved_at:'Утверждён',warehouse:'Склад',version:'Версия',source:'Откуда',target:'Куда',qty:'Количество',bin:'Ячейка',expected_qty:'Ожидается',actual_qty:'Фактически',expires_at:'Резерв до',unit:'Единица',barcode:'Основной штрихкод',category:'Категория',pick_policy:'Политика отбора',min_stock:'Мин. запас',max_stock:'Макс. запас'};

export function useDialogFocus(ref,onClose){
  const close=useRef(onClose);close.current=onClose;
  useEffect(()=>{
    const element=ref.current;if(!element)return;
    const old=document.activeElement;
    const candidates=()=>[...element.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex="0"]')].filter(x=>x.getClientRects().length>0);
    (element.querySelector('[data-autofocus]')||candidates()[0]||element).focus();
    const handle=e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close.current();return;}
      if(e.key==='Tab'){
        const items=candidates();if(!items.length){e.preventDefault();return;}
        const first=items[0],last=items.at(-1);
        if(e.shiftKey&&(document.activeElement===first||!element.contains(document.activeElement))){e.preventDefault();last.focus();}
        else if(!e.shiftKey&&(document.activeElement===last||!element.contains(document.activeElement))){e.preventDefault();first.focus();}
      }
    };
    element.addEventListener('keydown',handle);
    return()=>{element.removeEventListener('keydown',handle);if(old?.isConnected)old.focus()};
  },[ref]);
}

function Overlay({title,onClose,kind='dialog',children}){
  const ref=useRef(null);useDialogFocus(ref,onClose);
  return <div className={'workspace-overlay '+kind} onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}>
    <section ref={ref} tabIndex={-1} className="workspace-dialog" role="dialog" aria-modal="true" aria-label={title}>
      <header className="workspace-dialog-header"><div><span className="eyebrow">STOCKPILOT</span><h2>{title}</h2></div><button type="button" className="icon-btn" aria-label="Закрыть окно" onClick={onClose}><X size={20}/></button></header>
      {children}
    </section>
  </div>;
}

export function CommandPalette({user,recents,onClose,onNavigate,onCreate,onDocument}){
  const [text,setText]=useState(''),[term,setTerm]=useState(''),[active,setActive]=useState(0);
  const q=text.trim().slice(0,120);
  useEffect(()=>{setActive(0);const timer=setTimeout(()=>setTerm(q),230);return()=>clearTimeout(timer);},[q]);
  const query=useQuery({queryKey:['workspace-search',user.id,term],enabled:term.length>=2,
    queryFn:({signal})=>api('GET','/workspace/search?q='+encodeURIComponent(term),undefined,false,signal),
    retry:false,gcTime:0});
  const match=x=>!q||x.toLocaleLowerCase('ru').includes(q.toLocaleLowerCase('ru'));
  const commands=NAV.filter(n=>canOpen(user.role,n.id)&&match(n.label)).map(n=>({key:'nav:'+n.id,label:n.label,hint:'Раздел',Icon:n.icon,run:()=>onNavigate(n.id)}));
  const actions=creationActions(user.role).filter(x=>match(x.label)).map(x=>({key:'action:'+x.type,label:x.label,hint:'Действие',Icon:Command,run:()=>onCreate(x.type)}));
  const documents=(q.length>=2&&q===term?(query.data?.items||[]):!q?recents:[]).map(d=>({key:d.kind+':'+d.id,label:d.label?d.code+' · '+d.label:d.code,hint:types[d.kind]||'Документ',Icon:Clock3,run:()=>onDocument(d.kind,d.id)}));
  const options=[...commands,...actions,...documents];const selected=Math.min(active,Math.max(0,options.length-1));
  return <Overlay title="Глобальный поиск" onClose={onClose}>
    <div className="command-search"><Search size={20}/><input data-autofocus aria-label="Поиск по разделам и документам" placeholder="SKU, название товара, заказ, приёмка…" value={text} maxLength={120} onChange={e=>setText(e.target.value)}
      onKeyDown={e=>{if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();setActive(x=>Math.max(0,Math.min(options.length-1,x+(e.key==='ArrowDown'?1:-1))));}
        if(e.key==='Enter'&&options[selected]){e.preventDefault();options[selected].run();}}}/><kbd>Esc</kbd></div>
    <div className="command-results"><p className="helper">{q?'Результаты по вашему доступу':'Разделы, быстрые действия и недавние документы'}</p>
      {options.map(({key,label,hint,Icon,run},i)=><button key={key} type="button" className={'command-item '+(i===selected?'highlight':'')} onMouseEnter={()=>setActive(i)} onClick={run}><Icon size={17}/><span><strong>{label}</strong><small>{hint}</small></span><ArrowRight size={15}/></button>)}
      {query.isFetching&&q.length>=2&&<p className="helper">Поиск документов…</p>}
      {query.isError&&q===term&&<p role="alert" className="error-note">{query.error.message}</p>}
      {!options.length&&!query.isFetching&&<p className="helper">Ничего не найдено. Введите минимум два символа для поиска документов.</p>}
    </div>
    <footer className="workspace-dialog-footer"><span><kbd>↑</kbd> <kbd>↓</kbd> Выбор</span><span><kbd>Enter</kbd> Открыть</span></footer>
  </Overlay>;
}

export function DocumentDrawer({user,selection,onClose,onLoaded,onNavigate,onCancel,busy}){
  const {kind,id}=selection;
  const result=useQuery({queryKey:['workspace-document',user.id,kind,id],retry:false,gcTime:0,
    queryFn:async({signal})=>{
      const header=await api('GET','/workspace/documents/'+kind+'/'+id,undefined,false,signal);
      const path=kind==='orders'?'/orders/':kind==='receipts'?'/receipts/':kind==='inventory'?'/inventory/':null;
      const detail=path?await api('GET',path+id,undefined,false,signal):null;
      return {header,detail};
    }});
  const data=result.data;
  useEffect(()=>{if(data)onLoaded({kind,id,code:data.header.code});},[data,kind,id]);
  return <Overlay title={types[kind]||'Документ'} onClose={onClose} kind="drawer">
    <div className="drawer-body" data-testid="document-drawer">
      {result.isPending&&<p className="helper"><LoaderCircle size={16}/> Загрузка документа…</p>}
      {result.isError&&<p className="error-note" role="alert">{result.error.message}</p>}
      {data&&<><div className="document-heading"><span className="eyebrow">{data.header.code}</span><h2>{data.header.label}</h2><Pill status={data.header.status}/></div>
        <dl className="document-fields">{Object.entries(translations).filter(([k])=>data.header[k]!=null).map(([k,label])=><div key={k}><dt>{label}</dt><dd>{k.endsWith('_at')?date(data.header[k]):String(data.header[k])}</dd></div>)}</dl>
        {data.detail?.items&&<section><h3>Позиции ({data.detail.items.length})</h3>{data.detail.items.map(x=><div className="detail-row" key={x.id}><span>{x.sku} {x.warehouse||x.bin_code||''}</span><strong>{x.qty??x.actual_qty??x.planned_qty??x.snapshot_qty??'—'}</strong></div>)}</section>}
        {data.detail?.picks&&<section><h3>Задания ({data.detail.picks.length})</h3>{data.detail.picks.map(x=><div className="detail-row" key={x.id}><span>{x.sku} · {x.bin_code}</span><Pill status={x.status}/></div>)}</section>}
        {data.detail?.shipments&&<section><h3>Отгрузки ({data.detail.shipments.length})</h3>{data.detail.shipments.map(x=><div className="detail-row" key={x.id}><span>{x.id.slice(0,8)}</span><Pill status={x.status}/></div>)}</section>}
        <div className="quick-actions"><Btn onClick={()=>onNavigate(kind)}>Открыть раздел</Btn>
        {kind==='orders'&&['admin','manager'].includes(user.role)&&!['shipped','cancelled'].includes(data.header.status)&&<Btn disabled={busy} onClick={()=>onCancel(id)}>Отменить заказ</Btn>}</div></>}
    </div>
  </Overlay>;
}

export function NotificationCenter({dashboard,notices,onClose,onClear,onNavigate,user}){
  const alerts=[
    {key:'overdueReservations',label:'Просроченные резервы',screen:'orders'},
    {key:'pendingPicks',label:'Задания в работе',screen:'picks'}
  ].filter(x=>Number(dashboard[x.key])>0);
  return <Overlay title="Центр уведомлений" onClose={onClose} kind="drawer">
    <div className="drawer-body"><h3>Состояние операций</h3><p className="helper">Последние полученные показатели; это не push-уведомления.</p>
      {alerts.length?alerts.map(x=><div className="notification-item" key={x.key}><Bell size={18}/><div><strong>{x.label}</strong><p>{dashboard[x.key]} записей</p></div>{canOpen(user.role,x.screen)&&<Btn onClick={()=>onNavigate(x.screen)}>Открыть</Btn>}</div>):<p className="helper">Нет полученных активных напоминаний.</p>}
      <div className="notification-title"><h3>События этого сеанса</h3><Btn onClick={onClear} disabled={!notices.length}>Очистить</Btn></div>
      {notices.map(n=><div key={n.id} className="notification-item"><Check size={16}/><div><strong>{n.message}</strong><small>{date(n.at)}</small></div></div>)}
      {!notices.length&&<p className="helper">Здесь появятся ответы сервера после действий.</p>}
    </div>
  </Overlay>;
}
