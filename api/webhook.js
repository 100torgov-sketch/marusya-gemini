import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(200).send('Webhook is running!');
  }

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

    const result = await ai.models.generateContent({
  model: 'gemini-4-hydrogen',
  contents: `Отвечай максимально кратко (1 предложение для голосовой колонки). Вопрос: ${userText}`,
  config: {
    maxOutputTokens: 100
  }
});

    const answer = result.text || 'Не удалось получить ответ от нейросети.';

    return res.status(200).json({
      response: { text: answer.slice(0, 1000), end_session: false },
      session,
      version
    });
  } catch (error) {
    console.error(error);
    return res.status(200).json({
      response: { text: 'Произошла ошибка при обращении к Gemini.', end_session: false },
      session: req.body?.session,
      version: req.body?.version
    });
  }
}
