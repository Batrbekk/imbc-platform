(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const words = {
    ru: [
      'Тестовый вход',
      'Откройте портал в другой вкладке, введите тестовый логин и пароль, запросите код. Затем нажмите кнопку здесь.',
      'Показать последний код',
      'Открыть вход в портал',
      'Откройте свою персональную ссылку целиком.',
      'Проверяем тестовую почту…',
      'Свежего кода пока нет. Запросите код в портале и попробуйте ещё раз.',
      'Код из последнего письма. Используйте его в той вкладке, где запросили вход.',
      'Ссылка недействительна или истекла.',
      'Слишком много запросов. Подождите минуту.',
      'Почта временно недоступна. Попробуйте ещё раз.',
    ],
    kk: [
      'Тестілік кіру',
      'Порталды басқа қойындыда ашып, тестілік логин мен құпиясөзді енгізіңіз. Кіру кодын сұрағаннан кейін осындағы батырманы басыңыз.',
      'Соңғы кодты көрсету',
      'Порталға кіру',
      'Өзіңізге берілген жеке сілтемені толық ашыңыз.',
      'Тестілік пошта тексерілуде…',
      'Жаңа код әзірге жоқ. Порталдан кодты сұрап, қайталап көріңіз.',
      'Соңғы хаттағы код. Оны кіруге сұрау жіберілген қойындыда пайдаланыңыз.',
      'Сілтеме жарамсыз немесе мерзімі аяқталған.',
      'Сұрау тым көп. Бір минут күтіңіз.',
      'Пошта уақытша қолжетімсіз. Қайталап көріңіз.',
    ],
    en: [
      'Test sign-in',
      'Open the portal in another tab. Enter your test credentials and request a code, then use the button here.',
      'Show latest code',
      'Open portal sign-in',
      'Open the complete personal link you were given.',
      'Checking test mail…',
      'No recent code yet. Request a code in the portal, then try again.',
      'Code from the latest message. Use it in the tab where you requested it.',
      'This link is invalid or has expired.',
      'Too many requests. Wait one minute.',
      'Test mail is temporarily unavailable. Try again.',
    ],
  };
  let key = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  if (key.length !== 43 || !/^[A-Za-z0-9_-]+$/.test(key)) key = '';
  let state = key ? null : 4,
    lang = Object.hasOwn(words, navigator.language.slice(0, 2)) ? navigator.language.slice(0, 2) : 'ru',
    pending = false;
  let displayTimer;
  function draw() {
    const w = words[lang];
    document.documentElement.lang = lang;
    document.title = 'IMBC · ' + w[0];
    for (const [id, n] of [
      ['title', 0],
      ['hint', 1],
      ['refresh', 2],
      ['login', 3],
    ])
      $(id).textContent = w[n];
    $('status').textContent = state === null ? '' : w[state];
    $('refresh').disabled = !key || pending;
    for (const b of document.querySelectorAll('[data-l]')) b.setAttribute('aria-pressed', String(b.dataset.l === lang));
  }
  for (const b of document.querySelectorAll('[data-l]'))
    b.addEventListener('click', () => {
      lang = b.dataset.l;
      draw();
    });
  $('refresh').addEventListener('click', async () => {
    if (!key || pending) return;
    pending = true;
    state = 5;
    clearTimeout(displayTimer);
    $('otp').value = '';
    draw();
    try {
      const r = await fetch('/test-access/code', {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: { Authorization: 'Bearer ' + key },
        signal: AbortSignal.timeout(7000),
      });
      if (r.status === 204) state = 6;
      else if (r.status === 401 || r.status === 403) {
        state = 8;
        key = '';
      } else if (r.status === 429) state = 9;
      else if (r.status === 200) {
        const b = await r.json();
        if (typeof b.code !== 'string' || b.code.length !== 6 || !/^[0-9]+$/.test(b.code)) throw Error();
        $('otp').value = b.code;
        state = 7;
        displayTimer = setTimeout(() => {
          $('otp').value = '';
          state = null;
          draw();
        }, 60000);
      } else state = 10;
    } catch {
      state = 10;
    } finally {
      pending = false;
      draw();
    }
  });
  window.addEventListener('pagehide', () => {
    clearTimeout(displayTimer);
    key = '';
    $('otp').value = '';
  });
  draw();
})();
