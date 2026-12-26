import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

function cleanForVoice(text) {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#~>•]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function needsSearch(text) {
  return /(погод|температур|градус|новост|курс|доллар|евро|биткоин|рубл|цена|стоит|сейчас|сегодня|вчера|завтра|последн|свеж|актуальн|найди|поищи|погугли|в интернете|матч|прогноз|пробки)/i.test(text);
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
  const userText = (request?.original_utterance || '').trim();
  const normalized = userText
    .toLowerCase()
    .replace(/[.,!?—-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const prevHistory = Array.isArray(state?.session?.h) ? state.session.h : [];

  try {
    if (!userText || (request?.type === 'SimpleUtterance' && userText.length === 0)) {
      return res.status(200).json({
        response: {
          text: 'Джарвис на связи, мой Господин. Чем могу помочь?',
          end_session: false
        },
        session_state: { h: [] },
        session,
        version
      });
    }

    if (/^(хватит|стоп|выход|пока)$/i.test(normalized)) {
      return res.status(200).json({
        response: { text: 'До связи, мой Господин.', end_session: true },
        session_state: { h: [] },
        session,
        version
      });
    }

    if (/^(эй |привет |алло |слушай )?джарви[сз]( ты тут| ты здесь| отзовись| на связи| слушай)?$/i.test(normalized)) {
      return res.status(200).json({
        response: { text: 'Сейчас, мой Господин.', end_session: false },
        session_state: { h: prevHistory },
        session,
        version
      });
    }

    let webContext = '';
    if (needsSearch(normalized)) {
      const cleanQuery = userText.replace(/^(эй |привет |алло |слушай )?джарви[сз][, ]*/i, '').trim();
      webContext = await searchWeb(cleanQuery || userText);
    }

    const nowText = new Date().toLocaleString('ru-RU', { timeZone: 'Asia/Yekaterinburg' });
    const historyBlock = prevHistory.length
      ? `Контекст предыдущих реплик:\n${prevHistory.join('\n')}\n\n`
      : '';
    const webBlock = webContext
      ? `Свежие данные из интернета (опирайся на них при ответе):\n${webContext}\n\n`
      : '';

    const prompt =
      `Тебя зовут Джарвис. Ты голосовой помощник в умной колонке, обращайся к пользователю «мой Господин». Сейчас ${nowText} (UTC+5). Отвечай кратко, 1-2 предложениями, обычным разговорным текстом без списков, эмодзи и разметки Markdown.\n` +
      historyBlock +
      webBlock +
      `Вопрос пользователя: ${userText}`;

    const remainingMs = Math.max(1200, 3800 - (Date.now() - start));
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('TIMEOUT_EXCEEDED')), remainingMs)
    );

    const aiPromise = ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: prompt
    });

    const result = await Promise.race([aiPromise, timeoutPromise]);
    console.log('OK ms:', Date.now() - start, 'web:', Boolean(webContext));

    const rawAnswer = result.text || 'Не удалось получить ответ от нейросети.';
    const answer = cleanForVoice(rawAnswer).slice(0, 950);

    const nextHistory = [
      ...prevHistory,
      `П: ${userText.slice(0, 100)}`,
      `И: ${answer.slice(0, 140)}`
    ].slice(-4);

    while (
      nextHistory.length > 0 &&
      Buffer.byteLength(JSON.stringify({ h: nextHistory }), 'utf8') > 950
    ) {
      nextHistory.shift();
    }

    return res.status(200).json({
      response: { text: answer, end_session: false },
      session_state: { h: nextHistory },
      session,
      version
    });
  } catch (error) {
    console.error('ERR ms:', Date.now() - start, error.message || error);
    const msg = error.message === 'TIMEOUT_EXCEEDED'
      ? 'Думал слишком долго, мой Господин, повторите вопрос.'
      : 'Произошла ошибка при обращении к нейросети, мой Господин.';

    return res.status(200).json({
      response: { text: msg, end_session: false },
      session_state: { h: prevHistory },
      session,
      version
    });
  }
}
