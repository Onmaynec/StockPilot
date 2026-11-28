import React,{useMemo,useState} from 'react';
import {Check,Settings2} from 'lucide-react';
import {Btn,Pill,Empty} from '../shared/ui';
import {quantity,short,date} from '../shared/format';
import {useTablePreferences,tableDefaults} from '../shared/preferences';

const COLUMNS={
 stocks:[['Товар','sku'],['Склад','warehouse'],['Физически','physical'],['Резерв','reserved'],['Блок','blocked'],['Доступно','available']],
 anomalies:[['SKU','sku'],['Склад','warehouse'],['Ячейка / партия','bin'],['Физически','physical'],['Резерв / Блок','reserved'],['Доступно','available'],['Отклонение','issue']],
 products:[['SKU','sku'],['Наименование','name'],['Категория','category'],['Политика','pick_policy'],['Состояние','active']],
 receipts:[['Документ','id'],['Создан','created_at'],['Статус','status'],['Действия','']],
 orders:[['Заказ','id'],['Клиент','customer'],['Создан','created_at'],['Статус','status'],['Действия','']],
 shipments:[['Отгрузка','id'],['Заказ','order_id'],['Склад','warehouse_id'],['Статус','status'],['Действия','']],
 transfers:[['Перемещение','id'],['Количество','qty'],['Статус','status'],['Действия','']],
 inventory:[['Акт','id'],['Зона','zone_code'],['Дата','created_at'],['Статус','status'],['Действия','']],
 audit:[['Событие','action'],['Объект','entity_type'],['Автор','actor'],['Дата','created_at'],['Request ID','request_id']]
};
export function RecordTable({screen,rows,userId,canOperate,canManage,canCount,busy,action,openForm,openDocument}){
 const columns=COLUMNS[screen]||[];
 const [prefs,setPrefs]=useTablePreferences(userId,screen);
 const [settings,setSettings]=useState(false);
 const sorted=useMemo(()=>{
  if(!prefs.sort||!columns.some(c=>c[1]===prefs.sort))return rows;
  const dir=prefs.direction==='desc'?-1:1;
  return [...rows].sort((a,b)=>{const x=a[prefs.sort],y=b[prefs.sort];return dir*(typeof x==='number'&&typeof y==='number'?x-y:String(x??'').localeCompare(String(y??''),'ru',{numeric:true}));});
 },[rows,prefs.sort,prefs.direction,screen]);
 const hidden=prefs.hidden.filter(i=>Number.isInteger(i)&&i>0&&i<columns.length&&columns[i][1]!=='');
 return <><div className="table-controls"><button type="button" className="btn secondary" aria-expanded={settings} onClick={()=>setSettings(v=>!v)}><Settings2 size={15}/> Настроить таблицу</button><span className="helper">Сортировка текущей страницы</span></div>
 {settings&&<div className="table-settings panel" data-testid="table-settings"><div><strong>Столбцы</strong><div className="column-choices">{columns.map(([label,key],i)=><label key={label}><input type="checkbox" checked={!hidden.includes(i)} disabled={i===0||!key} onChange={e=>setPrefs({hidden:e.target.checked?hidden.filter(x=>x!==i):[...hidden,i]})}/>{label}</label>)}</div></div><div className="master-grid">
 <label className="field"><span>Плотность</span><select aria-label="Плотность" value={prefs.density} onChange={e=>setPrefs({density:e.target.value})}><option value="comfortable">Обычная</option><option value="compact">Компактная</option></select></label>
 <label className="field"><span>Сортировка</span><select aria-label="Сортировка" value={prefs.sort} onChange={e=>setPrefs({sort:e.target.value})}><option value="">Порядок сервера</option>{columns.filter(c=>c[1]).map(([label,key])=><option key={key} value={key}>{label}</option>)}</select></label>
 <label className="field"><span>Направление</span><select aria-label="Направление" value={prefs.direction} onChange={e=>setPrefs({direction:e.target.value})}><option value="asc">По возрастанию</option><option value="desc">По убыванию</option></select></label></div><Btn onClick={()=>setPrefs(tableDefaults)}>Сбросить</Btn></div>}
 <div className={'table-wrapper configurable-table '+(prefs.density==='compact'?'compact':'')+' '+hidden.map(i=>'hide-col-'+(i+1)).join(' ')}><table><thead><tr>{columns.map(([label,key])=><th key={label} scope="col" aria-sort={key&&key===prefs.sort?(prefs.direction==='asc'?'ascending':'descending'):undefined}>{label}</th>)}</tr></thead>
<tbody>{sorted.map((r, i) => <tr key={r.id || i}>
                    {screen === 'stocks' && <>
                      <td><strong>{r.sku}</strong><small>{r.name}</small></td><td>{r.warehouse}</td>
                      <td>{quantity(r.physical)}</td><td>{quantity(r.reserved)}</td>
                      <td>{quantity(r.blocked)}</td><td><strong className={r.available <= 0 ? 'negative' : 'positive'}>{quantity(r.available)}</strong></td></>}
                    {screen === 'anomalies' && <>
                      <td><strong>{r.sku}</strong></td><td>{r.warehouse}</td>
                      <td><strong>{r.bin}</strong><small>{r.lot}</small></td>
                      <td>{r.physical}</td><td>{r.reserved} / {r.blocked}</td>
                      <td><strong className="negative">{r.available}</strong></td>
                      <td><span className="status danger">{r.issue === 'NEGATIVE_PHYSICAL'
                        ? 'Отрицательный остаток' : 'Превышен доступный остаток'}</span></td></>}
                    {screen === 'products' && <>
                      <td><button className="text-link" onClick={()=>openDocument("products",r.id)}>{r.sku}</button><small>{r.barcode || 'Нет штрихкода'}</small></td>
                      <td>{r.name}</td><td>{r.category}</td><td><span className="tag">{r.pick_policy}</span></td>
                      <td>{r.active ? <span className="positive">Активен</span> : <span className="negative">Архивный</span>}</td></>}
                    {screen === 'receipts' && <>
                      <td><button className="text-link" onClick={()=>openDocument("receipts",r.id)}>RC-{short(r.id)}</button></td><td>{date(r.created_at)}</td>
                      <td><Pill status={r.status} /></td><td>{r.status === 'draft' && canOperate &&
                        <Btn icon={Check} disabled={busy} onClick={() => openForm('receipt-confirm', r)}>Принять</Btn>}</td></>}
                    {screen === 'orders' && <>
                      <td><button className="text-link" onClick={()=>openDocument("orders",r.id)}>OR-{short(r.id)}</button><small>v{r.version}</small></td><td>{r.customer}</td>
                      <td>{date(r.created_at)}</td><td><Pill status={r.status} /></td>
                      <td><div className="table-actions">{r.status === 'draft' && canManage &&
                        <Btn disabled={busy} onClick={() => action('POST', '/orders/' + r.id + '/reserve', { ttlMinutes: 60 }, true, 'Резерв подтверждён')}>Резерв</Btn>}
                        <Btn onClick={()=>openDocument('orders',r.id)}>Подробнее</Btn></div></td></>}
                    {screen === 'shipments' && <>
                      <td><button className="text-link" onClick={()=>openDocument("shipments",r.id)}>SH-{short(r.id)}</button></td><td>{short(r.order_id)}</td>
                      <td>{short(r.warehouse_id)}</td><td><Pill status={r.status} /></td>
                      <td><div className="table-actions">{r.status === 'draft' && canOperate &&
                        <Btn disabled={busy} onClick={() => action('POST', '/shipments/' + r.id + '/confirm', {}, true)}>Отгрузить</Btn>}
                        {r.status === 'posted' && canOperate &&
                          <Btn onClick={() => openForm('return', r)}>Возврат</Btn>}</div></td></>}
                    {screen === 'transfers' && <>
                      <td><button className="text-link" onClick={()=>openDocument("transfers",r.id)}>TR-{short(r.id)}</button></td><td>{r.qty}</td><td><Pill status={r.status} /></td>
                      <td>{r.status === 'draft' && canOperate &&
                        <Btn disabled={busy} onClick={() => action('POST', '/transfers/' + r.id + '/confirm', {}, true)}>Провести</Btn>}</td></>}
                    {screen === 'inventory' && <>
                      <td><button className="text-link" onClick={()=>openDocument("inventory",r.id)}>IC-{short(r.id)}</button></td><td>{r.zone_code}</td>
                      <td>{date(r.created_at)}</td><td><Pill status={r.status} /></td>
                      <td><div className="table-actions">
                        <Btn onClick={() => openForm('inventory-variance', r)}>Расхождения</Btn>
                        {r.status === 'counting' && canOperate &&
                        <Btn onClick={() => openForm('inventory-count', r)}>Внести факт</Btn>}
                        {r.status === 'counting' && canOperate &&
                          <Btn disabled={busy} onClick={() => action('POST', '/inventory/' + r.id + '/submit', {})}>Отправить</Btn>}
                        {r.status === 'submitted' && canCount &&
                          <Btn disabled={busy} onClick={() => action('POST', '/inventory/' + r.id + '/approve', {})}>Утвердить</Btn>}</div></td></>}
                    {screen === 'audit' && <>
                      <td><strong>{r.action}</strong></td><td>{r.entity_type}<small>{short(r.entity_id)}</small></td>
                      <td>{r.actor || 'Системный процесс'}</td><td>{date(r.created_at)}</td>
                      <td><code>{short(r.request_id)}</code></td></>}
                  </tr>)}</tbody>
</table>{!rows.length&&<Empty/>}</div></>;
}
