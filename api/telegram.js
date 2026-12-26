import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

function needsSearch(text) {
  return /(погод|температур|градус|новост|курс|доллар|евро|биткоин|рубл|цена|стоит|сейчас|сегодня|вчера|завтра|последн|свеж|актуальн|найди|поищи|погугли|в интернете|матч|прогноз|пробки)/i.test(text);
}

async function searchWeb(query) {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) return '';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);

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
        max_results: 4,
        include_answer: true
      }),
      signal: controller.signal
    });

    if (!resp.ok) return '';
    const data = await resp.json();

    const parts = [];
    if (data.answer) parts.push(`Краткий ответ: ${data.answer}`);
    if (Array.isArray(data.results)) {
      for (const r of data.results.slice(0, 4)) {
        if (r.content) parts.push(`${r.title || ''}: ${r.content.slice(0, 350)}`);
      }
    }
    return parts.join('\n').slice(0, 2000);
  } catch (e) {
    console.error('Tavily TG error:', e.message || e);
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function callTelegram(token, method, payload) {
  const resp = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!resp.ok) {
    console.error(`Telegram ${method} error:`, resp.status, await resp.text());
  }
}

async function sendText(token, chatId, text) {
  const safeText = (text || 'Пустой ответ.').trim();
  for (let i = 0; i < safeText.length; i += 4000) {
    await callTelegram(token, 'sendMessage', {
      chat_id: chatId,
      text: safeText.slice(i, i + 4000)
    });
  }
}

async function downloadTelegramFileBase64(token, fileId) {
  const infoResp = await fetch(
    `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`
  );
  if (!infoResp.ok) {
    throw new Error(`getFile failed: ${infoResp.status}`);
  }
  const info = await infoResp.json();
  const filePath = info?.result?.file_path;
  if (!filePath) {
    throw new Error('file_path not found');
  }

  const fileResp = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`);
  if (!fileResp.ok) {
    throw new Error(`file download failed: ${fileResp.status}`);
  }
  const arrayBuffer = await fileResp.arrayBuffer();
  return Buffer.from(arrayBuffer).toString('base64');
}

async function transcribeVoice(base64Audio, mimeType) {
  const result = await ai.models.generateContent({
    model: 'gemini-3.5-flash-lite',
    contents: [
      {
        inlineData: {
          mimeType: mimeType || 'audio/ogg',
          data: base64Audio
        }
      },
      'Точно расшифруй речь из этого голосового сообщения на языке говорящего. Верни только текст расшифровки без пояснений и кавычек.'
    ]
  });
  return (result.text || '').trim();
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(200).send('Telegram bot webhook is running!');
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.error('TELEGRAM_BOT_TOKEN is not set');
    return res.status(200).json({ ok: true });
  }

  const message = req.body?.message;
  if (!message || !message.chat?.id) {
    return res.status(200).json({ ok: true });
  }

  const chatId = message.chat.id;
  let userText = (message.text || '').trim();
  const voice = message.voice || message.audio;

  if (!userText && !voice) {
    await sendText(token, chatId, 'Пока понимаю только текстовые и голосовые сообщения.');
    return res.status(200).json({ ok: true });
  }

  try {
    if (userText === '/start') {
      await sendText(
        token,
        chatId,
        `Джарвис на связи. Пишите или присылайте голосовые — отвечу сам или найду свежие данные в интернете.\n\nВаш ID чата: ${chatId}`
      );
      return res.status(200).json({ ok: true });
    }

    if (userText === '/id') {
      await sendText(token, chatId, `Ваш ID чата: ${chatId}`);
      return res.status(200).json({ ok: true });
    }

    await callTelegram(token, 'sendChatAction', {
      chat_id: chatId,
      action: 'typing'
    });

    // Если пришло голосовое — скачиваем и расшифровываем
    if (!userText && voice) {
      if (voice.file_size && voice.file_size > 4 * 1024 * 1024) {
        await sendText(token, chatId, 'Голосовое слишком большое. Пожалуйста, запишите сообщение покороче (до 1-2 минут).');
        return res.status(200).json({ ok: true });
      }

      const base64Audio = await downloadTelegramFileBase64(token, voice.file_id);
      userText = await transcribeVoice(base64Audio, voice.mime_type || 'audio/ogg');

      if (!userText) {
        await sendText(token, chatId, 'Не удалось разобрать голосовое сообщение. Попробуйте записать ещё раз.');
        return res.status(200).json({ ok: true });
      }
    }

    let webContext = '';
    if (needsSearch(userText)) {
      webContext = await searchWeb(userText);
    }

    const nowText = new Date().toLocaleString('ru-RU', { timeZone: 'Asia/Yekaterinburg' });
    const webBlock = webContext
      ? `Свежие данные из интернета (опирайся на них при ответе):\n${webContext}\n\n`
      : '';

    const prompt =
      `Тебя зовут Джарвис. Ты личный помощник в Telegram. Сейчас ${nowText} (UTC+5). Отвечай по делу, ясно и грамотно. Не используй разметку Markdown (звёздочки, решётки, обратные кавычки), пиши чистым структурированным текстом.\n` +
      webBlock +
      `Сообщение пользователя: ${userText}`;

    const result = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: prompt
    });

    const answer = (result.text || 'Не удалось получить ответ от нейросети.').trim();
    await sendText(token, chatId, answer);
  } catch (error) {
    console.error('TG handler error:', error.message || error);
    await sendText(token, chatId, 'Произошла ошибка при обработке запроса. Попробуйте ещё раз.');
  }

  return res.status(200).json({ ok: true });
}
