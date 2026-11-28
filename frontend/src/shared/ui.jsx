import React from 'react';
import {Boxes} from 'lucide-react';
import {LABELS} from '../entities/navigation';
export function Pill({ status }) {
  const good = ['posted', 'shipped', 'completed', 'accepted', 'approved'];
  const bad = ['cancelled', 'shortage_pending', 'expired'];
  const tone = good.includes(status) ? 'success' : bad.includes(status) ? 'danger' : 'neutral';
  return <span className={'status ' + tone}><span className="status-dot" />{LABELS[status] || status}</span>;
}
export function Empty({ message = 'Записей пока нет', action }) {
  return <div className="empty"><Boxes size={32} strokeWidth={1.4} /><strong>{message}</strong>
    <span>Информация появится после проведения первой операции.</span>{action}</div>;
}
export function Btn({ children, icon: Icon, onClick, variant = 'secondary', disabled, type = 'button' }) {
  return <button type={type} className={'btn ' + variant} onClick={onClick} disabled={disabled}>
    {Icon && <Icon size={16} />}{children}</button>;
}
export function Stat({ label, value, hint, icon: Icon, emphasis }) {
  return <div className={'stat ' + (emphasis ? 'stat-emphasis' : '')}>
    <div className="stat-head"><span>{label}</span><Icon size={20} /></div>
    <div className="stat-value">{value}</div><div className="stat-hint">{hint}</div>
  </div>;
}
export function SectionHeader({ title, subtitle, children }) {
  return <div className="section-header"><div><h2>{title}</h2><p>{subtitle}</p></div>
    <div className="header-actions">{children}</div></div>;
}
