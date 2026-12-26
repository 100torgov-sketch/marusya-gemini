import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(200).send('Webhook is running!');
  }

  const start = Date.now();

  try {
    const { request, session, version } = req.body;
    const userText = request?.original_utterance || '';

    if (!userText || (request?.type === 'SimpleUtterance' && userText.length === 0)) {
      return res.status(200).json({
        response: { text: 'Привет! Я подключён к Gemini. Спрашивай что угодно.', end_session: false },
        session,
        version
      });
    }

    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('TIMEOUT_2800MS')), 2800)
    );

    const aiPromise = ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: `Ответь очень кратко, одним предложением, для голосовой колонки: ${userText}`
    });

    const result = await Promise.race([aiPromise, timeoutPromise]);
    console.log('OK ms:', Date.now() - start);

    const answer = result.text || 'Не удалось получить ответ от нейросети.';

    return res.status(200).json({
      response: { text: answer.slice(0, 1000), end_session: false },
      session,
      version
    });
  } catch (error) {
    console.error('ERR ms:', Date.now() - start, error.message || error);
    const msg = error.message === 'TIMEOUT_2800MS'
      ? 'Нейросеть думает слишком долго, повтори вопрос.'
      : 'Произошла ошибка при обращении к Gemini.';

    return res.status(200).json({
      response: { text: msg, end_session: false },
      session: req.body?.session,
      version: req.body?.version
    });
  }
}
