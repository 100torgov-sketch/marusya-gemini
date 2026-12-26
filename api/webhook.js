import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

function cleanForVoice(text) {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#~>•]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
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

    const historyBlock = prevHistory.length
      ? `Контекст предыдущих реплик:\n${prevHistory.join('\n')}\n\n`
      : '';

    const prompt =
      `Тебя зовут Джарвис. Ты голосовой помощник в умной колонке, обращайся к пользователю «мой Господин». Отвечай кратко, 1-2 предложениями, обычным разговорным текстом без списков, эмодзи и разметки Markdown.\n` +
      historyBlock +
      `Вопрос пользователя: ${userText}`;

    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('TIMEOUT_3000MS')), 3000)
    );

    const aiPromise = ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: prompt
    });

    const result = await Promise.race([aiPromise, timeoutPromise]);
    console.log('OK ms:', Date.now() - start);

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
    const msg = error.message === 'TIMEOUT_3000MS'
      ? 'Нейросеть думает слишком долго, повтори вопрос.'
      : 'Произошла ошибка при обращении к Gemini.';

    return res.status(200).json({
      response: { text: msg, end_session: false },
      session_state: { h: prevHistory },
      session,
      version
    });
  }
}
