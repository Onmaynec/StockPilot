const idKey = () => (typeof crypto !== 'undefined' && crypto.randomUUID
  ? crypto.randomUUID() : 'req_' + Date.now() + '_' + Math.random());
export async function api(method, path, body, idempotent = false, signal) {
  const token = sessionStorage.getItem('stockpilot_token');
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (idempotent) headers['Idempotency-Key'] = idKey();
  let response;
  try {
    response = await fetch('/api/v1' + path, {
      method, headers, signal, body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new Error('Нет соединения с сервером. Данные не отправлены.');
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = payload.details;
    const suffix = detail && detail.available !== undefined
      ? ' (доступно: ' + detail.available + ')' : '';
    const error = new Error((payload.message || 'Ошибка операции') + suffix);
    error.status = response.status; throw error;
  }
  return payload;
}
