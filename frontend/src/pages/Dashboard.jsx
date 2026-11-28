import React from 'react';
import {Activity,ArrowDownLeft,ClipboardList,ScanLine,Warehouse,ShieldCheck,ArrowUpRight,Plus} from 'lucide-react';
import {ROLE_WORKSPACES,NAV,creationActions} from '../entities/navigation';
import {Btn,Stat} from '../shared/ui';
import {quantity} from '../shared/format';

export function Dashboard({user,dashboard,warehouses,go,openForm,onPersonalQueue,loading}){
  const config=ROLE_WORKSPACES[user.role]||ROLE_WORKSPACES.manager;
  const personal=user.role==='picker';
  const value=x=>loading&&dashboard[x]===undefined?'—':dashboard[x]===undefined?'—':quantity(dashboard[x]);
  return <>
    <section className="workspace-heading panel"><div><span className="eyebrow">ВАШЕ РАБОЧЕЕ МЕСТО</span><h2>{config.title}</h2><p>{config.description}</p></div>
      <div className="quick-actions">{creationActions(user.role).slice(0,2).map(a=><Btn key={a.type} icon={Plus} variant="primary" onClick={()=>openForm(a.type)}>{a.label}</Btn>)}
        {personal&&<Btn icon={ScanLine} variant="primary" onClick={onPersonalQueue}>Мои задания</Btn>}</div></section>
    <div className="stats-grid">
      <Stat icon={ClipboardList} label="Открытые заказы" value={value('openOrders')} hint={personal?'По вашим назначениям':'Требуют выполнения'} emphasis/>
      <Stat icon={ScanLine} label="Задания в работе" value={value('pendingPicks')} hint={personal?'Назначены вам':'Ожидают отбора'}/>
      <Stat icon={Activity} label="Просроченные резервы" value={value('overdueReservations')} hint="Требуют обработки"/>
      <Stat icon={ArrowDownLeft} label="Зафиксированные недоборы" value={value('shortages')} hint={personal?'Ваши задания':'За весь период'}/>
    </div>
    <div className="dashboard-grid"><section className="panel workspace-links"><h3>Быстрый доступ</h3><p>Доступные операции для вашей роли</p>{config.links.map(id=>{const n=NAV.find(x=>x.id===id);const Icon=n.icon;return <button className="workspace-link" key={id} onClick={()=>go(id)}><Icon size={19}/><span>{n.label}</span><ArrowUpRight size={15}/></button>})}</section>
      <section className="panel attention-panel"><div className="panel-title"><h3>Контроль операций</h3><span className="tag">АКТУАЛЬНО</span></div>
        <div className="attention-row"><div className="attention-icon"><ScanLine size={20}/></div><div><strong>Комплектация</strong><span>Среднее время подтверждения</span></div><strong>{dashboard.averagePickMinutes??'—'} мин</strong></div>
        <div className="attention-row"><div className="attention-icon"><Warehouse size={20}/></div><div><strong>Доступные склады</strong><span>Права проверяются сервером</span></div><strong>{warehouses.length}</strong></div>
        <div className="attention-row"><div className="attention-icon"><ShieldCheck size={20}/></div><div><strong>Надёжность движений</strong><span>Каждая проводка имеет автора и документ</span></div></div>
      </section></div>
  </>;
}
