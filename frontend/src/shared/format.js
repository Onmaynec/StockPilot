export const short = value => String(value || '—').slice(0, 8);
export const date = value => value ? new Date(value).toLocaleString('ru-RU') : '—';
export const quantity = value => Number(value || 0).toLocaleString('ru-RU');
