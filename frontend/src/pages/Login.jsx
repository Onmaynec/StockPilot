import React,{useState} from 'react';
import {Boxes,ChevronRight} from 'lucide-react';
import {Btn} from '../shared/ui';
export function Login({ onLogin, busy, message }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  return <div className="login-shell">
    <div className="login-art"><div className="logo huge"><span className="logo-mark"><Boxes size={28} /></span>
      <span>stockpilot<span className="logo-period">.</span></span></div>
      <div className="login-art-bottom"><span className="eyebrow">СКЛАДСКОЕ РАБОЧЕЕ ПРОСТРАНСТВО</span>
        <h1>Контроль каждого<br />движения.</h1>
        <p>Один источник данных для склада, менеджеров и руководства.</p>
        <div className="fine-line" /></div></div>
    <div className="login-panel"><div className="login-form">
      <span className="eyebrow accent">ДОБРО ПОЖАЛОВАТЬ</span>
      <h2>Войти в систему</h2><p>Введите учётные данные, предоставленные администратором.</p>
      <form onSubmit={e => { e.preventDefault(); onLogin(email, password); }}>
        <label className="field"><span>Электронная почта</span>
          <input type="email" autoComplete="username" value={email}
            onChange={e => setEmail(e.target.value)} required /></label>
        <label className="field"><span>Пароль</span><input type="password"
          autoComplete="current-password" value={password}
          onChange={e => setPassword(e.target.value)} required /></label>
        {message && <div className="error-note">{message}</div>}
        <Btn type="submit" variant="primary" disabled={busy}>Войти <ChevronRight size={16} /></Btn>
      </form><div className="login-footer">StockPilot WMS / защищённый вход</div>
    </div></div>
  </div>;
}
