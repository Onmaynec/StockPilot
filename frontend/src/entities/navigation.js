import {LayoutDashboard,Boxes,ShieldCheck,Package,ArrowDownLeft,ClipboardList,ScanLine,Truck,ArrowLeftRight,ClipboardCheck,Database as DatabaseIcon,FileSpreadsheet} from 'lucide-react';
export const NAV = [
  { id: 'dashboard', label: 'Обзор', icon: LayoutDashboard },
  { id: 'stocks', label: 'Остатки', icon: Boxes },
  { id: 'anomalies', label: 'Контроль остатков', icon: ShieldCheck },
  { id: 'products', label: 'Номенклатура', icon: Package },
  { id: 'receipts', label: 'Поступления', icon: ArrowDownLeft },
  { id: 'orders', label: 'Заказы', icon: ClipboardList },
  { id: 'picks', label: 'Задания отбора', icon: ScanLine },
  { id: 'shipments', label: 'Отгрузки', icon: Truck },
  { id: 'transfers', label: 'Перемещения', icon: ArrowLeftRight },
  { id: 'inventory', label: 'Инвентаризации', icon: ClipboardCheck },
  { id: 'audit', label: 'Журнал аудита', icon: ShieldCheck },
  { id: 'master', label: 'Справочники', icon: DatabaseIcon },
  { id: 'import', label: 'Импорт CSV / XLSX', icon: FileSpreadsheet },
  { id: 'admin', label: 'Администрирование', icon: ShieldCheck },
];
export const LABELS = {
  active:'Активен', archived:'Архивный', draft: 'Черновик', posted: 'Проведён', confirmed: 'Подтверждён',
  picking: 'В сборке', picked: 'Собран', shipped: 'Отгружен',
  cancelled: 'Отменён', pending: 'Ожидает', shortage_pending: 'Недобор',
  completed: 'Завершён', accepted: 'Согласован', counting: 'Пересчёт',
  submitted: 'На согласовании', approved: 'Утверждён',
};
export const ROLE_LABELS = {
  admin: 'Администратор', manager: 'Менеджер',
  picker: 'Кладовщик', supervisor: 'Старший смены', director: 'Руководитель'
};

export const ROLE_WORKSPACES = {
 admin:{title:'Администрирование',description:'Контроль системы, доступов и справочников',links:['admin','master','anomalies','audit']},
 manager:{title:'Заказы и поставки',description:'Резервирование, клиентские заказы и приёмка',links:['orders','receipts','stocks','shipments']},
 picker:{title:'Рабочее место кладовщика',description:'Ваши задания, приёмка, отгрузка и пересчёт',links:['picks','receipts','shipments','inventory']},
 supervisor:{title:'Управление сменой',description:'Контроль заданий, недоборов и складских операций',links:['picks','anomalies','inventory','audit']},
 director:{title:'Показатели склада',description:'Остатки, отклонения и управленческая отчётность',links:['stocks','anomalies','inventory','audit']}
};
export function canOpen(role,id) {
 if (!role) return id==='dashboard';
 if(role==='director')return ['dashboard','audit','inventory','stocks','products','anomalies'].includes(id);
 if(['admin','master','import'].includes(id))return role==='admin';
 if(['audit','anomalies'].includes(id))return ['admin','supervisor'].includes(role);
 if(['transfers','inventory'].includes(id))return ['admin','picker','supervisor'].includes(role);
 return NAV.some(n=>n.id===id);
}
export function creationActions(role) {
 const actions=[];
 if(['admin','manager'].includes(role))actions.push({label:'Создать заказ',type:'order',screen:'orders'});
 if(['admin','manager','supervisor'].includes(role))actions.push({label:'Новая приёмка',type:'receipt',screen:'receipts'});
 if(['admin','picker','supervisor'].includes(role))actions.push({label:'Перемещение',type:'transfer',screen:'transfers'});
 if(['admin','supervisor'].includes(role))actions.push({label:'Новый пересчёт',type:'count',screen:'inventory'});
 if(role==='admin')actions.push({label:'Новый SKU',type:'product',screen:'products'});
 return actions;
}
