import React, {useEffect,useRef,useState} from 'react';
import {useLocation,useNavigate} from 'react-router-dom';
import {useQueryClient} from '@tanstack/react-query';
import {NAV,ROLE_LABELS,ROLE_WORKSPACES,canOpen,creationActions} from '../entities/navigation';
import {api} from '../shared/api';
import {short,date,quantity} from '../shared/format';
import {Btn,Pill,Empty,Stat,SectionHeader} from '../shared/ui';
import {PickCard} from '../features/PickCard';
import {Login} from '../pages/Login';
import {useFilters,useWorkspaceList,useTheme,clearSessionWorkspace} from '../shared/preferences';
import {CommandPalette,DocumentDrawer,NotificationCenter} from '../features/WorkspaceTools';
import {Dashboard} from '../pages/Dashboard';
import {RecordTable} from '../pages/RecordTable';
import { OrderComposer, ReturnComposer, SecurityComposer } from '../workflows';
import { AdminConsole } from '../AdminConsole';
import { MasterData } from '../MasterData';
import {
  Activity, ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Barcode, Boxes, Check,
  ChevronDown, ChevronRight, ClipboardCheck, ClipboardList, FileSpreadsheet,
  LayoutDashboard, LogOut, Menu, Package, Plus, RefreshCw, ScanLine, Database as DatabaseIcon,
  Search, ShieldCheck, Truck, Warehouse, X, Bell, Moon, Sun, Clock3
} from 'lucide-react';

export default function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem('stockpilot_token'));
  const [user, setUser] = useState(null);
  const location=useLocation(), navigate=useNavigate(), queryClient=useQueryClient();
  const candidate=location.pathname.replace(/^\//,'')||'dashboard';
  const screen=canOpen(user?.role,candidate)?candidate:'dashboard';
  const [theme,setTheme]=useTheme();
  useEffect(()=>{document.documentElement.dataset.theme=theme;document.querySelector('meta[name=theme-color]')?.setAttribute('content',theme==='dark'?'#000000':'#f5f5f5');},[theme]);
  const [palette,setPalette]=useState(false),[drawer,setDrawer]=useState(null),[notifications,setNotifications]=useState(false);
  const [recents,setRecents,resetRecents]=useWorkspaceList(user?.id,'recents');
  const [notices,setNotices,resetNotices]=useWorkspaceList(user?.id,'notifications');
  const loadSeq=useRef(0),noticeTimer=useRef(null),latestReload=useRef(null);
  const [navOpen, setNavOpen] = useState(false);
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [dashboard, setDashboard] = useState({});
  const [warehouses, setWarehouses] = useState([]);
  const [filters,setFilters,resetFilters]=useFilters(user?.id,screen,warehouses);
  const {warehouseId,search,appliedSearch,page,pickFilter}=filters;
  const setWarehouseId=value=>setFilters({warehouseId:value,page:1});
  const setSearch=value=>setFilters({search:value});
  const setAppliedSearch=value=>setFilters({appliedSearch:value,page:1});
  const setPage=value=>setFilters({page:value});
  const setPickFilter=value=>setFilters({pickFilter:value,page:1});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState({});
  const [productOptions, setProductOptions] = useState([]);
  const [binOptions, setBinOptions] = useState([]);
  const [lotOptions, setLotOptions] = useState([]);
  const [zoneOptions, setZoneOptions] = useState([]);
  const [detail, setDetail] = useState(null);
  const [pickAssignees, setPickAssignees] = useState([]);
  const [adminRefresh, setAdminRefresh] = useState(0);

  const current = NAV.find(item => item.id === screen) || NAV[0];
  const isAdmin = user?.role === 'admin';
  const canWrite = !['director'].includes(user?.role);
  const canManage = ['admin', 'manager'].includes(user?.role);
  const canCount = ['admin', 'supervisor'].includes(user?.role);
  const canOperate = ['admin', 'picker', 'supervisor'].includes(user?.role);

  function alertMessage(message) {
    clearTimeout(noticeTimer.current);
    setNotice(message);
    if(user)setNotices(old=>[{id:Date.now()+'-'+Math.random(),message:String(message).slice(0,600),at:new Date().toISOString()},...old].slice(0,30));
    noticeTimer.current=setTimeout(() => setNotice(''), 6000);
  }
  async function login(email, password) {
    setBusy(true);
    try {
      const response = await api('POST', '/auth/login', { email, password });
      sessionStorage.setItem('stockpilot_token', response.accessToken);
      setToken(response.accessToken);
      setNotice('');
    } catch (e) { alertMessage(e.message); }
    finally { setBusy(false); }
  }
  function logout() {
    sessionStorage.removeItem('stockpilot_token');
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith('stockpilot_pick_')) sessionStorage.removeItem(key);
    }
    loadSeq.current++;queryClient.cancelQueries();queryClient.clear();
    clearSessionWorkspace();resetFilters();resetRecents();resetNotices();
    clearTimeout(noticeTimer.current);setNotice('');
    setToken(null);setUser(null);setModal(null);setPalette(false);setDrawer(null);setNotifications(false);setNavOpen(false);
    navigate('/dashboard',{replace:true});
    setRows([]);setPickAssignees([]);setWarehouses([]);setDashboard({});setDetail(null);setForm({});
  }
  useEffect(() => {
    // Clean up unsafely persistent drafts created by older releases.
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key?.startsWith('stockpilot_pick_')) localStorage.removeItem(key);
      }
    } catch { /* storage may be restricted */ }
  }, []);
  useEffect(() => {
    if (!token) return;
    let cancelled=false;
    Promise.all([api('GET', '/auth/me'), api('GET', '/warehouses')])
      .then(([me, wh]) => { if(!cancelled){setWarehouses(wh);setUser(me);} })
      .catch(e => { if(!cancelled){logout();alertMessage(e.message);} });
    return ()=>{cancelled=true;};
  }, [token]);

  useEffect(() => {
    if (screen !== 'picks' || !user || !['admin', 'supervisor'].includes(user.role)) {
      setPickAssignees([]);
      return;
    }
    let cancelled = false;
    const path = '/picks/assignees' + (warehouseId
      ? '?warehouseId=' + encodeURIComponent(warehouseId) : '');
    api('GET', path).then(result => {
      if (!cancelled) setPickAssignees(result);
    }).catch(err => { if (!cancelled) alertMessage(err.message); });
    return () => { cancelled = true; };
  }, [screen, user?.id, user?.role, warehouseId]);

  const query = new URLSearchParams();
  if (warehouseId) query.set('warehouseId', warehouseId);
  if (appliedSearch) query.set(screen === 'stocks' ? 'sku' : 'q', appliedSearch);
  query.set('page', page);
  const queryStr = query.toString();

  async function reload() {
    if (!user) return;
    const seq=++loadSeq.current;
    const get=path=>queryClient.fetchQuery({queryKey:['workspace-read',user.id,path],queryFn:({signal})=>api('GET',path,undefined,false,signal),staleTime:0,gcTime:0,retry:false});
    setLoading(true);
    try {
      if (screen === 'dashboard') {
        const data = await get('/workspace/overview');
        if(seq!==loadSeq.current)return;
        setDashboard(data); setRows([]);
      } else if (screen === 'import') { setRows([]); }
      else {
        const paths = {
          stocks: '/stocks?' + queryStr,
          anomalies: '/stocks/anomalies' + (warehouseId
            ? '?warehouseId=' + encodeURIComponent(warehouseId) : ''),
          products: '/products?q=' + encodeURIComponent(appliedSearch) + '&page=' + page,
          receipts: '/receipts', orders: '/orders', picks: '/picks' + (warehouseId || pickFilter === 'mine'
            ? '?' + new URLSearchParams({
                ...(warehouseId ? { warehouseId } : {}),
                ...(pickFilter === 'mine' ? { assignedToMe: 'true' } : {})
              }).toString() : ''),
          shipments: '/shipments', transfers: '/transfers',
          inventory: '/inventory', audit: '/audit?after=0&limit=100'
        };
        if (paths[screen]) {
          const data = await get(paths[screen]);
          if(seq!==loadSeq.current)return;
          setRows(Array.isArray(data) ? data : data.items || []);
          setTotal(data.total || 0);
        }
      }
    } catch (e) { if(seq===loadSeq.current&&e.name!=='AbortError')alertMessage(e.message); }
    finally { if(seq===loadSeq.current)setLoading(false); }
  }
  latestReload.current=reload;
  useEffect(() => { setRows([]);setTotal(0);reload();return()=>{loadSeq.current++;}; }, [screen, user?.id, warehouseId, appliedSearch, page, pickFilter]);
  useEffect(()=>{if(user&&candidate!==screen)navigate('/dashboard',{replace:true});},[user?.id,candidate,screen]);

  async function action(method, path, body, idem = false, success = 'Операция выполнена') {
    setBusy(true);
    try {
      const result = await api(method, path, body, idem);
      if(sessionStorage.getItem('stockpilot_token')!==token)return null;
      alertMessage(success);
      await latestReload.current();
      return result;
    } catch (e) { if(sessionStorage.getItem('stockpilot_token')===token)alertMessage(e.message); return null; }
    finally { setBusy(false); }
  }
  async function openForm(type, item = null) {
    setForm({}); setDetail(null); setModal({ type, item });
    try {
      if (['receipt', 'transfer', 'block'].includes(type)) {
        const products = await api('GET', '/products?limit=100');
        setProductOptions(products.items || []);
      }
      if (['receipt', 'transfer', 'block'].includes(type) && warehouses[0]) {
        const wh = warehouseId || warehouses[0].id;
        const bins = await api('GET', '/bins?warehouseId=' + wh);
        setBinOptions(bins || []);
      }
      if (type === 'count' && warehouses[0]) {
        const wh = warehouseId || warehouses[0].id;
        setZoneOptions(await api('GET', '/zones?warehouseId=' + wh));
      }
      if (type === 'receipt-confirm') {
        const receipt = await api('GET', '/receipts/' + item.id);
        setDetail(receipt);
        setForm({ items: receipt.items.map(line => ({
          lineId: line.id, actualQty: line.planned_qty, reason: ''
        })) });
      }
      if (type === 'inventory-variance') {
        setDetail(await api('GET', '/inventory/' + item.id + '/variance'));
      }
      if (type === 'inventory-count') {
        const count = await api('GET', '/inventory/' + item.id);
        setDetail(count);
        setForm({ items: count.items.map(line => ({
          productId: line.product_id, binId: line.bin_id, lotId: line.lot_id,
          actualQty: line.actual_qty ?? line.snapshot_qty
        })) });
      }
    } catch (e) { alertMessage(e.message); }
  }
  useEffect(() => {
    if (!form.productId) { setLotOptions([]); return; }
    api('GET', '/lots?productId=' + form.productId).then(setLotOptions).catch(() => {});
  }, [form.productId]);
  useEffect(() => {
    const wh = form.warehouseId;
    if (!wh) return;
    api('GET', '/bins?warehouseId=' + wh).then(setBinOptions).catch(() => {});
    api('GET', '/zones?warehouseId=' + wh).then(setZoneOptions).catch(() => {});
  }, [form.warehouseId]);

  const set = (key, value) => setForm(prev => ({ ...prev, [key]: value }));
  const selectField = (label, key, options, placeholder = 'Выберите значение') =>
    <label className="field"><span>{label}</span><select required value={form[key] || ''}
      onChange={e => set(key, e.target.value)}>
      <option value="">{placeholder}</option>
      {options.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
    </select></label>;
  const whField = () => selectField('Склад', 'warehouseId',
    warehouses.map(w => ({ value: w.id, label: w.code + ' — ' + w.name })));
  const productField = () => selectField('Товар', 'productId',
    productOptions.map(p => ({ value: p.id, label: p.sku + ' · ' + p.name })));
  const binField = (key = 'binId', label = 'Ячейка') => selectField(label, key,
    binOptions.map(b => ({ value: b.id, label: b.zone_code + ' / ' + b.code })));
  const lotField = () => selectField('Партия', 'lotId',
    lotOptions.map(l => ({ value: l.id, label: l.code + (l.expires_at ? ' · ' + l.expires_at : '') })));
  const inputField = (label, key, type = 'text', required = true, placeholder = '') =>
    <label className="field"><span>{label}</span><input type={type} required={required}
      min={type === 'number' ? '0' : undefined} value={form[key] ?? ''}
      placeholder={placeholder} onChange={e => set(key, e.target.value)} /></label>;
  const num = key => Number(form[key]);

  async function submitModal(e) {
    e.preventDefault();
    const type = modal?.type, item = modal?.item;
    let result = null;
    if (type === 'product') result = await action('POST', '/products', {
      sku: form.sku, name: form.name, barcode: form.barcode || null,
      category: form.category || 'Общее', pickPolicy: form.pickPolicy || 'FIFO'
    });
    if (type === 'receipt') result = await action('POST', '/receipts', { items: [{
      productId: form.productId, binId: form.binId, lotId: form.lotId, plannedQty: num('qty')
    }] });
    if (type === 'transfer') result = await action('POST', '/transfers', {
      productId: form.productId, lotId: form.lotId, fromBinId: form.binId,
      toBinId: form.toBinId, qty: num('qty')
    });
    if (type === 'count') result = await action('POST', '/inventory',
      { zoneId: form.zoneId });
    if (type === 'receipt-confirm') result = await action('POST',
      '/receipts/' + item.id + '/confirm', { items: form.items }, true);
    if (type === 'inventory-count') result = await action('POST',
      '/inventory/' + item.id + '/count', { items: form.items });
    if (result) setModal(null);
  }

  async function downloadCsv() {
    const suffix = screen === 'stocks'
      ? '/export/stocks.csv' + (warehouseId ? '?warehouseId=' + encodeURIComponent(warehouseId) : '')
      : '/export/products.csv';
    try {
      const response = await fetch('/api/v1' + suffix, {
        headers: { Authorization: 'Bearer ' + sessionStorage.getItem('stockpilot_token') }
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.message || 'Не удалось экспортировать CSV');
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = screen === 'stocks' ? 'stockpilot-stocks.csv' : 'stockpilot-products.csv';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (e) { alertMessage(e.message); }
  }

  const go = to => {
    if(!canOpen(user?.role,to))return;
    setPalette(false);setDrawer(null);setNotifications(false);setNavOpen(false);setModal(null);
    if(screen!==to)navigate('/'+to);
  };
  const openDocument=(kind,id)=>{setPalette(false);setNotifications(false);setModal(null);setDrawer({kind,id});};
  const rememberDocument=doc=>setRecents(old=>[doc,...old.filter(x=>x.id!==doc.id||x.kind!==doc.kind)].slice(0,15));
  const showPalette=()=>{setModal(null);setDrawer(null);setNotifications(false);setPalette(true);};
  async function showNotifications(){
    setPalette(false);setDrawer(null);setModal(null);setNotifications(true);
    try{const next=await api('GET','/workspace/overview');if(sessionStorage.getItem('stockpilot_token')===token)setDashboard(next);}catch(e){if(sessionStorage.getItem('stockpilot_token')===token)alertMessage(e.message);}
  }
  useEffect(()=>{
    if(!user)return;
    function key(e){
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){
        e.preventDefault();if(!modal&&!drawer&&!notifications)setPalette(v=>!v);return;
      }
      if(e.key==='Escape'){if(modal)setModal(null);else if(navOpen)setNavOpen(false);}
      if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.key==='/'&&!modal&&!drawer&&!palette&&!notifications&&!['INPUT','TEXTAREA','SELECT'].includes(e.target?.tagName)&&!e.target?.isContentEditable){e.preventDefault();setPalette(true);}
      if(e.altKey&&e.key==='1'&&!modal&&!drawer&&!palette&&!notifications){e.preventDefault();go('dashboard');}
    }
    document.addEventListener('keydown',key);return()=>document.removeEventListener('keydown',key);
  },[user?.id,modal,drawer,palette,notifications,navOpen,screen]);


  if (!token || !user) return <Login onLogin={login} busy={busy} message={notice} />;
  return <div className="app-shell">
    {navOpen && <div className="mobile-scrim" onClick={() => setNavOpen(false)} />}
    <aside className={'sidebar ' + (navOpen ? 'open' : '')}>
      <div className="brand"><span className="logo-mark"><Boxes size={24} /></span>
        <span>stockpilot<span className="logo-period">.</span></span>
        <button className="mobile-close" onClick={() => setNavOpen(false)}><X size={19} /></button></div>
      <div className="workspace"><div className="workspace-icon"><Warehouse size={18} /></div>
        <div><strong>{ROLE_WORKSPACES[user.role]?.title}</strong><small>Персональное пространство</small></div></div>
      <div className="nav-caption">РАБОЧЕЕ ПРОСТРАНСТВО</div>
      <nav className="side-nav">{NAV.filter(n=>canOpen(user.role,n.id)).map(item => {
        const Icon = item.icon;
        return <button key={item.id} className={'nav-entry ' + (screen === item.id ? 'selected' : '')}
          onClick={() => go(item.id)}><Icon size={19} strokeWidth={1.8} />
          <span>{item.label}</span>{screen === item.id && <span className="nav-indicator" />}</button>;
      })}</nav>
      <div className="sidebar-bottom"><div className="system-status"><span className="live-indicator" />
        Серверная проверка операций</div><div className="version">STOCKPILOT WMS <span>v1.2.0</span></div></div>
    </aside>

    <main className="main">
      <header className="topbar">
        <button className="hamburger" onClick={() => setNavOpen(true)} aria-label="Открыть меню">
          <Menu size={22} /></button>
        <div className="breadcrumbs"><span>StockPilot</span><ChevronRight size={16} /><strong>{current.label}</strong></div>
        <div className="topbar-right"><button className="global-search-button" aria-label="Глобальный поиск" onClick={showPalette}><Search size={17}/><span>Поиск</span><kbd>Ctrl K</kbd></button>
          <button className="icon-btn" aria-label="Центр уведомлений" onClick={showNotifications}><Bell size={18}/>{notices.length>0&&<span className="notification-dot"/>}</button>
          <button className="icon-btn theme-toggle" aria-label={theme==='dark'?'Светлая тема':'Тёмная тема'} onClick={()=>setTheme(theme==='dark'?'light':'dark')}>{theme==='dark'?<Sun size={18}/>:<Moon size={18}/>}</button>
          <div className="profile"><div className="avatar">{user.full_name?.slice(0, 1)}</div>
          <div className="profile-text"><strong>{user.full_name}</strong>
            <span>{ROLE_LABELS[user.role]}</span></div></div>
          <button className="icon-btn" title="Безопасность учётной записи"
            aria-label="Безопасность учётной записи"
            onClick={() => setModal({ type: 'security' })}><ShieldCheck size={18} /></button>
          <button className="icon-btn" title="Выйти" onClick={logout}><LogOut size={18} /></button></div>
      </header>
      <div className="page">
        <div className="page-title"><div><div className="eyebrow">ОПЕРАЦИОННАЯ ПАНЕЛЬ / {current.label.toUpperCase()}</div>
          <h1>{current.label}</h1><p>{screen === 'dashboard'
            ? 'Ключевые показатели и события складского контура.'
            : 'Актуальные данные из транзакционной системы учёта.'}</p></div>
          <div className="page-actions"><Btn icon={RefreshCw}
            onClick={() => screen === 'admin' ? setAdminRefresh(x => x + 1) : reload()}
            disabled={loading}>Обновить</Btn></div></div>

        {screen==='dashboard'&&<Dashboard user={user} dashboard={dashboard} warehouses={warehouses}
          go={go} loading={loading} openForm={openForm} onPersonalQueue={()=>{setFilters({pickFilter:'mine'},'picks');go('picks');}}/>}
        {screen==='dashboard'&&recents.length>0&&<section className="panel recent-panel"><div className="panel-title"><h3>Недавно открытые документы</h3><Clock3 size={18}/></div><div className="recent-grid">{recents.slice(0,8).map(d=><button className="workspace-link" key={d.kind+':'+d.id} onClick={()=>openDocument(d.kind,d.id)}><Clock3 size={16}/><span>{d.code}</span><ChevronRight size={15}/></button>)}</div></section>}
        {['stocks', 'products', 'receipts', 'orders', 'picks', 'shipments', 'transfers',
          'inventory', 'audit', 'anomalies'].includes(screen) && <>
          <div className="panel data-panel">
            <SectionHeader title={{
              stocks: 'Доступные остатки', anomalies: 'Контроль аномалий остатков',
              products: 'Каталог товаров',
              receipts: 'Документы приёмки', orders: 'Клиентские заказы',
              picks: 'Очередь комплектации', shipments: 'Документы отгрузки',
              transfers: 'Складские перемещения', inventory: 'Акты пересчёта',
              audit: 'История изменений'
            }[screen]} subtitle={{
              stocks: 'Физический · Резерв · Блокировка · Доступно',
              anomalies: 'Отрицательные и чрезмерно зарезервированные позиции; только диагностика',
              products: 'SKU, штрихкоды и политики FIFO / FEFO',
              receipts: 'План и факт отражаются раздельно',
              orders: 'Резервы и смена статусов',
              picks: 'Фактическое количество подтверждается сканированием',
              shipments: 'Списание и закрытие резерва — одна операция',
              transfers: 'Двойная проводка в одной SQL-транзакции',
              inventory: 'Корректировки утверждает другой сотрудник',
              audit: 'Неизменяемые события с идентификатором запроса'
            }[screen]}>
              {['stocks', 'products'].includes(screen) &&
                <Btn icon={FileSpreadsheet} onClick={downloadCsv}>Экспорт CSV</Btn>}
              {screen === 'products' && isAdmin && <Btn variant="primary" icon={Plus}
                onClick={() => openForm('product')}>Новый SKU</Btn>}
              {screen === 'receipts' && ['admin', 'manager', 'supervisor'].includes(user.role) &&
                <Btn variant="primary" icon={Plus} onClick={() => openForm('receipt')}>Новая приёмка</Btn>}
              {screen === 'orders' && canManage && <Btn variant="primary" icon={Plus}
                onClick={() => openForm('order')}>Создать заказ</Btn>}
              {screen === 'transfers' && canOperate && <Btn variant="primary" icon={Plus}
                onClick={() => openForm('transfer')}>Перемещение</Btn>}
              {screen === 'inventory' && canCount && <Btn variant="primary" icon={Plus}
                onClick={() => openForm('count')}>Новый пересчёт</Btn>}
            </SectionHeader>
            <div className="filters">
              {['stocks', 'products'].includes(screen) && <>
                <div className="search-box"><Search size={18} /><input placeholder="Поиск по SKU или названию"
                  value={search} onChange={e => setSearch(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && (setPage(1), setAppliedSearch(search))} />
                  <button aria-label="Применить поиск" onClick={() => { setAppliedSearch(search); setPage(1); }}><ChevronRight size={17} /></button></div>
              </>}
              {['stocks', 'picks', 'anomalies'].includes(screen) && <select className="warehouse-filter" aria-label="Фильтр по складу" value={warehouseId}
                onChange={e => setWarehouseId(e.target.value)}>
                <option value="">Все склады</option>{warehouses.map(w =>
                  <option key={w.id} value={w.id}>{w.code} / {w.name}</option>)}</select>}
              {['stocks','products','picks','anomalies'].includes(screen)&&<Btn onClick={()=>setFilters({search:'',appliedSearch:'',warehouseId:'',page:1,pickFilter:'active'})}>Сбросить фильтры</Btn>}
              <span className="list-count">{screen === 'products' || screen === 'stocks' || screen === 'anomalies'
                ? quantity(total) + ' записей' : rows.length + ' записей'}</span>
            </div>
            {screen === 'picks'
              ? <>
                <div className="pick-filter">
                  <label htmlFor="pick-status-filter">Показывать задания</label>
                  <select id="pick-status-filter" value={pickFilter}
                    onChange={e => setPickFilter(e.target.value)}>
                    <option value="active">Ожидают / недобор</option>
                    <option value="mine">Мои активные задания</option>
                    <option value="all">Все статусы</option>
                    <option value="completed">Завершённые</option>
                  </select>
                  <span className="pick-filter-hint">
                    {rows.filter(task => ['pending', 'shortage_pending'].includes(task.status)).length}
                    {' '}активных задач · Черновики сохраняются только в этой вкладке браузера
                  </span>
                </div>
                <div className="picks-grid">{
                  rows.filter(task => pickFilter === 'all'
                    || (pickFilter === 'mine' && task.assigned_to === user?.id
                      && ['pending', 'shortage_pending'].includes(task.status))
                    || (pickFilter === 'active' && ['pending', 'shortage_pending'].includes(task.status))
                    || (pickFilter === 'completed' && ['completed', 'accepted'].includes(task.status))
                  ).length
                  ? rows.filter(task => pickFilter === 'all'
                    || (pickFilter === 'mine' && task.assigned_to === user?.id
                      && ['pending', 'shortage_pending'].includes(task.status))
                    || (pickFilter === 'active' && ['pending', 'shortage_pending'].includes(task.status))
                    || (pickFilter === 'completed' && ['completed', 'accepted'].includes(task.status))
                  ).map(task =>
                    <PickCard key={task.id} task={task} busy={busy}
                      currentUserId={user.id} assignees={pickAssignees}
                      canConfirm={canOperate && (!task.assigned_to
                        || task.assigned_to === user.id || isAdmin)}
                      canApprove={canCount} canAssign={canCount}
                      onAssign={(id, pickerId) => action('POST', '/picks/' + id + '/assign',
                        { userId: pickerId }, false, 'Исполнитель назначен')}
                      onApprove={id => action('POST', '/picks/' + id + '/approve-shortage', {},
                        false, 'Недобор согласован')}
                      onConfirm={async (id, barcode, actualQty) => {
                        const result = await action('POST', '/picks/' + id + '/confirm', { barcode, actualQty });
                        return !!result;
                      }} />)
                  : <Empty message="Заданий в выбранном статусе нет" />}</div></>

              : <RecordTable screen={screen} rows={rows} userId={user.id} busy={busy}
                canOperate={canOperate} canManage={canManage} canCount={canCount}
                action={action} openForm={openForm} openDocument={openDocument}/> }
            {['products', 'stocks'].includes(screen) && total > 30 && <div className="pagination">
              <Btn disabled={page <= 1} onClick={() => setPage(page - 1)}>Назад</Btn><span>Страница {page}</span>
              <Btn disabled={page * (screen === 'products' ? 30 : 50) >= total}
                onClick={() => setPage(page + 1)}>Вперёд</Btn></div>}
          </div>
        </>}

        {screen === 'admin' && isAdmin && <AdminConsole api={api} warehouses={warehouses}
          currentUserId={user.id} refreshToken={adminRefresh}
          onNotify={alertMessage} onWarehousesChanged={async () => {
            const next = await api('GET', '/warehouses');
            setWarehouses(next);
          }} />}

        {['master','import'].includes(screen) && isAdmin && <MasterData key={screen}
          api={api} warehouses={warehouses} onNotify={alertMessage} initialTab={screen==='import'?'files':'products'}/>}
        <footer className="footer"><span>© StockPilot · Transactional WMS</span>
          <span>Все складские движения требуют подтверждения сервером</span></footer>
      </div>
    </main>
    {palette&&<CommandPalette user={user} recents={recents} onClose={()=>setPalette(false)} onNavigate={go} onCreate={type=>{setPalette(false);openForm(type);}} onDocument={openDocument}/>}
    {drawer&&<DocumentDrawer key={drawer.kind+drawer.id} user={user} selection={drawer} onClose={()=>setDrawer(null)} onLoaded={rememberDocument} onNavigate={go} busy={busy} onCancel={async id=>{if(window.confirm('Отменить заказ и освободить активные резервы?')){const r=await action('POST','/orders/'+id+'/cancel',{});if(r)setDrawer(null);}}}/>}
    {notifications&&<NotificationCenter user={user} dashboard={dashboard} notices={notices} onClose={()=>setNotifications(false)} onClear={()=>setNotices(()=>[])} onNavigate={go}/>}
    {notice && <div className="toast" role="status"><Activity size={16} />{notice}<button onClick={() => setNotice('')}><X size={15} /></button></div>}
    {modal && <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && setModal(null)}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Складская операция"><div className="modal-header"><div><span className="eyebrow accent">СКЛАДСКАЯ ОПЕРАЦИЯ</span>
        <h2>{({
          product: 'Новый товар', receipt: 'Создать приёмку', order: 'Новый заказ',
          transfer: 'Новое перемещение', count: 'Инвентаризация',
          return: 'Возврат отгрузки', 'receipt-confirm': 'Подтверждение приёмки',
          'inventory-count': 'Внести фактический остаток',
          'inventory-variance': 'Сводка расхождений', 'order-detail': 'Детали заказа',
          security: 'Безопасность учётной записи'
        }[modal.type])}</h2></div><button className="icon-btn" onClick={() => setModal(null)}><X size={20} /></button></div>
        {modal.type === 'inventory-variance' ? <div className="modal-body">
          {!detail ? <p>Загрузка акта…</p> : <>
            <div className="variance-kpis">
              <div><span>Расхождения</span><strong>{detail.discrepancyLines}</strong></div>
              <div><span>Разница, шт.</span><strong>{detail.deltaQty}</strong></div>
              <div><span>Не пересчитано</span><strong>{detail.unentered}</strong></div>
            </div>
            {detail.staleSnapshot && <div className="error-note">
              После создания акта в зоне появились движения. Утверждение будет отклонено.
              Необходимо провести новый пересчёт.</div>}
            {detail.items.map(line => <div className="detail-row" key={line.id}>
              <span>{line.sku} · {line.bin} / {line.lot}</span>
              <strong>{line.snapshot_qty} → {line.actual_qty ?? '—'}
                {line.delta === null ? '' : ' (' + (line.delta > 0 ? '+' : '') + line.delta + ')'}</strong>
            </div>)}
            {!detail.items.length && <p>В зоне пока нет учётных строк.</p>}
            <div className="modal-buttons"><Btn onClick={() => setModal(null)}>Закрыть</Btn></div>
          </>}
        </div> : modal.type === 'order-detail' ? <div className="modal-body">
          <div className="detail-meta">Статус: <Pill status={detail?.order?.status} /></div>
          <h3>Позиции заказа</h3>{detail?.items?.map(l => <div className="detail-row" key={l.id}>
            <span>{l.sku} · {l.warehouse}</span><strong>{l.qty} шт.</strong></div>)}
          <h3>Задания</h3>{detail?.picks?.map(t => <div className="detail-row" key={t.id}>
            <span>{t.sku} / {t.bin_code}</span><span><Pill status={t.status} /> {t.actual_qty ?? 0}/{t.expected_qty}</span></div>)}
          <h3>Отгрузки</h3>{detail?.shipments?.map(s => <div className="detail-row" key={s.id}>
            <span>{short(s.id)}</span><Pill status={s.status} /></div>)}
          {canManage && !['shipped','cancelled'].includes(detail?.order?.status) &&
            <div className="modal-buttons"><Btn disabled={busy} onClick={async () => {
              if (!window.confirm('Отменить заказ и освободить активные резервы?')) return;
              const result = await action('POST','/orders/' + detail.order.id + '/cancel', {});
              if (result) setModal(null);
            }}>Отменить заказ</Btn></div>}
        </div> : modal.type === 'order' ?
          <OrderComposer api={api} warehouses={warehouses} busy={busy}
            onCreate={async payload => {
              const result = await action('POST', '/orders', payload);
              if (result) setModal(null);
              return result;
            }} />
        : modal.type === 'return' ?
          <ReturnComposer api={api} shipment={modal.item} busy={busy}
            onCreate={async payload => {
              const result = await action('POST', '/shipments/' + modal.item.id + '/returns',
                payload, true, 'Возврат проведён');
              if (result) setModal(null);
              return result;
            }} />
        : modal.type === 'security' ?
          <SecurityComposer api={api} busy={busy} onRevoke={message => {
            logout();
            alertMessage(message);
          }} />
        : <form onSubmit={submitModal} className="modal-body">
          {modal.type === 'product' && <>{inputField('Артикул SKU', 'sku')}
            {inputField('Название', 'name')}{inputField('Штрихкод', 'barcode', 'text', false)}
            {inputField('Категория', 'category', 'text', false)}
            {selectField('Политика отбора', 'pickPolicy', [
              { value: 'FIFO', label: 'FIFO — по дате прихода' },
              { value: 'FEFO', label: 'FEFO — по сроку годности' }
            ])}</>}
          {['receipt', 'transfer', 'count'].includes(modal.type) && whField()}
          {['receipt', 'transfer'].includes(modal.type) && productField()}
          {['receipt', 'transfer'].includes(modal.type) && <>{binField()}{lotField()}</>}
          {modal.type === 'transfer' && binField('toBinId', 'Целевая ячейка')}
          {['receipt', 'transfer'].includes(modal.type) &&
            inputField('Количество', 'qty', 'number')}

          {modal.type === 'count' && selectField('Зона пересчёта', 'zoneId',
            zoneOptions.map(z => ({ value: z.id, label: z.code + ' / ' + z.name })))}

          {modal.type === 'receipt-confirm' && detail && detail.items.map((item, i) => <div key={item.id} className="count-line">
            <strong>{item.sku}</strong><small>План: {item.planned_qty}</small>
            <label className="field"><span>Принято фактически</span><input type="number" min="0"
              value={form.items?.[i]?.actualQty ?? 0}
              onChange={e => setForm(prev => ({ ...prev, items: prev.items.map((r, j) =>
                i === j ? { ...r, actualQty: Number(e.target.value) } : r) }))} /></label>
            <label className="field"><span>Причина расхождения</span><input
              value={form.items?.[i]?.reason || ''}
              onChange={e => setForm(prev => ({ ...prev, items: prev.items.map((r, j) =>
                i === j ? { ...r, reason: e.target.value } : r) }))} /></label>
          </div>)}
          {modal.type === 'inventory-count' && detail && detail.items.map((item, i) =>
            <div key={item.id} className="count-line"><strong>{item.sku} · {item.bin_code}</strong>
              <small>Учётный срез: {item.snapshot_qty}</small>
              <label className="field"><span>Факт</span><input type="number" min="0"
                value={form.items?.[i]?.actualQty ?? ''}
                onChange={e => setForm(prev => ({ ...prev, items: prev.items.map((r, j) =>
                  i === j ? { ...r, actualQty: Number(e.target.value) } : r) }))} /></label>
            </div>)}
          <div className="modal-note">Операция будет проверена сервером. Неподтверждённые данные
            не изменяют складской остаток.</div>
          <div className="modal-buttons"><Btn onClick={() => setModal(null)}>Отмена</Btn>
            <Btn variant="primary" type="submit" disabled={busy}><Check size={16} />Сохранить</Btn></div>
        </form>}</div>
    </div>}
  </div>;
}
