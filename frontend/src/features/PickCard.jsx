import React,{useEffect,useRef,useState} from 'react';
import {Barcode, ScanLine, Check, X} from 'lucide-react';
import {Btn,Pill} from '../shared/ui';
import {short,date,quantity} from '../shared/format';
export function PickCard({
  task, onConfirm, onApprove, onAssign, canConfirm, canApprove, canAssign,
  assignees, currentUserId, busy
}) {
  // Drafts are short-lived and isolated by employee + task within this browser tab.
  // They never contain credentials and do not survive a browser session.
  const key = 'stockpilot_pick_' + currentUserId + '_' + task.id;
  const initial = () => {
    try { return JSON.parse(sessionStorage.getItem(key) || '{}'); } catch { return {}; }
  };
  const [barcode, setBarcode] = useState(() => initial().barcode || '');
  const [actual, setActual] = useState(() => initial().actual ?? task.expected_qty);
  const [camera, setCamera] = useState(false);
  const [scanError, setScanError] = useState('');
  const video = useRef(null);
  const stream = useRef(null);
  const timer = useRef(null);
  const detecting = useRef(false);
  const active = task.status === 'pending';
  const expected = Number(task.expected_qty);
  const picked = Number(actual);
  const validPick = actual !== '' && Number.isInteger(picked) && picked >= 0 && picked <= expected;
  const shortPick = validPick && picked < expected;
  const eligible = assignees.filter(person => (person.warehouse_ids || []).includes(task.warehouse_id));
  const assignedName = task.assigned_to
    ? task.assigned_to === currentUserId ? 'Вам'
      : eligible.find(person => person.id === task.assigned_to)?.full_name || 'Другому сотруднику'
    : 'Не назначено';

  useEffect(() => {
    if (active) {
      sessionStorage.setItem(key, JSON.stringify({ barcode, actual }));
    } else {
      sessionStorage.removeItem(key);
    }
  }, [key, active, barcode, actual]);
  const stop = () => {
    clearInterval(timer.current);
    if (stream.current) stream.current.getTracks().forEach(track => track.stop());
    stream.current = null;
    detecting.current = false;
    setCamera(false);
  };
  useEffect(() => {
    const stopWhenHidden = () => {
      if (!document.hidden || !stream.current) return;
      clearInterval(timer.current);
      stream.current.getTracks().forEach(track => track.stop());
      stream.current = null;
      detecting.current = false;
      setCamera(false);
    };
    document.addEventListener('visibilitychange', stopWhenHidden);
    return () => {
      document.removeEventListener('visibilitychange', stopWhenHidden);
      clearInterval(timer.current);
      if (stream.current) stream.current.getTracks().forEach(track => track.stop());
      stream.current = null;
      detecting.current = false;
    };
  }, []);
  async function scan() {
    if (camera) { stop(); return; }
    setScanError('');
    try {
      if (typeof window.BarcodeDetector !== 'function') {
        throw new Error('Автоматическое распознавание недоступно в этом браузере');
      }
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Камера недоступна');
      const media = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } }
      });
      stream.current = media;
      setCamera(true);
      const detector = new window.BarcodeDetector();
      setTimeout(() => {
        if (video.current && stream.current) {
          video.current.srcObject = media;
          video.current.play().catch(() => {});
        }
      }, 0);
      timer.current = setInterval(async () => {
        if (!video.current || !stream.current || detecting.current) return;
        detecting.current = true;
        try {
          const codes = await detector.detect(video.current);
          if (codes[0]?.rawValue && stream.current) {
            setBarcode(codes[0].rawValue);
            stop();
          }
        } catch { /* камера может ещё запускаться или не распознать кадр */ }
        finally { detecting.current = false; }
      }, 500);
    } catch (err) {
      setScanError((err.message || 'Не удалось открыть камеру') +
        '. Введите штрихкод или артикул вручную.');
      stop();
    }
  }

  return <article className={'pick-card ' + (shortPick && active ? 'pick-card-short' : '')}
    data-testid="pick-task">
    <div className="pick-top">
      <span className="eyebrow">{task.bin_code} / {short(task.warehouse_id)}</span>
      <Pill status={task.status} />
    </div>
    <div className="pick-title">{task.name}</div>
    <div className="pick-sku">{task.sku} <span>· {task.customer}</span></div>
    <div className="pick-context">Заказ OR-{short(task.order_id)}
      <span> · Исполнитель: {assignedName}</span></div>
    <div className="pick-qty"><strong>{task.expected_qty}</strong><span>ед. к отбору</span></div>
    {active && canAssign && <label className="field">
      <span>Назначить кладовщика</span>
      <select aria-label={'Исполнитель ' + task.sku} value={task.assigned_to || ''}
        disabled={busy || !eligible.length}
        onChange={e => { if (e.target.value) onAssign(task.id, e.target.value); }}>
        <option value="" disabled>{eligible.length ? 'Выберите сотрудника' : 'Нет доступных кладовщиков'}</option>
        {eligible.map(person => <option key={person.id} value={person.id}>
          {person.full_name}</option>)}
      </select>
    </label>}
    {active && canConfirm ? <>
      <label className="field"><span>Штрихкод / SKU</span><div className="input-with-icon">
        <Barcode size={17} /><input placeholder="Сканируйте или введите"
          aria-label={'Штрихкод / SKU ' + task.sku}
          value={barcode} onChange={e => setBarcode(e.target.value)}
          autoComplete="off" autoCapitalize="off" spellCheck={false} /></div></label>
      <div className="inline-fields"><label className="field">
        <span>Фактически отобрано</span>
        <input type="number" min="0" max={expected} step="1"
          value={actual} onChange={e => setActual(e.target.value)}
          aria-label="Фактически отобрано" inputMode="numeric" /></label>
        <Btn icon={ScanLine} onClick={scan}>{camera ? 'Закрыть' : 'Камера'}</Btn></div>
      {camera && <video ref={video} className="scanner-preview" autoPlay playsInline muted />}
      {scanError && <p className="pick-scan-error" role="alert">{scanError}</p>}
      {shortPick && <div className="pick-shortage-warning" role="status">
        Недобор: {expected - picked} шт. После подтверждения потребуется решение старшего смены.
      </div>}
      {!validPick && <p className="pick-scan-error" role="alert">
        Укажите целое количество от 0 до {expected}.
      </p>}
      <Btn variant="primary" icon={Check} disabled={busy || !barcode.trim() || !validPick}
        onClick={async () => {
          if (shortPick && !window.confirm(
            'Подтвердить недобор ' + (expected - picked) + ' шт.? ' +
            'Задание будет ожидать старшего смены.'
          )) return;
          const ok = await onConfirm(task.id, barcode.trim(), picked);
          if (ok) { sessionStorage.removeItem(key); stop(); }
        }}>{shortPick ? 'Зафиксировать недобор' : 'Подтвердить отбор'}</Btn>
    </> : <p className="helper">
      {active && !canConfirm ? 'Задание назначено другому сотруднику или недоступно вашей роли. ' : ''}
      Факт: {task.actual_qty ?? '—'} из {task.expected_qty}.
      {task.status === 'shortage_pending' ? ' Требуется решение старшего смены.' : ''}
    </p>}
    {task.status === 'shortage_pending' && canApprove &&
      <Btn variant="primary" icon={Check} disabled={busy}
        onClick={() => onApprove(task.id)}>Согласовать недобор</Btn>}
  </article>;
}
