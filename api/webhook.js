import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

function cleanForVoice(text) {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#~>•]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripWakeWord(text) {
  return text.replace(/^(эй |привет |алло |слушай )?джарви[сз][\s,:-]*/i, '').trim();
}

function normalizeText(text) {
  return text
    .toLowerCase()
    .replace(/[.,!?—-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function needsSearch(text) {
  return /(погод|температур|градус|новост|курс|доллар|евро|биткоин|рубл|цена|стоит|сейчас|сегодня|вчера|завтра|последн|свеж|актуальн|найди|поищи|погугли|в интернете|матч|прогноз|пробки)/i.test(text);
}

function buildSessionState(history, lastQ, lastA) {
  const h = Array.isArray(history) ? [...history] : [];
  const lq = (lastQ || '').slice(0, 80);
  let la = (lastA || '').slice(0, 380);

  while (
    h.length > 0 &&
    Buffer.byteLength(JSON.stringify({ h, lq, la }), 'utf8') > 950
  ) {
    h.shift();
  }

  while (
    la.length > 60 &&
    Buffer.byteLength(JSON.stringify({ h, lq, la }), 'utf8') > 950
  ) {
    la = la.slice(0, -30);
  }

  return { h, lq, la };
}

async function searchWeb(query) {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) return '';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1800);

  try {
    const resp = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        search_depth: 'basic',
        max_results: 3,
        include_answer: true
      }),
      signal: controller.signal
    });

    if (!resp.ok) return '';
    const data = await resp.json();

    const parts = [];
    if (data.answer) parts.push(`Краткий ответ: ${data.answer}`);
    if (Array.isArray(data.results)) {
      for (const r of data.results.slice(0, 3)) {
        if (r.content) parts.push(`${r.title || ''}: ${r.content.slice(0, 250)}`);
      }
    }
    return parts.join('\n').slice(0, 1200);
  } catch (e) {
    console.error('Tavily error:', e.message || e);
    return '';
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(200).send('Webhook is running!');
  }

  const start = Date.now();
  const { request, session, version, state } = req.body || {};

  const prevHistory = Array.isArray(state?.session?.h) ? state.session.h : [];
  const prevQ = typeof state?.session?.lq === 'string' ? state.session.lq : '';
  const prevA = typeof state?.session?.la === 'string' ? state.session.la : '';
  const currentSessionState = buildSessionState(prevHistory, prevQ, prevA);

  const useUserState = Boolean(session?.user?.user_id);
  const rawNotes = useUserState ? state?.user?.notes : state?.application?.notes;
  const savedNotes = Array.isArray(rawNotes) ? rawNotes : [];

  const reply = (text, { endSession = false, sessionState = currentSessionState, updatedNotes = null } = {}) => {
    const payload = {
      response: { text, end_session: endSession },
      session_state: sessionState,
      session,
      version
    };
    if (updatedNotes !== null) {
      if (useUserState) {
        payload.user_state_update = { notes: updatedNotes };
      } else {
        payload.application_state = { notes: updatedNotes };
      }
    }
    return res.status(200).json(payload);
  };

  const userText = (request?.original_utterance || '').trim();
  const normalized = normalizeText(userText);
  const cleanOriginal = stripWakeWord(userText);
  const cleanNormalized = normalizeText(cleanOriginal);

  try {
    if (!userText || (request?.type === 'SimpleUtterance' && userText.length === 0)) {
      return reply('Джарвис на связи. Чем могу помочь?', {
        sessionState: buildSessionState([], '', '')
      });
    }

    if (/^(хватит|стоп|выход|пока)$/i.test(normalized)) {
      return reply('До связи.', {
        endSession: true,
        sessionState: buildSessionState([], '', '')
      });
    }

    if (/^(эй |привет |алло |слушай )?джарви[сз]( ты тут| ты здесь| отзовись| на связи| слушай)?$/i.test(normalized)) {
      return reply('Сейчас, слушаю.');
    }

    // 1. Команда «Повтори»
    if (/^(повтори(\s+пожалуйста|\s+ещ[её]\s+раз)?|ещ[её]\s+раз|что\s+ты\s+сказал)$/i.test(cleanNormalized)) {
      if (!prevA) {
        return reply('Мне пока нечего повторять.');
      }
      return reply(prevA);
    }

    // 2. Очистить все заметки
    if (/^(очисти|удали|сотри)\s+(все\s+)?(заметки|список|память)$|^(забудь\s+вс[её])$/i.test(cleanNormalized)) {
      return reply('Все заметки очищены.', { updatedNotes: [] });
    }

    // 3. Удалить последнюю заметку
    if (/^(удали|убери|сотри)\s+последнюю(\s+заметку)?$|^забудь\s+последнее$/i.test(cleanNormalized)) {
      if (savedNotes.length === 0) {
        return reply('Список заметок и так пуст.');
      }
      const nextNotes = savedNotes.slice(0, -1);
      const removed = savedNotes[savedNotes.length - 1];
      return reply(`Удалил последнюю заметку: ${removed}.`, { updatedNotes: nextNotes });
    }

    // 4. Удалить конкретную заметку по номеру или слову
    const delMatch = cleanNormalized.match(/^(?:удали|убери|сотри)\s+(?:заметку|из\s+заметок|из\s+списка)\s+(.+)$/i);
    if (delMatch) {
      if (savedNotes.length === 0) {
        return reply('Заметок пока нет.');
      }
      const target = delMatch[1].trim();
      const num = parseInt(target, 10);
      let idx = -1;

      if (!Number.isNaN(num) && num >= 1 && num <= savedNotes.length) {
        idx = num - 1;
      } else {
        idx = savedNotes.findIndex((n) => n.toLowerCase().includes(target));
      }

      if (idx === -1) {
        return reply('Не нашёл такую заметку. Скажите номер или слово из неё.');
      }

      const removed = savedNotes[idx];
      const nextNotes = savedNotes.filter((_, i) => i !== idx);
      return reply(`Удалил заметку: ${removed}.`, { updatedNotes: nextNotes });
    }

    // 5. Прочитать заметки
    if (/^(прочитай|покажи|назови|какие|что\s+в)\s*(мои\s+)?(заметки|заметках|список|списке)|^(мои\s+заметки|что\s+у\s+меня\s+записано|что\s+ты\s+помнишь)$/i.test(cleanNormalized)) {
      if (savedNotes.length === 0) {
        return reply('Заметок пока нет.');
      }
      const listText = savedNotes.map((n, i) => `${i + 1}. ${n}`).join('. ');
      return reply(`У вас записано: ${listText}.`.slice(0, 950));
    }

    // 6. Добавить заметку / запомнить
    const addMatch = cleanOriginal.match(/^(?:запомни|запиши|добавь\s+в\s+заметки|добавь\s+в\s+список|новая\s+заметка)(?:\s+что)?[\s,:-]*(.*)$/i);
    if (addMatch) {
      const noteText = (addMatch[1] || '').trim().slice(0, 120);
      if (!noteText) {
        return reply('Что именно нужно запомнить? Скажите, например: запомни купить хлеб.');
      }

      const nextNotes = [...savedNotes, noteText];
      if (Buffer.byteLength(JSON.stringify({ notes: nextNotes }), 'utf8') > 900) {
        return reply('Память заметок заполнена. Удалите что-нибудь или скажите: очисти заметки.');
      }

      return reply(`Запомнил: ${noteText}.`, { updatedNotes: nextNotes });
    }

    // 7. Команда «Подробнее»
    const isDetailed = /^(подробнее|расскажи\s+подробнее|поподробнее|объясни\s+подробнее|раскрой\s+тему|детальнее)$/i.test(cleanNormalized);
    if (isDetailed && !prevQ && !prevA) {
      return reply('Уточните, о чём рассказать подробнее.');
    }

    let webContext = '';
    if (!isDetailed && needsSearch(cleanNormalized)) {
      webContext = await searchWeb(cleanOriginal || userText);
    }

    const nowText = new Date().toLocaleString('ru-RU', { timeZone: 'Asia/Yekaterinburg' });
    const notesBlock = savedNotes.length
      ? `Долгая память и заметки пользователя:\n${savedNotes.map((n, i) => `${i + 1}. ${n}`).join('\n')}\n\n`
      : '';
    const historyBlock = prevHistory.length
      ? `Контекст предыдущих реплик:\n${prevHistory.join('\n')}\n\n`
      : '';
    const webBlock = webContext
      ? `Свежие данные из интернета (опирайся на них при ответе):\n${webContext}\n\n`
      : '';

    const lengthRule = isDetailed
      ? 'Отвечай подробно и понятно, 4-6 предложениями, обычным разговорным текстом без списков, эмодзи и разметки Markdown.'
      : 'Отвечай кратко, 1-2 предложениями, обычным разговорным текстом без списков, эмодзи и разметки Markdown.';

    const questionBlock = isDetailed
      ? `Пользователь просит рассказать подробнее о прошлой теме.\nПрошлый вопрос: ${prevQ}\nТвой прошлый краткий ответ: ${prevA}`
      : `Вопрос пользователя: ${userText}`;

    const prompt =
      `Тебя зовут Джарвис. Ты голосовой помощник в умной колонке. Сейчас ${nowText} (UTC+5). ${lengthRule}\n` +
      notesBlock +
      historyBlock +
      webBlock +
      questionBlock;

    const remainingMs = Math.max(1200, 3800 - (Date.now() - start));
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('TIMEOUT_EXCEEDED')), remainingMs)
    );

    const aiPromise = ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: prompt
    });

    const result = await Promise.race([aiPromise, timeoutPromise]);
    console.log('OK ms:', Date.now() - start, 'web:', Boolean(webContext), 'detailed:', isDetailed);

    const rawAnswer = result.text || 'Не удалось получить ответ от нейросети.';
    const answer = cleanForVoice(rawAnswer).slice(0, 950);

    const nextQ = isDetailed ? prevQ : cleanOriginal || userText;
    const nextHistory = [
      ...prevHistory,
      `П: ${(isDetailed ? 'Подробнее' : userText).slice(0, 80)}`,
      `И: ${answer.slice(0, 120)}`
    ].slice(-4);

    return reply(answer, {
      sessionState: buildSessionState(nextHistory, nextQ, answer)
    });
  } catch (error) {
    console.error('ERR ms:', Date.now() - start, error.message || error);
    const msg = error.message === 'TIMEOUT_EXCEEDED'
      ? 'Думал слишком долго, повторите вопрос.'
      : 'Произошла ошибка при обращении к нейросети.';

    return reply(msg);
  }
}
